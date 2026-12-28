import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import type { GoogleGenAI } from '@google/genai';
import { DEFAULT_GROQ_VISION_MODEL, groqChat } from './groqClient.ts';

export interface ScreenShareStatus {
  sharing: boolean;
  paused: boolean;
  manualPaused: boolean;
  sensitivePaused: boolean;
  pauseReason: string | null;
  pauseOnSensitiveApp: boolean;
  activeApp: string;
  windowTitle: string;
  frameHash: string | null;
  width: number;
  height: number;
  framesSent: number;
  duplicatesSkipped: number;
  maxWidth: number;
  fps: number;
  updatedAt: string | null;
  hasLatestFrame: boolean;
  latestFramePath: string;
  snapshotUrl: string;
  wsUrl: string | null;
  lastError: string | null;
}

export class ScreenShareManager {
  private readonly pythonBin: string;
  private readonly scriptPath: string;
  private readonly screenDir: string;
  private readonly latestFramePath: string;
  private readonly broadcastFn: (evt: Record<string, unknown>) => void;
  private readonly getWsUrlFn: () => string | null;

  private proc: ChildProcess | null = null;
  private sharing = false;
  private manualPaused = false;
  private sensitivePaused = false;
  private pauseReason: string | null = null;
  private pauseOnSensitiveApp = true;
  private activeApp = '';
  private windowTitle = '';
  private frameHash: string | null = null;
  private width = 0;
  private height = 0;
  private framesSent = 0;
  private duplicatesSkipped = 0;
  private maxWidth = 1280;
  private fps = 1.0;
  private updatedAt: string | null = null;
  private lastError: string | null = null;

  constructor(opts: {
    pythonBin: string;
    scriptPath: string;
    screenDir?: string;
    broadcast: (evt: Record<string, unknown>) => void;
    getWsUrl: () => string | null;
  }) {
    this.pythonBin = opts.pythonBin;
    this.scriptPath = opts.scriptPath;
    this.screenDir = opts.screenDir ?? path.join(os.homedir(), '.mayra', 'screen');
    this.latestFramePath = path.join(this.screenDir, 'latest_frame.jpg');
    this.broadcastFn = opts.broadcast;
    this.getWsUrlFn = opts.getWsUrl;
  }

  getStatus(): ScreenShareStatus {
    const hasFrame =
      this.sharing &&
      !this.sensitivePaused &&
      fs.existsSync(this.latestFramePath);

    return {
      sharing: this.sharing,
      paused: this.manualPaused || this.sensitivePaused,
      manualPaused: this.manualPaused,
      sensitivePaused: this.sensitivePaused,
      pauseReason: this.pauseReason,
      pauseOnSensitiveApp: this.pauseOnSensitiveApp,
      activeApp: this.activeApp,
      windowTitle: this.windowTitle,
      frameHash: this.frameHash,
      width: this.width,
      height: this.height,
      framesSent: this.framesSent,
      duplicatesSkipped: this.duplicatesSkipped,
      maxWidth: this.maxWidth,
      fps: this.fps,
      updatedAt: this.updatedAt,
      hasLatestFrame: hasFrame,
      latestFramePath: this.latestFramePath,
      snapshotUrl: '/api/macos/screen/latest_frame.jpg',
      wsUrl: this.getWsUrlFn(),
      lastError: this.lastError,
    };
  }

  getLatestFrameBuffer(): Buffer | null {
    if (this.sensitivePaused || this.manualPaused) return null;
    if (!fs.existsSync(this.latestFramePath)) return null;
    try {
      return fs.readFileSync(this.latestFramePath);
    } catch {
      return null;
    }
  }

  getLatestFrameBase64IfFresh(maxAgeMs = 4500): string | null {
    if (!this.sharing || this.sensitivePaused || this.manualPaused || !this.updatedAt) {
      return null;
    }
    const age = Date.now() - Date.parse(this.updatedAt);
    if (!Number.isFinite(age) || age > maxAgeMs) return null;
    const buf = this.getLatestFrameBuffer();
    return buf ? buf.toString('base64') : null;
  }

