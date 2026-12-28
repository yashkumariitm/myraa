import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import crypto from 'crypto';
import type { RunTelemetryManager } from './runTelemetry.ts';

export interface ShopperProduct {
  title: string;
  price: string;
  url: string;
  site: 'amazon' | 'flipkart';
}

export interface ShopperResult {
  ok: boolean;
  run_id?: string;
  status?: string;
  pauseKind?: string;
  site?: string;
  query?: string;
  url?: string;
  results?: ShopperProduct[];
  variantKind?: string;
  variantOptions?: string[];
  buttonClicked?: string;
  cartCountBefore?: number | null;
  cartCountAfter?: number | null;
  cartCountIncreased?: boolean;
  addedBannerVisible?: boolean;
  screenshotFile?: string | null;
  screenshotUrl?: string | null;
  hudMessage?: string;
  error?: string;
  pendingConfirmation?: {
    url: string;
    title?: string;
    price?: string;
    site?: string;
  };
  [key: string]: unknown;
}

interface PendingRpc {
  resolve: (data: ShopperResult) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export function validateShopperHost(rawUrl: string): { ok: boolean; site?: 'amazon' | 'flipkart'; error?: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only https:// amazon.in and flipkart.com URLs are allowed.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'amazon.in' || host.endsWith('.amazon.in')) {
      return { ok: true, site: 'amazon' };
    }
    if (host === 'flipkart.com' || host.endsWith('.flipkart.com')) {
      return { ok: true, site: 'flipkart' };
    }
    return { ok: false, error: `Host "${host}" is not allowed.` };
  } catch {
    return { ok: false, error: 'Invalid product URL.' };
  }
}

export class ShopperManager {
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly screenshotDir: string;
  private readonly telemetry: RunTelemetryManager;
  private readonly broadcastFn: (evt: Record<string, unknown>) => void;

  private proc: ChildProcess | null = null;
  private pending = new Map<string, PendingRpc>();
  private lastState: ShopperResult | null = null;

