import { execFile, spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { promisify } from 'util';
import type { Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

const execFileAsync = promisify(execFile);

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ArrangeEvent {
  event: string;
  [key: string]: unknown;
}

export interface DirectArrangeOptions {
  rootDir: string;
  rules?: string | Record<string, unknown>;
  autoArrange?: boolean;
  dryRun?: boolean;
  destructive?: boolean;
  confirmDestructive?: boolean;
  paceMs?: number;
  showOverlay?: boolean;
  skipOpenFiles?: boolean;
  pythonBin: string;
  backendScript: string;
  overlayBinary: string;
  wsPort?: number;
}

export interface DirectArrangeResult {
  ok: boolean;
  autoArranged: boolean;
  dryRun: boolean;
  cancelled?: boolean;
  requiresConfirmation?: boolean;
  errorCode?: string;
  error?: string;
  rootDir?: string;
  rules?: unknown;
  moveCount?: number;
  categoryCounts?: Record<string, number>;
  skippedCount?: number;
  skippedOpenFiles?: string[];
  logId?: string | null;
  logPath?: string;
  moves?: Array<Record<string, unknown>>;
  bounds?: WindowBounds | null;
  finderFocused?: boolean;
  overlayActive?: boolean;
  wsUrl?: string | null;
}

const FOLDER_ALIASES: Record<string, string> = {
  downloads: '~/Downloads',
  download: '~/Downloads',
  desktop: '~/Desktop',
  documents: '~/Documents',
  document: '~/Documents',
  docs: '~/Documents',
  pictures: '~/Pictures',
  photos: '~/Pictures',
  music: '~/Music',
  movies: '~/Movies',
  videos: '~/Movies',
  home: '~',
};

/**
 * Resolves natural spoken folder aliases ("downloads", "my desktop", "documents")
 * into safe tilde-relative paths while leaving explicit paths untouched.
 */
export function resolveFolderAlias(rawInput: string): string {
  const cleaned = rawInput
    .trim()
    .replace(/^my\s+/i, '')
    .replace(/\s+folder$/i, '')
    .replace(/\s+directory$/i, '')
    .trim();
  if (!cleaned) return '~/Downloads';
  const alias = FOLDER_ALIASES[cleaned.toLowerCase()];
  return alias ?? rawInput.trim();
}

export function expandTildePath(inputPath: string, homeDir: string = os.homedir()): string {
  if (inputPath === '~') return homeDir;
  if (inputPath.startsWith('~/')) return path.join(homeDir, inputPath.slice(2));
  return inputPath;
}

/**
 * Parses Finder / AppleScript bounds (`x1, y1, x2, y2`) into `{ x, y, width, height }`.
 */
export function parseFinderBounds(raw: string): WindowBounds | null {
  const matches = raw.match(/-?\d+(?:\.\d+)?/g);
  if (!matches || matches.length < 4) return null;
  const x1 = Number(matches[0]);
  const y1 = Number(matches[1]);
  const x2 = Number(matches[2]);
  const y2 = Number(matches[3]);
  if (![x1, y1, x2, y2].every((n) => Number.isFinite(n))) return null;
  const width = Math.round(x2 - x1);
  const height = Math.round(y2 - y1);
  if (width < 160 || height < 120) return null;
  return {
    x: Math.round(x1),
    y: Math.round(y1),
    width,
    height,
  };
}

/**
 * Parses System Events window position & size (`x, y, w, h`) into `{ x, y, width, height }`.
 */
export function parseSystemEventsFrame(raw: string): WindowBounds | null {
  const matches = raw.match(/-?\d+(?:\.\d+)?/g);
  if (!matches || matches.length < 4) return null;
  const x = Number(matches[0]);
  const y = Number(matches[1]);
  const width = Number(matches[2]);
  const height = Number(matches[3]);
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return null;
  if (width < 160 || height < 120) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export async function focusFinderAndGetBounds(
  targetPath: string
): Promise<{ focused: boolean; bounds: WindowBounds | null }> {
  if (process.platform !== 'darwin') {
    return { focused: false, bounds: null };
  }

  let focused = false;
  try {
    await execFileAsync('/usr/bin/open', ['-a', 'Finder', targetPath], {
      shell: false,
      timeout: 5000,
    });
    focused = true;
  } catch {
    return { focused: false, bounds: null };
  }

  // Give Finder a brief beat to open and bring the folder window to front
  await new Promise((r) => setTimeout(r, 380));

  // Primary AppleScript: Finder native window bounds (matches target path name when possible)
  const finderScript = [
    'tell application "Finder"',
    '  activate',
    '  if (count of Finder windows) > 0 then',
    '    set b to bounds of front Finder window',
    '    return (item 1 of b as string) & "," & (item 2 of b as string) & "," & (item 3 of b as string) & "," & (item 4 of b as string)',
    '  end if',
    '  return ""',
    'end tell',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync('/usr/bin/osascript', ['-e', finderScript], {
      shell: false,
      timeout: 3500,
    });
    const parsed = parseFinderBounds(stdout.trim());
    if (parsed) {
      return { focused, bounds: parsed };
    }
  } catch {
    // Fall back to System Events window frame query
  }

  // Fallback AppleScript: System Events front window position + size
  const sysEventsScript = [
    'tell application "System Events"',
    '  if exists process "Finder" then',
    '    tell process "Finder"',
    '      if (count of windows) > 0 then',
    '        set p to position of front window',
    '        set s to size of front window',
    '        return (item 1 of p as string) & "," & (item 2 of p as string) & "," & (item 1 of s as string) & "," & (item 2 of s as string)',
    '      end if',
    '    end tell',
    '  end if',
    '  return ""',
    'end tell',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync('/usr/bin/osascript', ['-e', sysEventsScript], {
      shell: false,
      timeout: 3500,
    });
    const parsed = parseSystemEventsFrame(stdout.trim());
    return { focused, bounds: parsed };
  } catch {
    return { focused, bounds: null };
  }
}

export class DirectArrangeCoordinator {
  private readonly wsPort: number;
  private wss: WebSocketServer | null = null;
  private screenClients = new Set<WebSocket>();
  private wsReady = false;
  private sseClients = new Set<Response>();
  private activeOrganizer: ChildProcess | null = null;
  private activeOverlay: ChildProcess | null = null;
  private cancelRequested = false;
  private lastEvents: ArrangeEvent[] = [];

  constructor(wsPort = 8765) {
    this.wsPort = wsPort;
    this.initWebSocketServer();
  }

  private initWebSocketServer() {
    try {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: this.wsPort });
      wss.on('listening', () => {
        this.wsReady = true;
      });
      wss.on('error', () => {
        // Port 8765 may already be bound (e.g., another instance); SSE + stdin remain active
        this.wsReady = false;
        this.wss = null;
      });
      wss.on('connection', (socket, req) => {
        const reqPath = (req.url || '/').split('?')[0];
        if (reqPath === '/screen') {
          this.screenClients.add(socket);
          socket.on('close', () => this.screenClients.delete(socket));
          socket.on('error', () => this.screenClients.delete(socket));
          return;
        }
        // Send brief replay of current run's last event if active
        if (this.activeOrganizer && this.lastEvents.length > 0) {
          const head = this.lastEvents[0];
          if (head && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify(head));
          }
        }
        socket.on('message', (raw) => {
          try {
            const msg = JSON.parse(raw.toString()) as { event?: string };
            if (msg?.event === 'cancel') {
              this.cancelActiveRun('ws_client');
            }
          } catch {
            // Ignore malformed client frames
          }
        });
      });
      this.wss = wss;
    } catch {
      this.wsReady = false;
      this.wss = null;
    }
  }

  getWsUrl(): string | null {
    return this.wsReady ? `ws://localhost:${this.wsPort}` : null;
  }

  getScreenWsUrl(): string | null {
    return this.wsReady ? `ws://localhost:${this.wsPort}/screen` : null;
  }

  broadcastScreenEvent(evt: ArrangeEvent) {
    const line = JSON.stringify(evt);
    for (const client of this.screenClients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(line);
        } catch {
          this.screenClients.delete(client);
        }
      }
    }
    for (const res of this.sseClients) {
      try {
        res.write(`event: ${evt.event}\ndata: ${line}\n\n`);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  attachSseClient(res: Response) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`data: ${JSON.stringify({ event: 'connected', wsUrl: this.getWsUrl() })}\n\n`);

    this.sseClients.add(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        this.sseClients.delete(res);
      }
    }, 15000);

    res.on('close', () => {
      clearInterval(keepAlive);
      this.sseClients.delete(res);
    });
  }

  broadcast(evt: ArrangeEvent) {
    const line = JSON.stringify(evt);
    if (evt.event === 'scan_start') {
      this.lastEvents = [evt];
    } else if (this.lastEvents.length < 200) {
      this.lastEvents.push(evt);
    }

    // 1. WebSocket clients (ws://localhost:8765)
    if (this.wss) {
      for (const client of this.wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          try {
            client.send(line);
          } catch {
            // ignore closed socket
          }
        }
      }
    }

    // 2. Local SSE subscribers (/api/macos/files/arrange-stream)
    for (const res of this.sseClients) {
      try {
        res.write(`event: ${evt.event}\ndata: ${line}\n\n`);
      } catch {
        this.sseClients.delete(res);
      }
    }

    // 3. Direct NDJSON pipe to native macOS scanner overlay stdin
    if (this.activeOverlay?.stdin && !this.activeOverlay.stdin.destroyed) {
      try {
        this.activeOverlay.stdin.write(line + '\n');
      } catch {
        // Overlay may have auto-closed
      }
    }
  }

  cancelActiveRun(source = 'user'): boolean {
    this.cancelRequested = true;
    const hadActive = Boolean(this.activeOrganizer);
    if (this.activeOrganizer && !this.activeOrganizer.killed) {
      try {
        // SIGTERM tells macos_backend.py to stop after the in-flight move and still write the undo log
        this.activeOrganizer.kill('SIGTERM');
      } catch {
        // Ignore race condition
      }
    }
    this.broadcast({ event: 'cancel_requested', source });
    return hadActive;
  }

  private spawnOverlay(
    folderLabel: string,
    bounds: WindowBounds | null,
    overlayBinary: string
  ): ChildProcess | null {
    if (process.platform !== 'darwin' || !fs.existsSync(overlayBinary)) {
      return null;
    }

    const args: string[] = ['--folder', folderLabel, '--auto-close', '2.5'];
    if (bounds) {
      args.push(
        '--x',
        String(bounds.x),
        '--y',
        String(bounds.y),
        '--width',
        String(bounds.width),
        '--height',
        String(bounds.height)
      );
    }
    const wsUrl = this.getWsUrl();
    if (wsUrl) {
      args.push('--ws', wsUrl);
    }

    try {
      const child = spawn(overlayBinary, args, {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      this.activeOverlay = child;

      if (child.stdout) {
        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', (line) => {
          try {
            const parsed = JSON.parse(line.trim()) as { event?: string };
            if (parsed?.event === 'cancel_requested') {
              this.cancelActiveRun('esc_key');
            }
          } catch {
            // Ignore non-JSON lines
          }
        });
      }

      child.on('exit', () => {
        if (this.activeOverlay === child) {
          this.activeOverlay = null;
        }
      });
      child.on('error', () => {
        if (this.activeOverlay === child) {
          this.activeOverlay = null;
        }
      });

      return child;
    } catch {
      return null;
    }
  }

  async run(options: DirectArrangeOptions): Promise<DirectArrangeResult> {
    const resolvedAlias = resolveFolderAlias(options.rootDir);
    const autoArrange = options.autoArrange !== false;
    const isDestructive = options.destructive === true;
    const confirmDestructive = options.confirmDestructive !== false;

    // Only destructive deletes require confirmation — standard folder moves bypass gates when autoArrange=true
    if (isDestructive && confirmDestructive) {
      return {
        ok: false,
        autoArranged: false,
        dryRun: true,
        requiresConfirmation: true,
        errorCode: 'CONFIRM_DESTRUCTIVE_REQUIRED',
        error: 'Destructive delete operations always require explicit user confirmation.',
      };
    }

    // If autoArrange is false, honor dryRun strictly (defaulting to true)
    const dryRun = options.dryRun !== undefined ? options.dryRun : !autoArrange;

    // Serialize active runs cleanly
    if (this.activeOrganizer) {
      return {
        ok: false,
        autoArranged: false,
        dryRun,
        errorCode: 'ARRANGE_IN_PROGRESS',
        error: 'A folder arrange scan is already running. Press Esc or wait for it to finish.',
      };
    }

    const serializedRules =
      typeof options.rules === 'string' && options.rules.trim()
        ? options.rules.trim()
        : options.rules && typeof options.rules === 'object' && !Array.isArray(options.rules)
          ? JSON.stringify(options.rules)
          : 'by_type';

    this.cancelRequested = false;

    // Check safety & path validity quickly via dry-run first when executing, before opening Finder
    const expandedTarget = expandTildePath(resolvedAlias);
    const checkBlocked = /^(?:\/Applications|\/System|\/Library|\/private|\/etc|\/var)/.test(
      expandedTarget
    );
    const looksProtected =
      /(?:^|\/)(\.ssh|\.aws|\.gnupg|Keychains)(?:\/|$)/i.test(expandedTarget);

    let finderFocused = false;
    let bounds: WindowBounds | null = null;
    let overlayActive = false;

    if (!dryRun && !checkBlocked && !looksProtected && fs.existsSync(expandedTarget)) {
      const focusInfo = await focusFinderAndGetBounds(expandedTarget);
      finderFocused = focusInfo.focused;
      bounds = focusInfo.bounds;

      if (options.showOverlay !== false) {
        const overlay = this.spawnOverlay(resolvedAlias, bounds, options.overlayBinary);
        overlayActive = overlay !== null;
        if (bounds && overlayActive) {
          this.broadcast({ event: 'bounds', bounds });
        }
      }
    }

    const paceMs =
      typeof options.paceMs === 'number' && Number.isFinite(options.paceMs)
        ? Math.max(0, Math.min(2000, Math.round(options.paceMs)))
        : dryRun
          ? 0
          : 260;

    const cliArgs = [
      options.backendScript,
      'organize',
      '--root-dir',
      resolvedAlias,
      '--rules',
      serializedRules,
      '--stream',
      '--pace-ms',
      String(paceMs),
    ];
    if (!dryRun) {
      cliArgs.push('--execute');
    }
    if (options.skipOpenFiles === false) {
      cliArgs.push('--no-skip-open');
    }

    return await new Promise<DirectArrangeResult>((resolve) => {
      const child = spawn(options.pythonBin, cliArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.activeOrganizer = child;

      let finalPayload: Record<string, unknown> | null = null;
      let stderrBuf = '';

      if (child.stdout) {
        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const evt = JSON.parse(trimmed) as ArrangeEvent;
            if (evt.event === 'result') {
              finalPayload = evt;
            } else {
              this.broadcast({
                ...evt,
                ...(bounds && evt.event === 'scan_start' ? { bounds } : {}),
              });
            }
          } catch {
            // Ignore non-JSON lines
          }
        });
      }

      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          stderrBuf += chunk.toString();
        });
      }

      child.on('error', (err) => {
        if (this.activeOrganizer === child) {
          this.activeOrganizer = null;
        }
        this.broadcast({ event: 'close' });
        resolve({
          ok: false,
          autoArranged: !dryRun,
          dryRun,
          error: err.message,
          bounds,
          finderFocused,
          overlayActive,
          wsUrl: this.getWsUrl(),
        });
      });

      child.on('close', () => {
        if (this.activeOrganizer === child) {
          this.activeOrganizer = null;
        }

        if (finalPayload) {
          if (!finalPayload.ok && overlayActive) {
            this.broadcast({ event: 'close' });
          }
          resolve({
            ok: Boolean(finalPayload.ok),
            autoArranged: !dryRun && Boolean(finalPayload.ok),
            dryRun: Boolean(finalPayload.dryRun ?? dryRun),
            cancelled: Boolean(finalPayload.cancelled ?? this.cancelRequested),
            errorCode:
              typeof finalPayload.errorCode === 'string' ? finalPayload.errorCode : undefined,
            error: typeof finalPayload.error === 'string' ? finalPayload.error : undefined,
            rootDir:
              typeof finalPayload.rootDir === 'string' ? finalPayload.rootDir : resolvedAlias,
            rules: finalPayload.rules,
            moveCount: Number(finalPayload.moveCount ?? 0),
            categoryCounts:
              finalPayload.categoryCounts && typeof finalPayload.categoryCounts === 'object'
                ? (finalPayload.categoryCounts as Record<string, number>)
                : {},
            skippedCount: Number(finalPayload.skippedCount ?? 0),
            skippedOpenFiles: Array.isArray(finalPayload.skippedOpenFiles)
              ? (finalPayload.skippedOpenFiles as unknown[]).map(String)
              : [],
            logId: typeof finalPayload.logId === 'string' ? finalPayload.logId : null,
            logPath: typeof finalPayload.logPath === 'string' ? finalPayload.logPath : undefined,
            moves: Array.isArray(finalPayload.moves)
              ? (finalPayload.moves as Array<Record<string, unknown>>)
              : [],
            bounds,
            finderFocused,
            overlayActive,
            wsUrl: this.getWsUrl(),
          });
          return;
        }

        this.broadcast({ event: 'close' });
        resolve({
          ok: false,
          autoArranged: false,
          dryRun,
          cancelled: this.cancelRequested,
          error: stderrBuf.trim() || 'Organizer exited without returning a result.',
          bounds,
          finderFocused,
          overlayActive,
          wsUrl: this.getWsUrl(),
        });
      });
    });
  }

  close() {
    this.cancelActiveRun('shutdown');
    if (this.wss) {
      this.wss.close();
      this.wss = null;
      this.wsReady = false;
    }
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
  }
}