  startShare(options?: {
    maxWidth?: number;
    fps?: number;
    pauseOnSensitiveApp?: boolean;
  }): ScreenShareStatus {
    if (options?.maxWidth !== undefined) {
      this.maxWidth = Math.max(1024, Math.min(1280, Math.round(options.maxWidth)));
    }
    if (options?.fps !== undefined) {
      this.fps = Math.max(0.25, Math.min(2.5, options.fps));
    }
    if (typeof options?.pauseOnSensitiveApp === 'boolean') {
      this.pauseOnSensitiveApp = options.pauseOnSensitiveApp;
    }

    if (this.proc) {
      this.manualPaused = false;
      this.pauseReason = this.sensitivePaused ? this.pauseReason : null;
      this.broadcastFn({ event: 'screen_status', ...this.getStatus() });
      return this.getStatus();
    }

    this.sharing = true;
    this.manualPaused = false;
    this.sensitivePaused = false;
    this.pauseReason = null;
    this.lastError = null;
    this.framesSent = 0;
    this.duplicatesSkipped = 0;

    const args = [
      this.scriptPath,
      '--max-width',
      String(this.maxWidth),
      '--fps',
      String(this.fps),
      '--out-dir',
      this.screenDir,
    ];
    if (!this.pauseOnSensitiveApp) {
      args.push('--no-privacy-pause');
    }

    const child = spawn(this.pythonBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = child;

    if (child.stdout) {
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const evt = JSON.parse(trimmed) as Record<string, unknown>;
          const kind = String(evt.event || '');
          if (kind === 'frame_update') {
            if (this.manualPaused) return;
            this.sensitivePaused = false;
            this.pauseReason = null;
            this.frameHash = String(evt.frameHash || '');
            this.width = Number(evt.width || 0);
            this.height = Number(evt.height || 0);
            this.activeApp = String(evt.activeApp || '');
            this.windowTitle = String(evt.windowTitle || '');
            this.framesSent = Number(evt.framesSent || this.framesSent + 1);
            this.duplicatesSkipped = Number(evt.duplicatesSkipped || this.duplicatesSkipped);
            this.updatedAt = String(evt.ts || new Date().toISOString());
            this.lastError = null;
            this.broadcastFn(evt);
          } else if (kind === 'share_paused') {
            this.sensitivePaused = true;
            this.pauseReason = String(evt.reason || 'Sensitive app active');
            this.activeApp = String(evt.activeApp || '');
            this.windowTitle = String(evt.windowTitle || '');
            this.frameHash = null;
            this.broadcastFn(evt);
          } else if (kind === 'share_resumed') {
            this.sensitivePaused = false;
            this.pauseReason = null;
            this.broadcastFn(evt);
          } else if (kind === 'capture_error') {
            this.lastError = String(evt.error || 'Capture error');
            this.broadcastFn(evt);
          } else {
            this.broadcastFn(evt);
          }
        } catch {
          // ignore non-JSON stdout
        }
      });
    }

    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = null;
        this.sharing = false;
        this.manualPaused = false;
        this.sensitivePaused = false;
        this.frameHash = null;
        try {
          if (fs.existsSync(this.latestFramePath)) {
            fs.unlinkSync(this.latestFramePath);
          }
        } catch {
          // ignore cleanup race
        }
        this.broadcastFn({ event: 'screen_status', ...this.getStatus() });
      }
    });

    child.on('error', (err) => {
      this.lastError = err.message;
      this.sharing = false;
      this.proc = null;
      this.broadcastFn({ event: 'screen_status', ...this.getStatus() });
    });

    this.broadcastFn({ event: 'screen_status', ...this.getStatus() });
    return this.getStatus();
  }

  stopShare(): ScreenShareStatus {
    const child = this.proc;
    this.proc = null;
    this.sharing = false;
    this.manualPaused = false;
    this.sensitivePaused = false;
    this.pauseReason = null;
    this.frameHash = null;
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore race
      }
    }
    try {
      if (fs.existsSync(this.latestFramePath)) {
        fs.unlinkSync(this.latestFramePath);
      }
    } catch {
      // ignore cleanup race
    }
    this.broadcastFn({ event: 'share_stopped', ts: new Date().toISOString() });
    this.broadcastFn({ event: 'screen_status', ...this.getStatus() });
    return this.getStatus();
  }

  setManualPaused(paused: boolean): ScreenShareStatus {
    this.manualPaused = paused;
    this.pauseReason = paused
      ? 'Manually paused by user'
      : this.sensitivePaused
        ? this.pauseReason
        : null;
    if (paused && fs.existsSync(this.latestFramePath)) {
      try {
        fs.unlinkSync(this.latestFramePath);
      } catch {
        // ignore
      }
    }
    this.broadcastFn({
      event: paused ? 'share_paused' : 'share_resumed',
      reason: this.pauseReason,
      ts: new Date().toISOString(),
    });
    this.broadcastFn({ event: 'screen_status', ...this.getStatus() });
    return this.getStatus();
  }

  setPrivacyPause(enabled: boolean): ScreenShareStatus {
    this.pauseOnSensitiveApp = enabled;
    if (this.proc) {
      // Restart streamer cleanly with updated flag
      this.stopShare();
      return this.startShare({ pauseOnSensitiveApp: enabled });
    }
    this.broadcastFn({ event: 'screen_status', ...this.getStatus() });
    return this.getStatus();
  }

  /**
   * On-Demand Vision Hook: Sends ONLY the latest captured safe frame.
   * Prefers Groq Vision (`qwen/qwen3.8-27b`) to save Gemini quota, then falls back to Gemini Vision.
   */
  async askAboutLatestFrame(
    ai: GoogleGenAI | null,
    question: string,
    groq?: { apiKey: string; visionModel?: string } | null
  ): Promise<{
    ok: boolean;
    answer?: string;
    provider?: 'groq' | 'gemini';
    model?: string;
    activeApp?: string;
    windowTitle?: string;
    frameHash?: string | null;
    error?: string;
  }> {
    if (this.sensitivePaused) {
      return {
        ok: false,
        error: this.pauseReason || 'Screen sharing is paused for privacy because a sensitive app is active.',
      };
    }
    const buf = this.getLatestFrameBuffer();
    if (!buf) {
      return {
        ok: false,
        error: this.sharing
          ? 'No safe screen frame captured yet. Try again in a moment.'
          : 'Screen sharing is OFF. Turn on Screen Sharing first to let Myraa see your screen.',
      };
    }

    const base64 = buf.toString('base64');
    const prompt =
      `You are Myraa looking at the user's macOS screen right now (${this.activeApp || 'unknown app'} — ${this.windowTitle || ''}).\n` +
      `Answer crisply and helpfully in natural conversational Hindi (keeping technical terms natural) in 1-3 sentences.\n\n` +
      `Question: ${question.trim() || 'Explain what is currently on my screen.'}`;

    if (groq?.apiKey) {
      const visionModel = (groq.visionModel || DEFAULT_GROQ_VISION_MODEL).trim() || DEFAULT_GROQ_VISION_MODEL;
      const groqRes = await groqChat({
        apiKey: groq.apiKey,
        model: visionModel,
        prompt,
        imageBase64: base64,
        imageMimeType: 'image/jpeg',
        temperature: 0.3,
        maxTokens: 500,
        timeoutMs: 20000,
      });
      if (groqRes.ok && groqRes.text) {
        return {
          ok: true,
          answer: groqRes.text,
          provider: 'groq',
          model: groqRes.model,
          activeApp: this.activeApp,
          windowTitle: this.windowTitle,
          frameHash: this.frameHash,
        };
      }
      if (!ai) {
        return {
          ok: false,
          error: groqRes.error || 'Groq vision request failed and no Gemini fallback key is configured.',
        };
      }
    }

    if (!ai) {
      return {
        ok: false,
        error: 'Configure a Groq API key (Settings → Keys) or Gemini API key to inspect your screen.',
      };
    }

    try {
      const res = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: base64,
                },
              },
              {
                text: prompt,
              },
            ],
          },
        ],
      });
      return {
        ok: true,
        answer: res.text?.trim() || 'I can see your screen, though nothing specific stood out.',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        activeApp: this.activeApp,
        windowTitle: this.windowTitle,
        frameHash: this.frameHash,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Vision request failed.',
      };
    }
  }
}