  constructor(opts: {
    pythonBin: string;
    scriptPath: string;
    screenshotDir?: string;
    telemetry: RunTelemetryManager;
    broadcast: (evt: Record<string, unknown>) => void;
  }) {
    this.pythonBin = opts.pythonBin;
    this.scriptPath = opts.scriptPath;
    this.screenshotDir = opts.screenshotDir ?? path.join(os.homedir(), '.mayra', 'shopper');
    this.telemetry = opts.telemetry;
    this.broadcastFn = opts.broadcast;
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
          const msg = JSON.parse(trimmed) as {
            event?: string;
            req_id?: string;
            run_id?: string;
            phase?: 'intent' | 'resolve' | 'launch' | 'wait_focus' | 'act' | 'verify' | 'done' | 'error';
            detail?: string;
            status?: 'running' | 'ok' | 'skipped' | 'error' | 'cancelled';
            data?: ShopperResult;
          };
          if (msg.event === 'shopper_step' && msg.run_id && msg.phase) {
            this.telemetry.runStep(
              msg.run_id,
              msg.phase,
              msg.detail || '',
              msg.status || 'ok'
            );
          } else if (msg.event === 'response' && msg.req_id) {
            const waiter = this.pending.get(msg.req_id);
            if (waiter) {
              clearTimeout(waiter.timer);
              this.pending.delete(msg.req_id);
              waiter.resolve(msg.data ?? { ok: false, error: 'Empty worker response.' });
            }
          }
        } catch {
          // ignore non-JSON stdout lines
        }
      });
    }

    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = null;
      }
      for (const [id, waiter] of this.pending.entries()) {
        clearTimeout(waiter.timer);
        waiter.resolve({ ok: false, error: 'Shopper browser worker exited unexpectedly.' });
        this.pending.delete(id);
      }
    });

    child.on('error', (err) => {
      if (this.proc === child) {
        this.proc = null;
      }
      for (const [id, waiter] of this.pending.entries()) {
        clearTimeout(waiter.timer);
        waiter.reject(err);
        this.pending.delete(id);
      }
    });

    return child;
  }

  private rpc(cmd: Record<string, unknown>, timeoutMs = 45000): Promise<ShopperResult> {
    const child = this.ensureWorker();
    const reqId = `rpc_${crypto.randomUUID().slice(0, 8)}`;
    return new Promise<ShopperResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        resolve({ ok: false, error: 'Browser request timed out. Check if the Chromium window is waiting for input.' });
      }, timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer });
      try {
        child.stdin?.write(`${JSON.stringify({ ...cmd, req_id: reqId })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err instanceof Error ? err : new Error('Failed to write to shopper worker.'));
      }
    });
  }

  async searchAndStageCart(opts: {
    site?: string;
    query: string;
    maxResults?: number;
  }): Promise<ShopperResult> {
    const runId = this.telemetry.createRunId('add_to_cart_search');
    const cleanQuery = (opts.query || '').trim();
    if (!cleanQuery) {
      this.telemetry.runStep(runId, 'error', 'Missing product search query', 'error');
      return { ok: false, run_id: runId, error: 'query is required.' };
    }
    const site = (opts.site || 'amazon').toLowerCase().includes('flip') ? 'flipkart' : 'amazon';
    const res = await this.rpc(
      {
        cmd: 'search',
        run_id: runId,
        site,
        query: cleanQuery,
        max_results: Math.max(1, Math.min(5, Math.round(opts.maxResults ?? 3))),
      },
      45000
    );
    this.lastState = { ...res, run_id: runId };
    this.broadcastFn({ event: 'shopper_update', ...this.lastState });
    return this.lastState;
  }

  async confirmAddToCart(opts: {
    url: string;
    confirmed: boolean;
    variant?: string;
    title?: string;
    price?: string;
  }): Promise<ShopperResult> {
    const hostCheck = validateShopperHost(opts.url);
    if (!hostCheck.ok) {
      return { ok: false, error: hostCheck.error };
    }

    // Safety guarantee: ALWAYS require explicit user confirmation before clicking Add to Cart
    if (opts.confirmed !== true) {
      const pending: ShopperResult = {
        ok: false,
        status: 'awaiting_confirmation',
        site: hostCheck.site,
        url: opts.url,
        hudMessage: 'Confirm before adding to cart',
        error: 'Explicit user confirmation is required before clicking Add to Cart.',
        pendingConfirmation: {
          url: opts.url,
          title: opts.title,
          price: opts.price,
          site: hostCheck.site,
        },
      };
      this.lastState = pending;
      this.broadcastFn({ event: 'shopper_update', ...pending });
      return pending;
    }

    const runId = this.telemetry.createRunId('add_to_cart_confirm');
    const res = await this.rpc(
      {
        cmd: 'add',
        run_id: runId,
        url: opts.url,
        variant: opts.variant || undefined,
      },
      45000
    );
    this.lastState = { ...res, run_id: runId };
    this.broadcastFn({ event: 'shopper_update', ...this.lastState });
    return this.lastState;
  }

  getScreenshotBuffer(fileName: string): Buffer | null {
    const safeBase = path.basename(fileName || '');
    if (!safeBase || !safeBase.endsWith('.jpg') || safeBase !== fileName) return null;
    const full = path.join(this.screenshotDir, safeBase);
    if (!fs.existsSync(full)) return null;
    try {
      return fs.readFileSync(full);
    } catch {
      return null;
    }
  }

  getLastState(): ShopperResult | null {
    return this.lastState;
  }

  close() {
    const child = this.proc;
    this.proc = null;
    if (child && !child.killed) {
      try {
        child.stdin?.write(`${JSON.stringify({ req_id: 'close', cmd: 'close' })}\n`);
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
      }, 600).unref?.();
    }
  }
}
