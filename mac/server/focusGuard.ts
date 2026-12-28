import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import type { RunTelemetryManager } from './runTelemetry.ts';

export class FocusGuardManager {
  readonly configPath: string;
  readonly logPath: string;
  readonly auditLogPath: string;
  readonly overrideFilePath: string;
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly lockScriptPath: string;
  private readonly telemetry: RunTelemetryManager;
  private readonly broadcastFn: (evt: Record<string, unknown>) => void;

  private proc: ChildProcess | null = null;
  private statusCache: Record<string, unknown> = {
    enabled: false,
    autoSchedule: false,
    enforcing: false,
    mode: 'off',
    pendingWarning: null,
  };

  constructor(opts: {
    pythonBin: string;
    scriptPath: string;
    telemetry: RunTelemetryManager;
    broadcast: (evt: Record<string, unknown>) => void;
  }) {
    this.pythonBin = opts.pythonBin;
    this.scriptPath = opts.scriptPath;
    this.lockScriptPath = path.join(path.dirname(opts.scriptPath), 'focus_lock.py');
    this.configPath = path.join(os.homedir(), '.mayra', 'focus_config.json');
    this.logPath = path.join(os.homedir(), '.mayra', 'focus_events.jsonl');
    this.auditLogPath = path.join(os.homedir(), '.mayra', 'focus_audit.log');
    this.overrideFilePath = path.join(os.homedir(), '.mayra', 'EMERGENCY_UNLOCK');
    this.telemetry = opts.telemetry;
    this.broadcastFn = opts.broadcast;
  }

