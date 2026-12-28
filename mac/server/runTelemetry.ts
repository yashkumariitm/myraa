import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

export type TelemetryPhase =
  | 'intent'
  | 'resolve'
  | 'launch'
  | 'wait_focus'
  | 'act'
  | 'rendering'
  | 'verify'
  | 'done'
  | 'error';

export type TelemetryStatus = 'running' | 'ok' | 'skipped' | 'error' | 'cancelled';

export interface RunStepEvent {
  event: 'run_step';
  run_id: string;
  tool: string;
  phase: TelemetryPhase;
  detail: string;
  status: TelemetryStatus;
  ts: string;
  meta?: Record<string, unknown>;
}

export interface RunSummary {
  run_id: string;
  tool: string;
  startedAt: string;
  updatedAt: string;
  latestPhase: TelemetryPhase;
  latestStatus: TelemetryStatus;
  stepCount: number;
  logPath: string;
}

const SAFE_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,120}$/;

function formatCompactTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}_` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export class RunTelemetryManager {
  readonly runsDir: string;
  private readonly broadcastFn: (evt: Record<string, unknown>) => void;
  private readonly activeTools = new Map<string, string>();
  private readonly cancelledRuns = new Set<string>();
  private readonly cancelHooks = new Set<(runId?: string) => void>();

  constructor(options?: {
    runsDir?: string;
    broadcast?: (evt: Record<string, unknown>) => void;
  }) {
    this.runsDir = options?.runsDir ?? path.join(os.homedir(), '.mayra', 'runs');
    this.broadcastFn = options?.broadcast ?? (() => {});
  }

  registerCancelHook(hook: (runId?: string) => void): () => void {
    this.cancelHooks.add(hook);
    return () => {
      this.cancelHooks.delete(hook);
    };
  }

  createRunId(tool: string): string {
    const safeTool = tool.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'task';
    const rand = crypto.randomBytes(3).toString('hex');
    const runId = `run_${formatCompactTimestamp()}_${safeTool}_${rand}`;
    this.activeTools.set(runId, tool);
    return runId;
  }

  getLogPath(runId: string): string {
    return path.join(this.runsDir, `${runId}.jsonl`);
  }

  isCancelled(runId: string): boolean {
    return this.cancelledRuns.has(runId);
  }

  /**
   * Emits a live `run_step` telemetry event over WS/SSE and appends it
   * as a JSON line to `~/.mayra/runs/<run_id>.jsonl`.
   */
  runStep(
    runId: string,
    phase: TelemetryPhase,
    detail: string,
    status: TelemetryStatus,
    options?: {
      tool?: string;
      meta?: Record<string, unknown>;
    }
  ): RunStepEvent {
    const tool = options?.tool || this.activeTools.get(runId) || 'myraa';
    this.activeTools.set(runId, tool);

    const record: RunStepEvent = {
      event: 'run_step',
      run_id: runId,
      tool,
      phase,
      detail,
      status,
      ts: new Date().toISOString(),
      ...(options?.meta ? { meta: options.meta } : {}),
    };

    // Persist audit trace to ~/.mayra/runs/<run_id>.jsonl
    try {
      fs.mkdirSync(this.runsDir, { recursive: true });
      fs.appendFileSync(this.getLogPath(runId), JSON.stringify(record) + '\n', 'utf8');
    } catch {
      // Never block live execution on audit file I/O errors
    }

    // Stream live to WS (ws://localhost:8765) + SSE (/api/macos/telemetry/stream)
    try {
      this.broadcastFn(record as unknown as Record<string, unknown>);
    } catch {
      // Ignore closed subscriber errors
    }

    return record;
  }

  /**
   * Cancels an active run (or all active hooks when runId is omitted — e.g. Esc kill switch).
   */
  cancelRun(runId?: string, source = 'esc_key'): { ok: boolean; run_id: string | null } {
    if (runId && SAFE_RUN_ID_RE.test(runId)) {
      this.cancelledRuns.add(runId);
      this.runStep(runId, 'error', `Cancelled by user (${source})`, 'cancelled', {
        meta: { source },
      });
    } else if (this.activeTools.size > 0) {
      const latestId = Array.from(this.activeTools.keys()).pop();
      if (latestId) {
        this.cancelledRuns.add(latestId);
        this.runStep(latestId, 'error', `Cancelled by user (${source})`, 'cancelled', {
          meta: { source },
        });
      }
    }

    for (const hook of this.cancelHooks) {
      try {
        hook(runId);
      } catch {
        // ignore hook error
      }
    }

    try {
      this.broadcastFn({
        event: 'run_cancelled',
        run_id: runId ?? null,
        source,
        ts: new Date().toISOString(),
      });
    } catch {
      // ignore
    }

    return { ok: true, run_id: runId ?? null };
  }

  listRuns(limit = 20): RunSummary[] {
    if (!fs.existsSync(this.runsDir)) return [];
    const files = fs
      .readdirSync(this.runsDir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((name) => {
        const full = path.join(this.runsDir, name);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          mtime = 0;
        }
        return { name, full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, Math.max(1, limit));

    const summaries: RunSummary[] = [];
    for (const item of files) {
      try {
        const lines = fs
          .readFileSync(item.full, 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length === 0) continue;
        const first = JSON.parse(lines[0]) as Partial<RunStepEvent>;
        const last = JSON.parse(lines[lines.length - 1]) as Partial<RunStepEvent>;
        summaries.push({
          run_id: String(first.run_id || item.name.replace(/\.jsonl$/, '')),
          tool: String(first.tool || 'unknown'),
          startedAt: String(first.ts || ''),
          updatedAt: String(last.ts || ''),
          latestPhase: (last.phase as TelemetryPhase) || 'done',
          latestStatus: (last.status as TelemetryStatus) || 'ok',
          stepCount: lines.length,
          logPath: item.full,
        });
      } catch {
        // skip corrupt audit line
      }
    }
    return summaries;
  }

  readRunTrace(runId: string): { ok: boolean; run_id: string; logPath?: string; steps: RunStepEvent[]; error?: string } {
    const cleaned = runId.trim().replace(/\.jsonl$/, '');
    if (!SAFE_RUN_ID_RE.test(cleaned)) {
      return { ok: false, run_id: cleaned, steps: [], error: 'Invalid run_id format.' };
    }
    const logPath = path.resolve(this.runsDir, `${cleaned}.jsonl`);
    if (!logPath.startsWith(path.resolve(this.runsDir) + path.sep) || !fs.existsSync(logPath)) {
      return { ok: false, run_id: cleaned, steps: [], error: `Run log "${cleaned}" not found.` };
    }

    try {
      const steps = fs
        .readFileSync(logPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l) as RunStepEvent);
      return { ok: true, run_id: cleaned, logPath, steps };
    } catch (err) {
      return {
        ok: false,
        run_id: cleaned,
        steps: [],
        error: err instanceof Error ? err.message : 'Failed to parse JSONL trace.',
      };
    }
  }
}
