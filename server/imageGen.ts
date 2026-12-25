import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import type { RunTelemetryManager, TelemetryPhase, TelemetryStatus } from './runTelemetry.ts';

export interface GeneratedImageItem {
  filename: string;
  url: string;
  file_path: string;
  size_bytes: number;
  created_at: string;
  prompt?: string;
  provider?: string;
  model?: string;
}

export interface ImageGenResult {
  status: 'ok' | 'error';
  run_id?: string;
  prompt?: string;
  size?: string;
  provider?: string;
  model?: string;
  filename?: string;
  file_path?: string;
  url?: string;
  mime_type?: string;
  size_bytes?: number;
  width?: number;
  height?: number;
  fallback_used?: boolean;
  error_code?: string;
  error?: string;
  attempts?: Array<{ provider: string; error: string }>;
}

const IMAGE_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export class ImageGenManager {
  readonly outputDir: string;
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly telemetry: RunTelemetryManager;
  private readonly broadcastFn: (evt: Record<string, unknown>) => void;
  private lastState: Record<string, unknown> | null = null;

  constructor(opts: {
    pythonBin: string;
    scriptPath: string;
    outputDir?: string;
    telemetry: RunTelemetryManager;
    broadcast: (evt: Record<string, unknown>) => void;
  }) {
    this.pythonBin = opts.pythonBin;
    this.scriptPath = opts.scriptPath;
    this.outputDir = opts.outputDir ?? path.join(os.homedir(), '.mayra', 'generated_images');
    this.telemetry = opts.telemetry;
    this.broadcastFn = opts.broadcast;
  }

  private emitHud(payload: Record<string, unknown>) {
    this.lastState = payload;
    this.broadcastFn({ event: 'image_gen_update', ...payload });
  }

  getHistory(limit = 4): GeneratedImageItem[] {
    if (!fs.existsSync(this.outputDir)) return [];
    const entries = fs
      .readdirSync(this.outputDir)
      .filter((name) => Boolean(IMAGE_MIME_MAP[path.extname(name).toLowerCase()]))
      .map((name) => {
        const full = path.join(this.outputDir, name);
        const stat = fs.statSync(full);
        return { name, full, mtimeMs: stat.mtimeMs, sizeBytes: stat.size };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, Math.max(1, Math.min(12, limit)));

    return entries.map((e) => ({
      filename: e.name,
      url: `/images/${e.name}`,
      file_path: e.full,
      size_bytes: e.sizeBytes,
      created_at: new Date(e.mtimeMs).toISOString(),
    }));
  }

  getImageFile(fileName: string): { buffer: Buffer; mimeType: string } | null {
    const safeBase = path.basename(fileName || '');
    if (!safeBase || safeBase !== fileName) return null;
    const ext = path.extname(safeBase).toLowerCase();
    const mimeType = IMAGE_MIME_MAP[ext];
    if (!mimeType) return null;
    const full = path.join(this.outputDir, safeBase);
    if (!fs.existsSync(full)) return null;
    try {
      return { buffer: fs.readFileSync(full), mimeType };
    } catch {
      return null;
    }
  }

  getLastState(): Record<string, unknown> | null {
    return this.lastState;
  }

  async generate(opts: {
    prompt: string;
    size?: string;
    model?: string;
  }): Promise<ImageGenResult> {
    const runId = this.telemetry.createRunId('generate_image');
    const cleanPrompt = (opts.prompt || '').trim();
    const size = (opts.size || '1024x1024').trim();
    const model = (opts.model || 'auto').trim();

    if (!cleanPrompt) {
      const errRes: ImageGenResult = {
        status: 'error',
        run_id: runId,
        error_code: 'INVALID_PROMPT',
        error: 'Image prompt is required.',
      };
      this.telemetry.runStep(runId, 'error', errRes.error!, 'error');
      this.emitHud({ state: 'error', ...errRes, history: this.getHistory(4) });
      return errRes;
    }

    this.emitHud({
      state: 'generating',
      phase: 'intent',
      progress: 12,
      run_id: runId,
      prompt: cleanPrompt,
      size,
      model,
      detail: 'Extracting visual prompt...',
      history: this.getHistory(4),
    });

    return new Promise<ImageGenResult>((resolve) => {
      const args = [
        this.scriptPath,
        'generate',
        '--prompt',
        cleanPrompt,
        '--size',
        size,
        '--model',
        model,
        '--run-id',
        runId,
      ];

      const child = spawn(this.pythonBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let finalResult: ImageGenResult | null = null;
      let stderrBuf = '';

      const progressForPhase = (phase: string, status: string): number => {
        if (phase === 'intent') return 18;
        if (phase === 'resolve') return 36;
        if (phase === 'launch') return status === 'running' ? 58 : 74;
        if (phase === 'rendering') return status === 'running' ? 86 : 95;
        if (phase === 'done') return 100;
        return 25;
      };

      if (child.stdout) {
        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const msg = JSON.parse(trimmed) as {
              event?: string;
              run_id?: string;
              phase?: TelemetryPhase;
              detail?: string;
              status?: TelemetryStatus;
              data?: ImageGenResult;
            };
            if (msg.event === 'image_gen_step' && msg.phase) {
              this.telemetry.runStep(
                runId,
                msg.phase,
                msg.detail || '',
                msg.status || 'ok'
              );
              if (msg.phase !== 'done' && msg.phase !== 'error') {
                this.emitHud({
                  state: 'generating',
                  phase: msg.phase,
                  progress: progressForPhase(msg.phase, msg.status || 'ok'),
                  run_id: runId,
                  prompt: cleanPrompt,
                  size,
                  model,
                  detail: msg.detail || '',
                  history: this.getHistory(4),
                });
              }
            } else if (msg.event === 'image_gen_result' && msg.data) {
              finalResult = msg.data;
            }
          } catch {
            // ignore non-JSON output
          }
        });
      }

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          stderrBuf += chunk.toString();
        });
      }

      child.on('error', (err) => {
        const errRes: ImageGenResult = {
          status: 'error',
          run_id: runId,
          prompt: cleanPrompt,
          error_code: 'SPAWN_ERROR',
          error: err.message,
        };
        this.telemetry.runStep(runId, 'error', err.message, 'error');
        this.emitHud({ state: 'error', ...errRes, history: this.getHistory(4) });
        resolve(errRes);
      });

      child.on('close', () => {
        if (finalResult && finalResult.status === 'ok') {
          this.emitHud({
            state: 'done',
            phase: 'done',
            progress: 100,
            ...finalResult,
            history: this.getHistory(4),
          });
          resolve(finalResult);
          return;
        }
        const errRes: ImageGenResult = finalResult ?? {
          status: 'error',
          run_id: runId,
          prompt: cleanPrompt,
          error_code: 'GENERATION_FAILED',
          error: stderrBuf.trim() || 'Image generation failed without returning output.',
        };
        if (!finalResult) {
          this.telemetry.runStep(runId, 'error', errRes.error || 'Image generation failed', 'error');
        }
        this.emitHud({
          state: 'error',
          phase: 'error',
          progress: 0,
          ...errRes,
          history: this.getHistory(4),
        });
        resolve(errRes);
      });
    });
  }
}