  private formatRemainingHuman(seconds: number): string {
    const s = Math.max(0, Math.round(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const parts: string[] = [];
    if (h > 0) parts.push(`${h}h`);
    if (m > 0) parts.push(`${m}m`);
    if (parts.length === 0 || (h === 0 && m < 2 && sec > 0)) parts.push(`${sec}s`);
    return parts.join(' ');
  }

  private appendAudit(eventType: string, detail: Record<string, unknown>) {
    try {
      fs.mkdirSync(path.dirname(this.auditLogPath), { recursive: true });
      fs.appendFileSync(
        this.auditLogPath,
        `${JSON.stringify({ ts: new Date().toISOString(), event: eventType, ...detail })}\n`,
        'utf-8'
      );
    } catch {
      // ignore
    }
  }

  /**
   * Checks ~/.mayra/focus_config.json for an active hard lock (and consumes
   * ~/.mayra/EMERGENCY_UNLOCK only when it contains CONFIRM_EMERGENCY_UNLOCK).
   */
  getHardLockState(): {
    locked: boolean;
    locked_until: string | null;
    remaining_seconds: number;
    remaining_human: string | null;
  } {
    if (fs.existsSync(this.overrideFilePath)) {
      try {
        const content = fs.readFileSync(this.overrideFilePath, 'utf-8').trim();
        if (content.includes('CONFIRM_EMERGENCY_UNLOCK')) {
          fs.unlinkSync(this.overrideFilePath);
          const cfg = fs.existsSync(this.configPath)
            ? (JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Record<string, unknown>)
            : {};
          const prev = cfg.locked_until ?? null;
          cfg.locked_until = null;
          cfg.focus_enabled = false;
          cfg.enabled = false;
          fs.writeFileSync(this.configPath, JSON.stringify(cfg, null, 2), 'utf-8');
          this.appendAudit('emergency_unlock_file', { previous_locked_until: prev, token_verified: true });
          if (this.proc) this.sendCmd({ cmd: 'reload' });
        }
      } catch {
        // ignore
      }
    }

    if (!fs.existsSync(this.configPath)) {
      return { locked: false, locked_until: null, remaining_seconds: 0, remaining_human: null };
    }
    try {
      const cfg = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Record<string, unknown>;
      const rawUntil = cfg.locked_until;
      if (typeof rawUntil !== 'string' || !rawUntil.trim()) {
        return { locked: false, locked_until: null, remaining_seconds: 0, remaining_human: null };
      }
      const untilMs = Date.parse(rawUntil);
      const diffSec = Math.floor((untilMs - Date.now()) / 1000);
      if (Number.isFinite(diffSec) && diffSec > 0) {
        return {
          locked: true,
          locked_until: rawUntil,
          remaining_seconds: diffSec,
          remaining_human: this.formatRemainingHuman(diffSec),
        };
      }
      return { locked: false, locked_until: null, remaining_seconds: 0, remaining_human: null };
    } catch {
      return { locked: false, locked_until: null, remaining_seconds: 0, remaining_human: null };
    }
  }

  private buildLockedRejection(actionLabel: string, source: 'hud' | 'voice' = 'hud'): Record<string, unknown> {
    const lock = this.getHardLockState();
    const untilClock = lock.locked_until
      ? new Date(lock.locked_until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : '';
    const speechText = `Focus Mode is locked until ${untilClock || 'scheduled time'} (${lock.remaining_human || ''} remaining).`;
    const runId = this.telemetry.createRunId('focus_lock');
    this.telemetry.runStep(
      runId,
      'verify',
      `LOCKED: blocked ${actionLabel} (${source}) — ${lock.remaining_human} remaining`,
      'error',
      { meta: { badge: 'LOCKED', locked_until: lock.locked_until, remaining_seconds: lock.remaining_seconds } }
    );
    this.appendAudit('early_disable_blocked', { action: actionLabel, source, locked_until: lock.locked_until });
    this.broadcastFn({
      event: 'focus_lock',
      locked: true,
      badge: 'LOCKED',
      locked_until: lock.locked_until,
      remaining_seconds: lock.remaining_seconds,
      remaining_human: lock.remaining_human,
      blockedAction: actionLabel,
      speechText,
    });
    return {
      ok: false,
      errorCode: 'FOCUS_LOCKED',
      locked: true,
      hudBadge: 'LOCKED',
      locked_until: lock.locked_until,
      remaining_seconds: lock.remaining_seconds,
      remaining_human: lock.remaining_human,
      speechText,
      error: speechText,
    };
  }

  async lockFocus(expression: string, source: 'hud' | 'voice' = 'voice'): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const child = spawn(
        this.pythonBin,
        [this.lockScriptPath, 'lock', '--until', expression, '--source', source],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
      let out = '';
      let err = '';
      child.stdout?.on('data', (c) => {
        out += c.toString();
      });
      child.stderr?.on('data', (c) => {
        err += c.toString();
      });
      child.on('close', () => {
        try {
          const parsed = JSON.parse(out.trim()) as Record<string, unknown>;
          if (parsed.ok) {
            this.statusCache = {
              ...this.statusCache,
              enabled: true,
              focus_enabled: true,
              enforcing: true,
              mode: 'hard_lock',
              locked: true,
              locked_until: parsed.locked_until,
              remaining_seconds: parsed.remaining_seconds,
              remaining_human: parsed.remaining_human,
            };
            this.sendCmd({ cmd: 'reload' });
            const runId = this.telemetry.createRunId('focus_lock');
            this.telemetry.runStep(
              runId,
              'done',
              `LOCKED until ${String(parsed.end_clock || parsed.locked_until)} (${String(parsed.remaining_human || '')})`,
              'ok',
              { meta: { badge: 'LOCKED', locked_until: parsed.locked_until, source } }
            );
            this.broadcastFn({
              event: 'focus_lock',
              locked: true,
              badge: 'LOCKED',
              locked_until: parsed.locked_until,
              remaining_seconds: parsed.remaining_seconds,
              remaining_human: parsed.remaining_human,
              speechText: parsed.speechText,
            });
            this.broadcastFn({ event: 'focus_status', ...this.statusCache });
          }
          resolve(parsed);
        } catch {
          resolve({ ok: false, error: err.trim() || 'Could not parse focus lock duration.' });
        }
      });
    });
  }

  private ensureWorker(): ChildProcess {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) {
      return this.proc;
    }

    const child = spawn(this.pythonBin, [this.scriptPath, '--serve'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = child;

    if (child.stdout) {
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const evt = JSON.parse(trimmed) as Record<string, unknown>;
          const kind = String(evt.event || '');
          if (kind === 'focus_status') {
            this.statusCache = { ...this.statusCache, ...evt };
            this.broadcastFn({ event: 'focus_status', ...this.statusCache });
          } else if (kind === 'focus_warning') {
            const runId = this.telemetry.createRunId('focus_guard');
            this.telemetry.runStep(
              runId,
              'intent',
              String(evt.warningText || `Blocked ${String(evt.target)} — closing in 10s`),
              'running'
            );
            this.statusCache = {
              ...this.statusCache,
              pendingWarning: {
                kind: evt.kind,
                target: evt.target,
                app: evt.app,
                secondsLeft: evt.secondsLeft,
                warningText: evt.warningText,
              },
            };
            this.broadcastFn(evt);
            this.broadcastFn({ event: 'focus_status', ...this.statusCache });
          } else if (kind === 'focus_countdown') {
            this.statusCache = {
              ...this.statusCache,
              pendingWarning: {
                kind: evt.kind,
                target: evt.target,
                app: evt.app,
                secondsLeft: evt.secondsLeft,
              },
            };
            this.broadcastFn(evt);
          } else if (kind === 'focus_warning_cleared') {
            this.statusCache = { ...this.statusCache, pendingWarning: null };
            this.broadcastFn(evt);
            this.broadcastFn({ event: 'focus_status', ...this.statusCache });
          } else if (kind === 'yt_gate') {
            const st = String(evt.status || 'REVIEWING');
            const runId = this.telemetry.createRunId('yt_gate');
            this.telemetry.runStep(
              runId,
              st === 'REVIEWING' ? 'resolve' : st === 'ALLOWED' ? 'done' : 'verify',
              `YT Gate [${st}]: ${String(evt.title || evt.url || 'YouTube')}`,
              st === 'BLOCKED' ? 'error' : st === 'HOLD_FOR_REVIEW' ? 'skipped' : st === 'REVIEWING' ? 'running' : 'ok',
              { meta: { ytStatus: st } }
            );
            this.statusCache = { ...this.statusCache, lastYtGate: evt };
            this.broadcastFn(evt);
          } else if (kind === 'focus_enforced') {
            const runId = this.telemetry.createRunId('focus_guard');
            this.telemetry.runStep(
              runId,
              'done',
              evt.kind === 'app'
                ? `Gracefully quit ${String(evt.target)}`
                : `Redirected distraction tab ${String(evt.target)}`,
              'ok'
            );
            this.statusCache = { ...this.statusCache, pendingWarning: null };
            this.broadcastFn(evt);
            this.broadcastFn({ event: 'focus_status', ...this.statusCache });
          } else if (kind === 'focus_break' || kind === 'focus_unlock') {
            const inner = (evt.status as Record<string, unknown>) || {};
            this.statusCache = { ...this.statusCache, ...inner, pendingWarning: null };
            this.broadcastFn({ event: 'focus_status', ...this.statusCache });
          }
        } catch {
          // ignore non-JSON stdout
        }
      });
    }

    child.on('exit', () => {
      if (this.proc === child) this.proc = null;
    });

    return child;
  }

  private sendCmd(payload: Record<string, unknown>) {
    const child = this.ensureWorker();
    try {
      child.stdin?.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // ignore closed pipe
    }
  }

  /** Lazily reads config without spinning up polling if Focus Guard is off. */
  getStatus(): Record<string, unknown> {
    if (!this.proc && fs.existsSync(this.configPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Record<string, unknown>;
        this.statusCache = {
          ...this.statusCache,
          enabled: Boolean(cfg.enabled),
          autoSchedule: Boolean(cfg.auto_schedule),
          configPath: this.configPath,
          logPath: this.logPath,
          config: cfg,
        };
      } catch {
        // ignore parse error
      }
    }
    const lock = this.getHardLockState();
    return {
      ...this.statusCache,
      locked: lock.locked,
      locked_until: lock.locked_until,
      remaining_seconds: lock.remaining_seconds,
      remaining_human: lock.remaining_human,
      enforcing: lock.locked ? true : this.statusCache.enforcing,
      mode: lock.locked ? 'hard_lock' : this.statusCache.mode,
      configPath: this.configPath,
      logPath: this.logPath,
      auditLogPath: this.auditLogPath,
    };
  }

  toggle(enabled: boolean, source: 'hud' | 'voice' = 'hud'): Record<string, unknown> {
    if (!enabled && this.getHardLockState().locked) {
      return this.buildLockedRejection('disable_focus', source);
    }
    this.statusCache = {
      ...this.statusCache,
      enabled,
      enforcing: enabled,
      mode: enabled ? 'manual_focus' : 'off',
      source,
      pendingWarning: null,
    };
    if (enabled) {
      this.sendCmd({ cmd: 'toggle', enabled: true });
    } else if (this.proc) {
      this.sendCmd({ cmd: 'toggle', enabled: false });
      this.stop();
    } else {
      this.persistEnabledFlag(false);
    }
    const runId = this.telemetry.createRunId('focus_guard');
    this.telemetry.runStep(
      runId,
      'done',
      `Focus Mode ${enabled ? 'ON' : 'OFF'} (${source})`,
      'ok',
      { meta: { enabled, source } }
    );
    this.broadcastFn({ event: 'focus_status', ...this.statusCache });
    if (!enabled) {
      this.broadcastFn({ event: 'focus_warning_cleared', reason: 'disabled', source });
    }
    return this.getStatus();
  }

  setMode(opts: {
    enabled?: boolean;
    mode?: string;
    minutes?: number;
    source?: 'hud' | 'voice';
  }): Record<string, unknown> {
    const source = opts.source === 'voice' ? 'voice' : 'hud';
    const rawMode = (opts.mode || '').trim().toLowerCase();

    if (rawMode === 'break') {
      if (this.getHardLockState().locked) {
        return this.buildLockedRejection('start_break', source);
      }
      const res = this.startBreak(opts.minutes ?? 10, source);
      return { ...res, source };
    }

    if (rawMode === 'off' || opts.enabled === false) {
      if (this.getHardLockState().locked) {
        return this.buildLockedRejection('disable_focus', source);
      }
      return { ok: true, ...this.toggle(false, source) };
    }

    if (rawMode === 'focus' || rawMode === 'study' || opts.enabled === true) {
      return { ok: true, ...this.toggle(true, source) };
    }

    return { ok: false, error: 'Specify enabled (boolean) or mode ("focus"|"study"|"break"|"off").' };
  }

  private persistEnabledFlag(enabled: boolean) {
    try {
      let existing: Record<string, unknown> = {};
      if (fs.existsSync(this.configPath)) {
        existing = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Record<string, unknown>;
      }
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify({ ...existing, enabled }, null, 2), 'utf-8');
    } catch {
      // ignore
    }
  }

  startBreak(minutes?: number, source: 'hud' | 'voice' = 'hud'): Record<string, unknown> {
    if (this.getHardLockState().locked) {
      return this.buildLockedRejection('start_break', source);
    }
    const mins = Math.max(1, Math.min(60, Number(minutes ?? 10)));
    if (this.proc) {
      this.sendCmd({ cmd: 'break', minutes: mins });
    }
    const runId = this.telemetry.createRunId('focus_guard');
    this.telemetry.runStep(runId, 'done', `Study break started (${mins}m, ${source})`, 'ok');
    this.statusCache = {
      ...this.statusCache,
      enforcing: false,
      mode: 'break',
      source,
      breakRemainingSeconds: mins * 60,
      pendingWarning: null,
    };
    this.broadcastFn({ event: 'focus_status', ...this.statusCache });
    return { ok: true, breakMinutes: mins, ...this.statusCache };
  }

  emergencyUnlock(reason = 'urgent work', confirmToken = ''): Record<string, unknown> {
    // Hard lock blocks casual UI emergency unlock; requires CONFIRM_EMERGENCY_UNLOCK audit escape
    if (this.getHardLockState().locked) {
      if (confirmToken.trim() !== 'CONFIRM_EMERGENCY_UNLOCK') {
        this.appendAudit('emergency_unlock_rejected', { reason, method: 'api_without_token' });
        return {
          ...this.buildLockedRejection('emergency_unlock', 'hud'),
          error:
            'Focus Mode is hard-locked. Use CLI override: python3 scripts/focus_lock.py unlock --confirm CONFIRM_EMERGENCY_UNLOCK --reason "..."',
        };
      }
      const prev = this.getHardLockState().locked_until;
      this.saveConfig({ locked_until: null, focus_enabled: false, enabled: false });
      this.appendAudit('emergency_unlock_override', {
        method: 'api_verified_token',
        reason,
        previous_locked_until: prev,
      });
      this.statusCache = {
        ...this.statusCache,
        locked: false,
        locked_until: null,
        remaining_seconds: 0,
        remaining_human: null,
        enabled: false,
        enforcing: false,
        mode: 'off',
      };
      this.broadcastFn({ event: 'focus_lock', locked: false, badge: null });
      this.broadcastFn({ event: 'focus_status', ...this.statusCache });
      return { ok: true, unlocked: true, auditLogPath: this.auditLogPath, ...this.statusCache };
    }
    const nowMs = Date.now();
    const cooldownUntil = Number(this.statusCache._cooldownUntilMs ?? 0);
    if (nowMs < cooldownUntil) {
      const rem = Math.ceil((cooldownUntil - nowMs) / 1000);
      return {
        ok: false,
        errorCode: 'COOLDOWN_ACTIVE',
        cooldownRemainingSeconds: rem,
        error: `Emergency Unlock is on cooldown (${rem}s remaining).`,
      };
    }

    const cfg = (this.statusCache.config as Record<string, unknown>) || {};
    const unlockMins = Math.max(1, Math.min(45, Number(cfg.emergency_unlock_minutes ?? 15)));
    const cooldownMins = Math.max(unlockMins, Number(cfg.emergency_unlock_cooldown_minutes ?? 30));

    if (this.proc) {
      this.sendCmd({ cmd: 'unlock', reason });
    }
    const runId = this.telemetry.createRunId('focus_guard');
    this.telemetry.runStep(runId, 'done', `Emergency Unlock (${unlockMins}m): ${reason}`, 'skipped');

    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      fs.appendFileSync(
        this.logPath,
        `${JSON.stringify({
          ts: new Date().toISOString(),
          event: 'emergency_unlock',
          reason,
          unlockMinutes: unlockMins,
          cooldownMinutes: cooldownMins,
        })}\n`,
        'utf-8'
      );
    } catch {
      // ignore
    }

    this.statusCache = {
      ...this.statusCache,
      enforcing: false,
      mode: 'emergency_unlock',
      unlockRemainingSeconds: unlockMins * 60,
      unlockCooldownRemainingSeconds: cooldownMins * 60,
      _cooldownUntilMs: nowMs + cooldownMins * 60 * 1000,
      pendingWarning: null,
    };
    this.broadcastFn({ event: 'focus_status', ...this.statusCache });
    return { ok: true, unlockMinutes: unlockMins, cooldownMinutes: cooldownMins, ...this.statusCache };
  }

  sendYtDecision(key: string, decision: 'allow' | 'block', browserApp = ''): Record<string, unknown> {
    if (this.proc) {
      this.sendCmd({ cmd: 'yt_decision', key, decision, browserApp });
    }
    const status = decision === 'allow' ? 'ALLOWED' : 'BLOCKED';
    this.statusCache = {
      ...this.statusCache,
      lastYtGate: {
        event: 'yt_gate',
        key,
        status,
        reason: `Manually ${decision === 'allow' ? 'approved' : 'blocked'} (one-word review).`,
      },
    };
    this.broadcastFn(this.statusCache.lastYtGate as Record<string, unknown>);
    return { ok: true, key, status };
  }

  async checkYouTubeUrl(url: string): Promise<Record<string, unknown>> {
    const ytScript = path.join(path.dirname(this.scriptPath), 'yt_guard.py');
    const runId = this.telemetry.createRunId('yt_gate');
    this.telemetry.runStep(runId, 'resolve', `Inspecting YouTube URL…`, 'running');
    this.broadcastFn({ event: 'yt_gate', status: 'REVIEWING', url, title: 'Inspecting YouTube video…' });

    return new Promise((resolve) => {
      const child = spawn(this.pythonBin, [ytScript, url], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout?.on('data', (c) => {
        out += c.toString();
      });
      child.on('close', () => {
        try {
          const verdict = JSON.parse(out.trim()) as Record<string, unknown>;
          const st = String(verdict.status || 'HOLD_FOR_REVIEW');
          this.telemetry.runStep(
            runId,
            st === 'ALLOWED' ? 'done' : 'verify',
            `YT Gate [${st}]: ${String(verdict.title || url)}`,
            st === 'BLOCKED' ? 'error' : st === 'HOLD_FOR_REVIEW' ? 'skipped' : 'ok'
          );
          this.statusCache = { ...this.statusCache, lastYtGate: { event: 'yt_gate', ...verdict } };
          this.broadcastFn({ event: 'yt_gate', ...verdict });
          resolve({ ok: true, ...verdict });
        } catch {
          const fallback = {
            ok: true,
            status: 'HOLD_FOR_REVIEW',
            url,
            title: 'YouTube Video',
            reason: 'Metadata fetch failed — held for review during study hours.',
            summary: 'Use Allow/Block or Emergency Unlock to override.',
          };
          this.telemetry.runStep(runId, 'verify', 'YT Gate [HOLD_FOR_REVIEW]: fetch failed', 'skipped');
          this.broadcastFn({ event: 'yt_gate', ...fallback });
          resolve(fallback);
        }
      });
    });
  }

  saveConfig(patch: Record<string, unknown>): Record<string, unknown> {
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(this.configPath)) {
      try {
        existing = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Record<string, unknown>;
      } catch {
        // ignore
      }
    }
    const merged = { ...existing, ...patch };
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(merged, null, 2), 'utf-8');
    if (this.proc) this.sendCmd({ cmd: 'reload' });
    this.statusCache = { ...this.statusCache, config: merged };
    return this.getStatus();
  }

  stop() {
    const child = this.proc;
    this.proc = null;
    if (child && !child.killed) {
      try {
        child.stdin?.write(`${JSON.stringify({ cmd: 'stop' })}\n`);
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      }, 400).unref?.();
    }
  }
}
