import dotenv from 'dotenv';
import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { WebSocketServer, WebSocket } from 'ws';
import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import {
  DEFAULT_CONVERSATION_MODE,
  DEFAULT_VOICE_ID,
  isValidConversationMode,
  isValidVoiceId,
  MYRAA_MODEL,
  MYRAA_SYSTEM_INSTRUCTION,
  MYRAA_TOOL_DEFINITIONS,
  type ConversationMode,
  type SharedToolParameter,
} from './src/shared/myraaConfig.ts';
import { validateOpenRequest } from './src/shared/openValidator.ts';
import {
  chunkTextForNarration,
  pcm16BytesToWavBytes,
} from './src/shared/narrationUtils.ts';
import { DirectArrangeCoordinator } from './server/directArrange.ts';
import {
  classifyActionSafety,
  createGeminiAgentPlanner,
  runBoundedAgentLoop,
  runMacUiScriptJson,
  type AgentResumeState,
  type UiSnapshot,
} from './server/agentLoop.ts';
import { RunTelemetryManager } from './server/runTelemetry.ts';
import { UserProfileStore, type UserProfile } from './server/userProfile.ts';
import {
  WorkflowManager,
  type WorkflowResumeState,
  type WorkflowStep,
  type WorkflowStepTool,
} from './server/workflows.ts';
import { MemoryBridge } from './server/memory.ts';
import { ScreenShareManager } from './server/screenShare.ts';
import { ShopperManager } from './server/shopper.ts';
import { ImageGenManager } from './server/imageGen.ts';
import { CodeEditorBridge } from './server/codeEditor.ts';
import { FocusGuardManager } from './server/focusGuard.ts';
import {
  PersonaStore,
  MODE_SPECS,
  resolveModeAlias,
} from './server/personaStore.ts';
import {
  clearLocalApiKey,
  clearLocalGroqKey,
  collectSystemStats,
  getApiKeyStatus,
  getGroqKeyStatus,
  normalizeApiKey,
  normalizeGroqKey,
  readLocalSecrets,
  setMacSystemVolume,
  writeLocalApiKey,
  writeLocalGroqConfig,
} from './server/systemStats.ts';
import { DEFAULT_GROQ_MODEL, DEFAULT_GROQ_VISION_MODEL, groqChat } from './server/groqClient.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const SCRIPTS_DIR = process.env.MYRAA_SCRIPTS_DIR
  ? path.resolve(process.env.MYRAA_SCRIPTS_DIR)
  : path.resolve(__dirname, 'scripts');
const MACOS_LAUNCHER_SCRIPT = path.resolve(SCRIPTS_DIR, 'macos_launcher.py');
const MACOS_BACKEND_SCRIPT = path.resolve(SCRIPTS_DIR, 'macos_backend.py');
const MACOS_UI_AGENT_SCRIPT = path.resolve(SCRIPTS_DIR, 'macos_ui_agent.py');
const MACOS_MEDIA_SCRIPT = path.resolve(SCRIPTS_DIR, 'macos_media.py');
const MACOS_MEMORY_SCRIPT = path.resolve(SCRIPTS_DIR, 'macos_memory.py');
const SCREEN_STREAM_SCRIPT = path.resolve(SCRIPTS_DIR, 'screen_stream.py');
const MACOS_SHOPPER_SCRIPT = path.resolve(SCRIPTS_DIR, 'macos_shopper.py');
const IMAGE_GEN_SCRIPT = path.resolve(SCRIPTS_DIR, 'image_gen.py');
const CODE_EDITOR_SCRIPT = path.resolve(SCRIPTS_DIR, 'code_editor.py');
const FOCUS_GUARD_SCRIPT = path.resolve(SCRIPTS_DIR, 'focus_guard.py');
const TTS_PROFILES_SCRIPT = path.resolve(SCRIPTS_DIR, 'tts_profiles.py');
const MAYRA_CONFIG_PATH = path.join(os.homedir(), '.mayra', 'config.json');

interface TtsProfilePreset {
  name: 'calibration' | 'normal';
  rate: number;
  wpm: number;
  pitch: number;
  pulse: 'gentle' | 'active';
  styleHint: string;
}

const TTS_PROFILE_PRESETS: Record<'calibration' | 'normal', TtsProfilePreset> = {
  calibration: {
    name: 'calibration',
    rate: 0.82,
    wpm: 144,
    pitch: -0.12,
    pulse: 'gentle',
    styleHint:
      'Speak calmly, slowly (around 0.82x pace), with a slightly lower warm pitch and gentle pauses.',
  },
  normal: {
    name: 'normal',
    rate: 1.0,
    wpm: 175,
    pitch: 0.0,
    pulse: 'active',
    styleHint: '',
  },
};

function readMayraConfig(): Record<string, unknown> {
  try {
    if (!fs.existsSync(MAYRA_CONFIG_PATH)) return { calibrated: false };
    const parsed = JSON.parse(fs.readFileSync(MAYRA_CONFIG_PATH, 'utf-8')) as Record<string, unknown>;
    return { calibrated: false, ...parsed };
  } catch {
    return { calibrated: false };
  }
}

function writeMayraConfig(patch: Record<string, unknown>): Record<string, unknown> {
  const merged = {
    ...readMayraConfig(),
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(MAYRA_CONFIG_PATH), { recursive: true });
  const tmp = `${MAYRA_CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf-8');
  fs.renameSync(tmp, MAYRA_CONFIG_PATH);
  return merged;
}
const SCANNER_OVERLAY_BIN = path.resolve(SCRIPTS_DIR, 'bin', 'myraa_scanner_overlay');
const ARRANGE_WS_PORT = Number(process.env.ARRANGE_WS_PORT || 8765);
const ENV_ROOT = process.env.MYRAA_ENV_DIR
  ? path.resolve(process.env.MYRAA_ENV_DIR)
  : __dirname;
const VENV_PYTHON =
  process.platform === 'win32'
    ? path.resolve(ENV_ROOT, '.venv', 'Scripts', 'python.exe')
    : path.resolve(ENV_ROOT, '.venv', 'bin', 'python3');
const ENV_PATHS = [path.resolve(ENV_ROOT, '.env.local'), path.resolve(ENV_ROOT, '.env')];

function resolvePythonBin(): string {
  const override = process.env.MAYRA_PYTHON_BIN?.trim();
  if (override && fs.existsSync(override)) return override;
  if (fs.existsSync(VENV_PYTHON)) return VENV_PYTHON;
  return process.platform === 'win32' ? 'python' : 'python3';
}

// Global single-channel voice/TTS guard so two voices or OS `say` subprocesses never overlap
let narrationCancelEpoch = 0;
let activeUtteranceId: string | null = null;
let activeSayAbort: AbortController | null = null;
const cancelledNarrationIds = new Set<string>();
const activeNarrationControllers = new Map<string, AbortController>();

function markNarrationStopped(narrationId?: string) {
  narrationCancelEpoch += 1;
  // Always abort any active OS `say` subprocess when stopping globally or preempting
  if (!narrationId || narrationId === activeUtteranceId) {
    if (activeSayAbort) {
      activeSayAbort.abort();
      activeSayAbort = null;
    }
    activeUtteranceId = null;
  }
  if (narrationId) {
    cancelledNarrationIds.add(narrationId);
    const ctrl = activeNarrationControllers.get(narrationId);
    if (ctrl) {
      ctrl.abort();
      activeNarrationControllers.delete(narrationId);
    }
  } else {
    for (const [id, ctrl] of activeNarrationControllers.entries()) {
      cancelledNarrationIds.add(id);
      ctrl.abort();
    }
    activeNarrationControllers.clear();
  }
  // Bound set memory
  if (cancelledNarrationIds.size > 200) {
    const first = cancelledNarrationIds.values().next().value;
    if (first) cancelledNarrationIds.delete(first);
  }
}

function isNarrationStopped(epochAtStart: number, narrationId?: string): boolean {
  if (narrationId && cancelledNarrationIds.has(narrationId)) return true;
  if (!narrationId && narrationCancelEpoch !== epochAtStart) return true;
  return false;
}

async function runMacBackendJson<T = Record<string, unknown>>(
  cliArgs: string[],
  timeoutMs = 25000,
  signal?: AbortSignal
): Promise<T> {
  const pythonBin = resolvePythonBin();
  try {
    const { stdout } = await execFileAsync(pythonBin, [MACOS_BACKEND_SCRIPT, ...cliArgs], {
      shell: false,
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      signal,
    });
    return JSON.parse(stdout.trim()) as T;
  } catch (err) {
    if (err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string') {
      const trimmed = err.stdout.trim();
      if (trimmed.startsWith('{')) {
        try {
          return JSON.parse(trimmed) as T;
        } catch {
          // fall through
        }
      }
    }
    throw err;
  }
}

async function synthesizeMacSayFallbackWav(
  text: string,
  signal?: AbortSignal,
  rateWpm?: number
): Promise<Buffer | null> {
  if (process.platform !== 'darwin') return null;
  // Single-channel guarantee: cancel any prior active OS `say` subprocess first
  if (activeSayAbort) {
    activeSayAbort.abort();
    activeSayAbort = null;
  }
  const sayCtrl = new AbortController();
  activeSayAbort = sayCtrl;
  const onParentAbort = () => sayCtrl.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  const tmpId = `myraa_tts_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const aiffPath = path.join(os.tmpdir(), `${tmpId}.aiff`);
  const wavPath = path.join(os.tmpdir(), `${tmpId}.wav`);
  try {
    const sayArgs =
      typeof rateWpm === 'number' && Number.isFinite(rateWpm)
        ? ['-r', String(Math.max(100, Math.min(280, Math.round(rateWpm)))), '-o', aiffPath, text]
        : ['-o', aiffPath, text];
    await execFileAsync('/usr/bin/say', sayArgs, {
      shell: false,
      timeout: 18000,
      signal: sayCtrl.signal,
    });
    await execFileAsync(
      '/usr/bin/afconvert',
      ['-f', 'WAVE', '-d', 'LEI16@24000', '-c', '1', aiffPath, wavPath],
      {
        shell: false,
        timeout: 10000,
        signal: sayCtrl.signal,
      }
    );
    return await fs.promises.readFile(wavPath);
  } catch {
    return null;
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
    if (activeSayAbort === sayCtrl) activeSayAbort = null;
    fs.promises.unlink(aiffPath).catch(() => {});
    fs.promises.unlink(wavPath).catch(() => {});
  }
}

dotenv.config({ path: ENV_PATHS });

function getGeminiApiKey(): string | undefined {
  const savedLocal = normalizeApiKey(readLocalSecrets().geminiApiKey);
  if (savedLocal) return savedLocal;
  const existing = normalizeApiKey(process.env.GEMINI_API_KEY);
  if (existing) return existing;
  dotenv.config({ path: ENV_PATHS, override: true });
  return normalizeApiKey(process.env.GEMINI_API_KEY);
}

function getGroqConfig(): { apiKey: string; model: string; visionModel: string } | null {
  const secrets = readLocalSecrets();
  const savedKey = normalizeGroqKey(secrets.groqApiKey);
  const envKey = normalizeGroqKey(process.env.GROQ_API_KEY);
  const apiKey = savedKey || envKey;
  if (!apiKey) return null;
  const model =
    (secrets.groqModel || process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL).trim() ||
    DEFAULT_GROQ_MODEL;
  const visionModel =
    (secrets.groqVisionModel || process.env.GROQ_VISION_MODEL || DEFAULT_GROQ_VISION_MODEL).trim() ||
    DEFAULT_GROQ_VISION_MODEL;
  return { apiKey, model, visionModel };
}

let cachedAiKey: string | undefined;
let cachedAi: GoogleGenAI | null = null;
let cachedLiveAi: GoogleGenAI | null = null;

function getGeminiClients(apiKey: string): { ai: GoogleGenAI; liveAi: GoogleGenAI } {
  if (cachedAi && cachedLiveAi && cachedAiKey === apiKey) {
    return { ai: cachedAi, liveAi: cachedLiveAi };
  }
  cachedAiKey = apiKey;
  cachedAi = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  cachedLiveAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return { ai: cachedAi, liveAi: cachedLiveAi };
}

function mapParamType(paramType: SharedToolParameter['type']): Type {
  switch (paramType) {
    case 'NUMBER':
      return Type.NUMBER;
    case 'BOOLEAN':
      return Type.BOOLEAN;
    default:
      return Type.STRING;
  }
}

const liveFunctionDeclarations: FunctionDeclaration[] = MYRAA_TOOL_DEFINITIONS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  parameters: {
    type: Type.OBJECT,
    properties: Object.fromEntries(
      Object.entries(tool.parameters.properties).map(([key, spec]) => [
        key,
        {
          type: mapParamType(spec.type),
          description: spec.description,
          ...(spec.enum ? { enum: spec.enum } : {}),
        },
      ])
    ),
    ...(tool.parameters.required ? { required: tool.parameters.required } : {}),
  },
}));

function safeSend(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

interface ClientAudioMessage {
  type: 'audio';
  data: string;
}

interface ClientToolResponseMessage {
  type: 'tool_response';
  functionResponses: Array<{
    id?: string;
    name: string;
    response: Record<string, unknown>;
  }>;
}

interface ClientPresenceCueMessage {
  type: 'presence_cue';
  kind: 'session_started' | 'spontaneous_moment';
  silenceSeconds?: number;
  unansweredCount?: number;
}

interface ClientPingMessage {
  type: 'ping';
}

type ClientMessage =
  | ClientAudioMessage
  | ClientToolResponseMessage
  | ClientPresenceCueMessage
  | ClientPingMessage;

function buildPresencePrompt(msg: ClientPresenceCueMessage, mode: ConversationMode): string {
  if (msg.kind === 'session_started') {
    return '[PRESENCE_CUE] The live voice call just connected with your boyfriend. Pick up in natural spoken Hindi like his real flirty, alluring, moody girlfriend — short, expressive, either sultry & romantic (e.g., "हम्म... हाय बेबी, कब से तुम्हारा ही वेट कर रही थी...") or with cute playful nakhre (e.g., "ओहो, आज बड़ी जल्दी मेरी याद आ गई जनाब को?").';
  }

  const seconds = Math.max(5, Math.round(msg.silenceSeconds ?? 18));
  const count = Math.max(1, Math.round(msg.unansweredCount ?? 1));

  if (count >= 2) {
    return `[PRESENCE_CUE] It has been quiet for about ${seconds} seconds and he hasn't spoken up yet. Use your moody girlfriend judgment: either drop one short flirty tease or cute nakhre line in Hindi (e.g., "हेलो? कॉल लगा के भूल गए क्या मुझे?") or quietly sulk/chill by calling stayQuiet silently with no spoken words.`;
  }

  if (mode === 'autonomous') {
    return `[PRESENCE_CUE] There has been a ${seconds}-second pause in the call. Like a real flirty, moody girlfriend, if you feel like talking, tease him romantically, show a little cute attitude/nakhre about the silence, flirt with him, or ask what he's thinking — naturally in Hindi. If you feel like staying quiet instead, call stayQuiet silently without speaking.`;
  }

  return `[PRESENCE_CUE] There has been a ${seconds}-second lull. Only speak (in natural flirty/affectionate Hindi) if a romantic check-in or playful tease feels right; otherwise call stayQuiet silently and let the moment breathe.`;
}

async function startServer() {
  const app = express();
  // Allow Tauri v2 packaged macOS WKWebView (tauri://localhost) and local dev origins to call API + SSE
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (
      typeof origin === 'string' &&
      /^(tauri:\/\/localhost|https:\/\/tauri\.localhost|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i.test(
        origin
      )
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '18mb' }));
  const directArrange = new DirectArrangeCoordinator(ARRANGE_WS_PORT);
  const profileStore = new UserProfileStore();
  const workflowManager = new WorkflowManager({ profileStore, seedDefaults: true });
  const memory = new MemoryBridge(resolvePythonBin(), MACOS_MEMORY_SCRIPT);
  // Ensure ~/.mayra/user_profile.json & ~/.mayra/memory/ exist on boot
  profileStore.loadProfile();
  void memory.getStatus().catch(() => {});

  app.post('/api/macos/memory/session', async (req, res) => {
    const { userId, accessToken } = (req.body ?? {}) as {
      userId?: unknown;
      accessToken?: unknown;
    };
    try {
      if (typeof userId !== 'string' || !userId.trim() || typeof accessToken !== 'string' || !accessToken.trim()) {
        memory.clearActiveUser();
        res.json({ ok: true, scopedToUser: false, userId: null, pulledFacts: 0 });
        return;
      }
      const result = await memory.setActiveUser({
        userId: userId.trim(),
        accessToken: accessToken.trim(),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Invalid memory session.' });
    }
  });

  app.get('/api/macos/memory/status', async (_req, res) => {
    try {
      res.json(await memory.getStatus());
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Memory status error.' });
    }
  });

  app.post('/api/macos/memory/recall', async (req, res) => {
    const { query, k } = (req.body ?? {}) as { query?: unknown; k?: unknown };
    try {
      const result = await memory.recallMemory(
        typeof query === 'string' ? query : '',
        typeof k === 'number' ? k : 6
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Memory recall error.' });
    }
  });

  app.post('/api/macos/memory/remember', async (req, res) => {
    const { fact, text, key, category, tags } = (req.body ?? {}) as {
      fact?: unknown;
      text?: unknown;
      key?: unknown;
      category?: unknown;
      tags?: unknown;
    };
    const content = typeof fact === 'string' ? fact : typeof text === 'string' ? text : '';
    try {
      const result = await memory.rememberFact(content, {
        key: typeof key === 'string' ? key : undefined,
        category: typeof category === 'string' ? category : 'preference',
        tags: Array.isArray(tags) ? tags.map(String) : undefined,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to save fact.' });
    }
  });

  app.post('/api/macos/memory/forget', async (req, res) => {
    const { topic } = (req.body ?? {}) as { topic?: unknown };
    try {
      const result = await memory.forgetTopic(typeof topic === 'string' ? topic : '');
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to forget topic.' });
    }
  });

  app.post('/api/macos/memory/pause', async (req, res) => {
    const { paused } = (req.body ?? {}) as { paused?: unknown };
    try {
      const result = await memory.setPaused(Boolean(paused));
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to toggle memory pause.' });
    }
  });

  app.post('/api/macos/memory/turn', async (req, res) => {
    const { session_id, role, text, tags } = (req.body ?? {}) as {
      session_id?: unknown;
      role?: unknown;
      text?: unknown;
      tags?: unknown;
    };
    try {
      const result = await memory.appendTurn(
        typeof session_id === 'string' ? session_id : 'api',
        role === 'assistant' ? 'assistant' : 'user',
        typeof text === 'string' ? text : '',
        Array.isArray(tags) ? tags.map(String) : []
      );
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to save turn.' });
    }
  });

  const telemetry = new RunTelemetryManager({
    broadcast: (evt) => directArrange.broadcast(evt as { event: string; [key: string]: unknown }),
  });
  telemetry.registerCancelHook(() => {
    directArrange.cancelActiveRun('telemetry_cancel');
    markNarrationStopped();
  });

  const lastActiveAppPath = path.join(os.homedir(), '.mayra', 'last_active_app.json');
  const recordNonMayraFocus = (activeApp?: unknown, windowTitle?: unknown) => {
    const appName = typeof activeApp === 'string' ? activeApp.trim() : '';
    const title = typeof windowTitle === 'string' ? windowTitle.trim() : '';
    if (!appName) return;
    const combined = `${appName} ${title}`.toLowerCase();
    if (
      combined.includes('myraa') ||
      combined.includes('mayra') ||
      combined.includes('localhost:3001') ||
      combined.includes('127.0.0.1:3001')
    ) {
      return;
    }
    try {
      fs.mkdirSync(path.dirname(lastActiveAppPath), { recursive: true });
      const tmp = `${lastActiveAppPath}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ appName, bundleId: '', windowTitle: title, updatedAt: new Date().toISOString() }),
        'utf-8'
      );
      fs.renameSync(tmp, lastActiveAppPath);
    } catch {
      // ignore non-critical focus persistence race
    }
  };

  const screenShare = new ScreenShareManager({
    pythonBin: resolvePythonBin(),
    scriptPath: SCREEN_STREAM_SCRIPT,
    broadcast: (evt) => {
      if (evt.event === 'frame_update') {
        recordNonMayraFocus(evt.activeApp, evt.windowTitle);
      }
      directArrange.broadcastScreenEvent(evt as { event: string; [key: string]: unknown });
    },
    getWsUrl: () => directArrange.getScreenWsUrl(),
  });

  const shopper = new ShopperManager({
    pythonBin: resolvePythonBin(),
    scriptPath: MACOS_SHOPPER_SCRIPT,
    telemetry,
    broadcast: (evt) =>
      directArrange.broadcast(evt as { event: string; [key: string]: unknown }),
  });

  app.get('/api/macos/shopper/status', (_req, res) => {
    res.json({ ok: true, lastState: shopper.getLastState() });
  });

  app.get('/api/macos/shopper/screenshot/:filename', (req, res) => {
    const buf = shopper.getScreenshotBuffer(String(req.params.filename || ''));
    if (!buf) {
      res.status(404).json({ ok: false, error: 'Screenshot not found.' });
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  });

  app.post('/api/macos/shopper/search', async (req, res) => {
    const { site, query, max_results } = (req.body ?? {}) as {
      site?: unknown;
      query?: unknown;
      max_results?: unknown;
    };
    const result = await shopper.searchAndStageCart({
      site: typeof site === 'string' ? site : 'amazon',
      query: typeof query === 'string' ? query : '',
      maxResults: typeof max_results === 'number' ? max_results : 3,
    });
    res.status(result.ok ? 200 : result.status === 'paused_user_action' ? 409 : 400).json(result);
  });

  app.post('/api/macos/shopper/add', async (req, res) => {
    const { url, confirmed, variant, title, price } = (req.body ?? {}) as {
      url?: unknown;
      confirmed?: unknown;
      variant?: unknown;
      title?: unknown;
      price?: unknown;
    };
    const result = await shopper.confirmAddToCart({
      url: typeof url === 'string' ? url : '',
      confirmed: confirmed === true,
      variant: typeof variant === 'string' ? variant : undefined,
      title: typeof title === 'string' ? title : undefined,
      price: typeof price === 'string' ? price : undefined,
    });
    const code = result.ok
      ? 200
      : result.status === 'awaiting_confirmation' ||
          result.status === 'paused_user_action' ||
          result.status === 'awaiting_variant_selection'
        ? 409
        : 400;
    res.status(code).json(result);
  });

  app.post('/api/macos/shopper/close', (_req, res) => {
    shopper.close();
    res.json({ ok: true, closed: true });
  });

  const imageGen = new ImageGenManager({
    pythonBin: resolvePythonBin(),
    scriptPath: IMAGE_GEN_SCRIPT,
    telemetry,
    broadcast: (evt) =>
      directArrange.broadcast(evt as { event: string; [key: string]: unknown }),
  });

  app.post('/image/generate', async (req, res) => {
    const { prompt, size, model } = (req.body ?? {}) as {
      prompt?: unknown;
      size?: unknown;
      model?: unknown;
    };
    const result = await imageGen.generate({
      prompt: typeof prompt === 'string' ? prompt : '',
      size: typeof size === 'string' ? size : '1024x1024',
      model: typeof model === 'string' ? model : 'auto',
    });
    const code =
      result.status === 'ok'
        ? 200
        : result.error_code === 'INVALID_PROMPT' || result.error_code === 'INVALID_MODEL'
          ? 400
          : result.error_code === 'MODEL_NOT_FOUND'
            ? 404
            : result.error_code === 'RATE_LIMITED'
              ? 429
              : result.error_code === 'SERVICE_UNAVAILABLE'
                ? 503
                : 502;
    res.status(code).json(result);
  });

  app.get('/images/:filename', (req, res) => {
    const file = imageGen.getImageFile(String(req.params.filename || ''));
    if (!file) {
      res.status(404).json({ ok: false, error: 'Image not found.' });
      return;
    }
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.buffer);
  });

  app.get('/image/history', (_req, res) => {
    res.json({
      ok: true,
      outputDir: imageGen.outputDir,
      lastState: imageGen.getLastState(),
      images: imageGen.getHistory(4),
    });
  });

  app.post('/image/open-folder', async (_req, res) => {
    try {
      fs.mkdirSync(imageGen.outputDir, { recursive: true });
      if (process.platform === 'darwin') {
        await execFileAsync('/usr/bin/open', [imageGen.outputDir], { shell: false, timeout: 5000 });
      }
      res.json({ ok: true, path: imageGen.outputDir });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Could not open generated images folder.',
      });
    }
  });

  const codeEditor = new CodeEditorBridge({
    pythonBin: resolvePythonBin(),
    scriptPath: CODE_EDITOR_SCRIPT,
    workspaceDir: process.env.MYRAA_WORKSPACE_DIR || __dirname,
    telemetry,
    broadcast: (evt) =>
      directArrange.broadcast(evt as { event: string; [key: string]: unknown }),
  });

  app.get('/api/macos/editor/status', (_req, res) => {
    res.json({
      ok: true,
      workspaceDir: codeEditor.workspaceDir,
      lastState: codeEditor.getLastState(),
    });
  });

  app.post('/api/macos/editor/write', async (req, res) => {
    const { path: filePath, content, editor, line, open_editor } = (req.body ?? {}) as {
      path?: unknown;
      content?: unknown;
      editor?: unknown;
      line?: unknown;
      open_editor?: unknown;
    };
    const result = await codeEditor.writeCodeFile({
      path: typeof filePath === 'string' ? filePath : '',
      content: typeof content === 'string' ? content : '',
      editor: typeof editor === 'string' ? editor : 'vscode',
      line: typeof line === 'number' ? line : 1,
      open_editor: open_editor !== false,
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/macos/editor/patch', async (req, res) => {
    const { path: filePath, old_snippet, new_snippet, editor, open_editor } = (req.body ?? {}) as {
      path?: unknown;
      old_snippet?: unknown;
      new_snippet?: unknown;
      editor?: unknown;
      open_editor?: unknown;
    };
    const result = await codeEditor.patchCodeFile({
      path: typeof filePath === 'string' ? filePath : '',
      old_snippet: typeof old_snippet === 'string' ? old_snippet : '',
      new_snippet: typeof new_snippet === 'string' ? new_snippet : '',
      editor: typeof editor === 'string' ? editor : 'vscode',
      open_editor: open_editor !== false,
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/macos/editor/undo', async (req, res) => {
    const { path: filePath } = (req.body ?? {}) as { path?: unknown };
    const result = await codeEditor.undoCodeBackup(typeof filePath === 'string' ? filePath : '');
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/macos/editor/open', async (req, res) => {
    const { path: filePath, editor, line } = (req.body ?? {}) as {
      path?: unknown;
      editor?: unknown;
      line?: unknown;
    };
    const result = await codeEditor.openInEditor({
      path: typeof filePath === 'string' ? filePath : '',
      editor: typeof editor === 'string' ? editor : 'vscode',
      line: typeof line === 'number' ? line : 1,
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Study Focus Guard (zero System Events keystrokes)
  const focusGuard = new FocusGuardManager({
    pythonBin: resolvePythonBin(),
    scriptPath: FOCUS_GUARD_SCRIPT,
    telemetry,
    broadcast: (evt) =>
      directArrange.broadcast(evt as { event: string; [key: string]: unknown }),
  });

  // 2-Mode System (Normal / Boss default | GF) persisted in ~/.mayra/persona.json
  const personaStore = new PersonaStore();
  personaStore.getActiveMode();

  app.get('/api/macos/persona', (_req, res) => {
    const locked = focusGuard.getHardLockState().locked;
    res.json({ ok: true, ...personaStore.getStatus(locked) });
  });

  app.post('/api/macos/persona', (req, res) => {
    const { mode, persona, source } = (req.body ?? {}) as {
      mode?: unknown;
      persona?: unknown;
      source?: unknown;
    };
    const raw = typeof mode === 'string' ? mode : typeof persona === 'string' ? persona : undefined;
    const resolved = resolveModeAlias(raw);
    if (!resolved) {
      res.status(400).json({
        ok: false,
        error: 'Unsupported mode. Use "normal" (Normal / Boss) or "gf".',
      });
      return;
    }
    const locked = focusGuard.getHardLockState().locked;
    const saved = personaStore.saveMode(resolved, source === 'voice' ? 'voice' : 'settings');
    const status = personaStore.getStatus(locked);
    const runId = telemetry.createRunId('mode');
    telemetry.runStep(
      runId,
      'done',
      `Mode: ${status.focus_lock_enforced ? 'Normal / Boss (focus_lock)' : saved.spec.label} (${saved.source})`,
      'ok',
      { meta: { active_mode: status.active_mode, focus_lock_enforced: status.focus_lock_enforced } }
    );
    directArrange.broadcast({ event: 'persona_update', ...status });
    res.json({ ok: true, ...status });
  });

  app.get('/api/macos/focus/status', (_req, res) => {
    res.json({ ok: true, ...focusGuard.getStatus() });
  });

  app.post('/api/macos/focus/toggle', (req, res) => {
    const { enabled, source } = (req.body ?? {}) as { enabled?: unknown; source?: unknown };
    const src = source === 'voice' ? 'voice' : 'hud';
    const result = focusGuard.toggle(Boolean(enabled), src);
    res.status(result.errorCode === 'FOCUS_LOCKED' ? 423 : 200).json(result.ok === false ? result : { ok: true, ...result });
  });

  app.post('/api/macos/focus/lock', async (req, res) => {
    const { until, expression, source } = (req.body ?? {}) as {
      until?: unknown;
      expression?: unknown;
      source?: unknown;
    };
    const expr = typeof until === 'string' ? until : typeof expression === 'string' ? expression : '';
    const src = source === 'hud' ? 'hud' : 'voice';
    const result = await focusGuard.lockFocus(expr, src);
    if (result.ok) {
      // Auto-switch to Normal / Boss mode during active focus_lock
      personaStore.saveMode('normal', 'focus_lock');
      directArrange.broadcast({ event: 'persona_update', ...personaStore.getStatus(true) });
    }
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/macos/focus/mode', (req, res) => {
    const { enabled, mode, minutes, source } = (req.body ?? {}) as {
      enabled?: unknown;
      mode?: unknown;
      minutes?: unknown;
      source?: unknown;
    };
    const result = focusGuard.setMode({
      enabled: typeof enabled === 'boolean' ? enabled : undefined,
      mode: typeof mode === 'string' ? mode : undefined,
      minutes: typeof minutes === 'number' ? minutes : undefined,
      source: source === 'voice' ? 'voice' : 'hud',
    });
    const code = result.errorCode === 'FOCUS_LOCKED' ? 423 : result.ok === false ? 400 : 200;
    res.status(code).json(result);
  });

  app.post('/api/macos/focus/break', (req, res) => {
    const { minutes, source } = (req.body ?? {}) as { minutes?: unknown; source?: unknown };
    const result = focusGuard.startBreak(
      typeof minutes === 'number' ? minutes : undefined,
      source === 'voice' ? 'voice' : 'hud'
    );
    res.status(result.errorCode === 'FOCUS_LOCKED' ? 423 : 200).json(result);
  });

  app.post('/api/macos/focus/emergency-unlock', (req, res) => {
    const { reason, confirm } = (req.body ?? {}) as { reason?: unknown; confirm?: unknown };
    const result = focusGuard.emergencyUnlock(
      typeof reason === 'string' ? reason : 'urgent work',
      typeof confirm === 'string' ? confirm : ''
    );
    const code =
      result.errorCode === 'FOCUS_LOCKED' ? 423 : result.ok ? 200 : 429;
    res.status(code).json(result);
  });

  app.put('/api/macos/focus/config', (req, res) => {
    const patch = (req.body ?? {}) as Record<string, unknown>;
    res.json({ ok: true, ...focusGuard.saveConfig(patch) });
  });

  app.post('/api/macos/focus/yt-check', async (req, res) => {
    const { url } = (req.body ?? {}) as { url?: unknown };
    if (typeof url !== 'string' || !url.trim()) {
      res.status(400).json({ ok: false, error: 'YouTube url is required.' });
      return;
    }
    const verdict = await focusGuard.checkYouTubeUrl(url.trim());
    res.json(verdict);
  });

  app.post('/api/macos/focus/yt-decision', (req, res) => {
    const { key, decision, browserApp } = (req.body ?? {}) as {
      key?: unknown;
      decision?: unknown;
      browserApp?: unknown;
    };
    const dec = decision === 'allow' ? 'allow' : decision === 'block' ? 'block' : null;
    if (!dec || typeof key !== 'string' || !key.trim()) {
      res.status(400).json({ ok: false, error: 'key and decision ("allow"|"block") are required.' });
      return;
    }
    res.json(focusGuard.sendYtDecision(key.trim(), dec, typeof browserApp === 'string' ? browserApp : ''));
  });

  app.get('/focus/blocked', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(
      '<!doctype html><html><head><meta charset="utf-8"><title>Focus Mode Active</title></head>' +
        '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#070910;color:#f4f6fb;font-family:system-ui,sans-serif">' +
        '<div style="text-align:center;max-width:460px;padding:32px;border:1px solid rgba(255,255,255,0.12);border-radius:20px;background:rgba(255,255,255,0.04)">' +
        '<h1 style="margin:0 0 12px;font-size:24px">Study Focus Guard</h1>' +
        '<p style="margin:0;color:rgba(255,255,255,0.7);line-height:1.5">This distraction site is blocked during your active study block. Back to IIT Madras, DSA, or docs — or use Break / Emergency Unlock in Myraa.</p>' +
        '</div></body></html>'
    );
  });

  app.get('/api/macos/screen/status', (_req, res) => {
    res.json({ ok: true, ...screenShare.getStatus() });
  });

  app.post('/api/macos/screen/open-settings', (_req, res) => {
    if (process.platform !== 'darwin') {
      res.status(400).json({ ok: false, error: 'Screen Recording settings are macOS-only.' });
      return;
    }
    execFile(
      '/usr/bin/open',
      ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'],
      { timeout: 5000 },
      (err) => {
        if (err) {
          res.status(500).json({ ok: false, error: err.message });
          return;
        }
        res.json({ ok: true });
      }
    );
  });

  app.get('/api/macos/screen/latest_frame.jpg', (_req, res) => {
    const buf = screenShare.getLatestFrameBuffer();
    if (!buf) {
      res.status(404).json({ ok: false, error: 'No active screen frame available.' });
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  });

  app.post('/api/macos/screen/start', (req, res) => {
    const { max_width, fps, pause_on_sensitive_app } = (req.body ?? {}) as {
      max_width?: unknown;
      fps?: unknown;
      pause_on_sensitive_app?: unknown;
    };
    const runId = telemetry.createRunId('screen_share');
    const status = screenShare.startShare({
      maxWidth: typeof max_width === 'number' ? max_width : undefined,
      fps: typeof fps === 'number' ? fps : undefined,
      pauseOnSensitiveApp:
        typeof pause_on_sensitive_app === 'boolean' ? pause_on_sensitive_app : undefined,
    });
    telemetry.runStep(runId, 'intent', 'Start live screen sharing', 'ok');
    telemetry.runStep(
      runId,
      'done',
      `Screen sharing ON (${status.maxWidth}px @ ${status.fps}fps)`,
      'ok'
    );
    res.json({ ok: true, run_id: runId, ...status });
  });

  app.post('/api/macos/screen/stop', (_req, res) => {
    const runId = telemetry.createRunId('screen_share');
    const status = screenShare.stopShare();
    telemetry.runStep(runId, 'done', 'Screen sharing OFF', 'ok');
    res.json({ ok: true, run_id: runId, ...status });
  });

  app.post('/api/macos/screen/pause', (req, res) => {
    const { paused } = (req.body ?? {}) as { paused?: unknown };
    const status = screenShare.setManualPaused(Boolean(paused));
    res.json({ ok: true, ...status });
  });

  app.post('/api/macos/screen/privacy', (req, res) => {
    const { pause_on_sensitive_app } = (req.body ?? {}) as { pause_on_sensitive_app?: unknown };
    const status = screenShare.setPrivacyPause(Boolean(pause_on_sensitive_app));
    res.json({ ok: true, ...status });
  });

  app.post('/api/macos/screen/ask', async (req, res) => {
    const { question } = (req.body ?? {}) as { question?: unknown };
    const groqCfg = getGroqConfig();
    const apiKey = getGeminiApiKey();
    if (!groqCfg && !apiKey) {
      res.status(503).json({
        ok: false,
        error: 'Configure a Groq API key (Settings → Keys) or Gemini API key to inspect your screen.',
      });
      return;
    }
    const runId = telemetry.createRunId('inspect_screen');
    const q = typeof question === 'string' && question.trim()
      ? question.trim()
      : 'Explain what is currently on my screen.';
    telemetry.runStep(runId, 'intent', `Inspect screen: "${q}"`, 'ok');
    telemetry.runStep(
      runId,
      'act',
      `Analyzing latest safe frame (${groqCfg ? `Groq ${groqCfg.visionModel}` : 'Gemini Vision'})`,
      'running'
    );
    const ai = apiKey ? getGeminiClients(apiKey).ai : null;
    const result = await screenShare.askAboutLatestFrame(ai, q, groqCfg);
    if (result.ok) {
      telemetry.runStep(runId, 'done', result.answer || 'Screen inspected', 'ok');
    } else {
      telemetry.runStep(runId, 'error', result.error || 'Vision inspection failed', 'error');
    }
    res.status(result.ok ? 200 : 400).json({ ...result, run_id: runId });
  });

  app.get('/api/macos/profile', (_req, res) => {
    res.json({
      ok: true,
      profilePath: profileStore.profilePath,
      profile: profileStore.loadProfile(),
    });
  });

  app.get('/api/config/api-key', (_req, res) => {
    const envKey = normalizeApiKey(process.env.GEMINI_API_KEY);
    res.json({ ok: true, ...getApiKeyStatus(envKey) });
  });

  app.post('/api/config/api-key', (req, res) => {
    const { apiKey } = (req.body ?? {}) as { apiKey?: unknown };
    if (typeof apiKey !== 'string') {
      res.status(400).json({ ok: false, error: 'apiKey string is required.' });
      return;
    }
    try {
      const status = writeLocalApiKey(apiKey);
      cachedAiKey = undefined;
      cachedAi = null;
      cachedLiveAi = null;
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid API key.',
      });
    }
  });

  app.delete('/api/config/api-key', (_req, res) => {
    clearLocalApiKey();
    cachedAiKey = undefined;
    cachedAi = null;
    cachedLiveAi = null;
    const envKey = normalizeApiKey(process.env.GEMINI_API_KEY);
    res.json({ ok: true, ...getApiKeyStatus(envKey) });
  });

  app.get('/api/config/groq', (_req, res) => {
    const envKey = normalizeGroqKey(process.env.GROQ_API_KEY);
    const envModel = process.env.GROQ_MODEL;
    const envVisionModel = process.env.GROQ_VISION_MODEL;
    res.json({ ok: true, ...getGroqKeyStatus(envKey, envModel, undefined, envVisionModel) });
  });

  app.post('/api/config/groq', (req, res) => {
    const { apiKey, model, visionModel } = (req.body ?? {}) as {
      apiKey?: unknown;
      model?: unknown;
      visionModel?: unknown;
    };
    const payload: { apiKey?: string; model?: string; visionModel?: string } = {};
    if (typeof apiKey === 'string' && apiKey.trim()) payload.apiKey = apiKey;
    if (typeof model === 'string' && model.trim()) payload.model = model.trim();
    if (typeof visionModel === 'string' && visionModel.trim()) payload.visionModel = visionModel.trim();
    if (!payload.apiKey && !payload.model && !payload.visionModel) {
      res.status(400).json({ ok: false, error: 'Provide apiKey, model, and/or visionModel.' });
      return;
    }
    try {
      const status = writeLocalGroqConfig(payload);
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid Groq config.',
      });
    }
  });

  app.delete('/api/config/groq', (_req, res) => {
    clearLocalGroqKey();
    const envKey = normalizeGroqKey(process.env.GROQ_API_KEY);
    const envModel = process.env.GROQ_MODEL;
    const envVisionModel = process.env.GROQ_VISION_MODEL;
    res.json({ ok: true, ...getGroqKeyStatus(envKey, envModel, undefined, envVisionModel) });
  });

  app.post('/api/groq/chat', async (req, res) => {
    const cfg = getGroqConfig();
    if (!cfg) {
      res.status(503).json({
        ok: false,
        errorCode: 'GROQ_KEY_MISSING',
        error: 'Groq API key is not configured. Add it in Settings → Keys → Groq API.',
      });
      return;
    }
    const { prompt, systemPrompt, model, imageBase64, imageMimeType, jsonMode, temperature, maxTokens } = (
      req.body ?? {}
    ) as {
      prompt?: unknown;
      systemPrompt?: unknown;
      model?: unknown;
      imageBase64?: unknown;
      imageMimeType?: unknown;
      jsonMode?: unknown;
      temperature?: unknown;
      maxTokens?: unknown;
    };
    if (typeof prompt !== 'string' || !prompt.trim()) {
      res.status(400).json({ ok: false, error: 'prompt string is required.' });
      return;
    }
    const img = typeof imageBase64 === 'string' && imageBase64.trim() ? imageBase64.trim() : undefined;
    const result = await groqChat({
      apiKey: cfg.apiKey,
      model:
        typeof model === 'string' && model.trim()
          ? model.trim()
          : img
            ? cfg.visionModel
            : cfg.model,
      systemPrompt: typeof systemPrompt === 'string' ? systemPrompt : undefined,
      prompt: prompt.trim(),
      imageBase64: img,
      imageMimeType: typeof imageMimeType === 'string' ? imageMimeType : undefined,
      jsonMode: jsonMode === true,
      temperature: typeof temperature === 'number' ? temperature : undefined,
      maxTokens: typeof maxTokens === 'number' ? maxTokens : undefined,
    });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.get('/api/system/stats', async (_req, res) => {
    const stats = await collectSystemStats();
    res.json({ ok: true, ...stats });
  });

  app.post('/api/system/volume', async (req, res) => {
    const { level, muted } = (req.body ?? {}) as { level?: unknown; muted?: unknown };
    const result = await setMacSystemVolume({
      level: typeof level === 'number' ? level : undefined,
      muted: typeof muted === 'boolean' ? muted : undefined,
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.get('/api/macos/config', (_req, res) => {
    const config = readMayraConfig();
    res.json({
      ok: true,
      configPath: MAYRA_CONFIG_PATH,
      calibrated: Boolean(config.calibrated),
      config,
      profiles: TTS_PROFILE_PRESETS,
      pythonProfilesScript: TTS_PROFILES_SCRIPT,
    });
  });

  app.post('/api/macos/config/calibration', (req, res) => {
    const { calibrated } = (req.body ?? {}) as { calibrated?: unknown };
    const nextVal = calibrated !== false;
    const config = writeMayraConfig({ calibrated: nextVal });
    res.json({
      ok: true,
      calibrated: Boolean(config.calibrated),
      config,
    });
  });

  app.put('/api/macos/profile', (req, res) => {
    const patch = (req.body ?? {}) as Partial<UserProfile>;
    const updated = profileStore.saveProfile(patch);
    res.json({
      ok: true,
      profilePath: profileStore.profilePath,
      profile: updated,
    });
  });

  app.get('/api/macos/workflows', (_req, res) => {
    res.json({
      ok: true,
      workflowsDir: workflowManager.workflowsDir,
      workflows: workflowManager.listWorkflows(),
    });
  });

  app.post('/api/macos/workflows/save', (req, res) => {
    const { name, steps, description } = (req.body ?? {}) as {
      name?: unknown;
      steps?: unknown;
      description?: unknown;
    };
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ ok: false, error: 'Workflow name is required.' });
      return;
    }
    const saved = workflowManager.saveWorkflow(
      name.trim(),
      Array.isArray(steps) ? (steps as WorkflowStep[]) : [],
      typeof description === 'string' ? description : ''
    );
    res.status(saved.ok ? 200 : 400).json(saved);
  });

  app.post('/api/macos/workflows/run', async (req, res) => {
    const { name, resume_state, confirmed } = (req.body ?? {}) as {
      name?: unknown;
      resume_state?: unknown;
      confirmed?: unknown;
    };
    const workflowName = typeof name === 'string' ? name.trim() : '';
    const resumeState =
      resume_state && typeof resume_state === 'object'
        ? (resume_state as WorkflowResumeState)
        : undefined;

    if (!workflowName && !resumeState) {
      res.status(400).json({ ok: false, error: 'Workflow name or resume_state is required.' });
      return;
    }

    const pythonBin = resolvePythonBin();
    const result = await workflowManager.runWorkflow(workflowName || resumeState?.workflowSlug || '', {
      telemetry,
      resumeState,
      confirmed: confirmed === true,
      executeStep: async (tool: WorkflowStepTool, params: Record<string, unknown>) => {
        try {
          if (tool === 'open_app' || tool === 'open_url' || tool === 'open_file') {
            const kind = tool === 'open_app' ? 'app' : tool === 'open_url' ? 'url' : 'file';
            const rawTarget = String(params.target ?? params.app ?? params.url ?? params.path ?? '');
            const validated = validateOpenRequest(kind, rawTarget, undefined);
            if (!validated.ok) return { ok: false, error: validated.reason };
            const { stdout } = await execFileAsync(
              'python3',
              [MACOS_LAUNCHER_SCRIPT, '--kind', validated.kind, '--target', validated.target, '--title', validated.displayName],
              { shell: false, timeout: 8000 }
            );
            return JSON.parse(stdout.trim()) as Record<string, unknown>;
          }
          if (tool === 'web_search') {
            const q = String(params.query ?? '');
            const eng = String(params.engine ?? 'google');
            const { stdout } = await execFileAsync(
              pythonBin,
              [MACOS_MEDIA_SCRIPT, 'search', '--query', q, '--engine', eng],
              { shell: false, timeout: 10000 }
            );
            return JSON.parse(stdout.trim()) as Record<string, unknown>;
          }
          if (tool === 'play_song') {
            const profile = profileStore.loadProfile();
            const q = String(params.query ?? '');
            const plat = String(params.platform ?? profile.default_music_app ?? 'youtube');
            const act = String(params.action ?? 'play');
            const { stdout } = await execFileAsync(
              pythonBin,
              [MACOS_MEDIA_SCRIPT, 'play', '--query', q, '--platform', plat, '--action', act],
              { shell: false, timeout: 18000 }
            );
            return JSON.parse(stdout.trim()) as Record<string, unknown>;
          }
          if (tool === 'organize_folder') {
            const resOrg = await directArrange.run({
              rootDir: String(params.root_dir ?? profileStore.loadProfile().key_folders.downloads ?? '~/Downloads'),
              rules: (params.rules as string | Record<string, unknown>) || 'by_type',
              autoArrange: params.auto_arrange !== false,
              showOverlay: params.show_overlay !== false,
              pythonBin,
              backendScript: MACOS_BACKEND_SCRIPT,
              overlayBinary: SCANNER_OVERLAY_BIN,
              wsPort: ARRANGE_WS_PORT,
            });
            return resOrg as unknown as Record<string, unknown>;
          }
          const uiMap: Record<string, string> = {
            focus_app: 'focus-app',
            hotkey: 'hotkey',
            type_text: 'type-text',
            click_element: 'click-element',
            menu_action: 'menu-action',
          };
          const cli = uiMap[tool];
          if (cli) {
            return await runMacUiScriptJson<Record<string, unknown>>(
              pythonBin,
              MACOS_UI_AGENT_SCRIPT,
              cli,
              params,
              15000
            );
          }
          return { ok: false, error: `Unsupported workflow tool: ${tool}` };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
    });

    res.status(result.ok ? 200 : result.status === 'cancelled' ? 499 : 422).json(result);
  });

  app.get('/api/macos/telemetry/stream', (_req, res) => {
    directArrange.attachSseClient(res);
  });

  app.get('/api/macos/runs', (req, res) => {
    const limit = Number(req.query.limit ?? 20);
    res.json({
      ok: true,
      runsDir: telemetry.runsDir,
      runs: telemetry.listRuns(Number.isFinite(limit) ? limit : 20),
    });
  });

  app.get('/api/macos/runs/:runId', (req, res) => {
    const trace = telemetry.readRunTrace(req.params.runId);
    res.status(trace.ok ? 200 : 404).json(trace);
  });

  app.post('/api/macos/runs/cancel', (req, res) => {
    const { run_id, source } = (req.body ?? {}) as { run_id?: unknown; source?: unknown };
    const result = telemetry.cancelRun(
      typeof run_id === 'string' && run_id.trim() ? run_id.trim() : undefined,
      typeof source === 'string' && source.trim() ? source.trim() : 'esc_key'
    );
    res.json(result);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      assistant: 'Myraa',
      model: MYRAA_MODEL,
      platform: process.platform,
      nativeMacOpenAvailable: process.platform === 'darwin',
      configured: Boolean(getGeminiApiKey()),
    });
  });

  app.get('/api/system/mac-bridge', (_req, res) => {
    if (!fs.existsSync(MACOS_LAUNCHER_SCRIPT)) {
      res.status(404).json({ error: 'MacBook launcher script is unavailable.' });
      return;
    }
    res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="myraa_mac_bridge.py"');
    res.sendFile(MACOS_LAUNCHER_SCRIPT);
  });

  app.post('/api/system/close', async (req, res) => {
    const { appName, app: appField, target } = (req.body ?? {}) as {
      appName?: unknown;
      app?: unknown;
      target?: unknown;
    };
    const rawTarget =
      typeof appName === 'string'
        ? appName
        : typeof appField === 'string'
          ? appField
          : typeof target === 'string'
            ? target
            : '';

    const runId = telemetry.createRunId('close_app');
    telemetry.runStep(runId, 'intent', `Close app: "${rawTarget}"`, 'ok');

    const validated = validateOpenRequest('app', rawTarget);
    if (!validated.ok) {
      telemetry.runStep(runId, 'error', validated.reason, 'error');
      res.status(400).json({ ok: false, run_id: runId, error: validated.reason });
      return;
    }

    const appToClose = validated.displayName || validated.target;
    const protectedApps = new Set([
      'finder',
      'loginwindow',
      'windowserver',
      'dock',
      'system settings',
      'system preferences',
      'myraa',
      'mayra',
    ]);
    if (protectedApps.has(appToClose.toLowerCase())) {
      const msg = `Refused to quit protected app "${appToClose}".`;
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(403).json({ ok: false, run_id: runId, error: msg });
      return;
    }

    if (process.platform === 'win32') {
      const exeName = appToClose.toLowerCase().endsWith('.exe') ? appToClose : `${appToClose}.exe`;
      telemetry.runStep(runId, 'act', `Closing ${exeName} (Windows taskkill)`, 'running');
      try {
        await execFileAsync('taskkill', ['/IM', exeName], { shell: false, timeout: 4500 });
        telemetry.runStep(runId, 'done', `Closed ${appToClose}`, 'ok');
        res.json({
          ok: true,
          closed: true,
          appName: appToClose,
          method: 'windows_taskkill',
          confirmation: `Closed ${appToClose}`,
          run_id: runId,
        });
      } catch (winErr) {
        const msg = winErr instanceof Error ? winErr.message : `Could not close ${exeName}.`;
        telemetry.runStep(runId, 'error', msg, 'error');
        res.status(200).json({ ok: false, closed: false, appName: appToClose, error: msg, run_id: runId });
      }
      return;
    }

    if (process.platform !== 'darwin') {
      telemetry.runStep(runId, 'error', 'Backend running on unsupported OS host', 'error');
      res.status(200).json({ ok: false, run_id: runId, error: 'Unsupported operating system.' });
      return;
    }

    const escaped = appToClose.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    telemetry.runStep(runId, 'act', `Quitting ${appToClose} gracefully (Apple Event)`, 'running');

    try {
      await execFileAsync('/usr/bin/osascript', ['-e', `tell application "${escaped}" to quit`], {
        shell: false,
        timeout: 4500,
      });
      telemetry.runStep(runId, 'done', `Closed ${appToClose}`, 'ok');
      res.json({
        ok: true,
        closed: true,
        appName: appToClose,
        method: 'apple_event_quit',
        confirmation: `Closed ${appToClose}`,
        run_id: runId,
      });
      return;
    } catch (appleErr) {
      // Controlled SIGTERM fallback (never SIGKILL, zero System Events keystrokes)
      try {
        await execFileAsync('/usr/bin/pkill', ['-TERM', '-x', appToClose], {
          shell: false,
          timeout: 3000,
        });
        telemetry.runStep(runId, 'done', `Closed ${appToClose} (SIGTERM)`, 'ok');
        res.json({
          ok: true,
          closed: true,
          appName: appToClose,
          method: 'sigterm_controlled',
          confirmation: `Closed ${appToClose}`,
          run_id: runId,
        });
        return;
      } catch {
        const msg =
          appleErr instanceof Error
            ? appleErr.message
            : `Could not close ${appToClose} (it may already be closed).`;
        telemetry.runStep(runId, 'error', msg, 'error');
        res.status(200).json({ ok: false, closed: false, appName: appToClose, error: msg, run_id: runId });
      }
    }
  });

  app.post('/api/system/open', async (req, res) => {
    const { kind, target, title } = (req.body ?? {}) as {
      kind?: unknown;
      target?: unknown;
      title?: unknown;
    };

    const runId = telemetry.createRunId('open_target');
    telemetry.runStep(runId, 'intent', `Open ${String(kind || 'target')}: ${String(target || '')}`, 'ok');

    const validated = validateOpenRequest(kind, target, title);
    if (!validated.ok) {
      telemetry.runStep(runId, 'error', validated.reason, 'error');
      res.status(400).json({ ok: false, launched: false, run_id: runId, error: validated.reason });
      return;
    }

    telemetry.runStep(
      runId,
      'resolve',
      `Resolved ${validated.kind} → ${validated.displayName}`,
      'ok'
    );

    // Native Windows launch support (urls, files, and common apps)
    if (process.platform === 'win32') {
      telemetry.runStep(runId, 'launch', `Launching ${validated.displayName} on Windows`, 'running');
      try {
        if (validated.kind === 'file') {
          await execFileAsync('explorer.exe', [validated.target], { shell: false, timeout: 5000 });
        } else {
          await execFileAsync('cmd.exe', ['/c', 'start', '', validated.target], {
            shell: false,
            timeout: 5000,
          });
        }
        telemetry.runStep(runId, 'done', validated.confirmation, 'ok');
        res.json({
          ok: true,
          launched: true,
          kind: validated.kind,
          target: validated.target,
          displayName: validated.displayName,
          confirmation: validated.confirmation,
          launchedVia: 'windows_start',
          run_id: runId,
        });
      } catch (winErr) {
        const msg = winErr instanceof Error ? winErr.message : `Could not open ${validated.displayName}.`;
        telemetry.runStep(runId, 'error', msg, 'error');
        res.status(500).json({ ok: false, launched: false, run_id: runId, error: msg });
      }
      return;
    }

    // Native macOS launch is only executable when this backend runs directly on macOS
    if (process.platform !== 'darwin') {
      telemetry.runStep(runId, 'error', 'Backend running on non-macOS host', 'error');
      res.status(200).json({
        ok: false,
        launched: false,
        run_id: runId,
        remoteHost: true,
        platform: process.platform,
        kind: validated.kind,
        target: validated.target,
        displayName: validated.displayName,
        error: 'Backend is running on a remote cloud host; use MacBook Bridge or browser launch.',
      });
      return;
    }

    telemetry.runStep(runId, 'launch', `Launching ${validated.displayName} via macOS open`, 'running');

    // On macOS, invoke scripts/macos_launcher.py without shell=True (uses subprocess.run(["open", ...]) & webbrowser fallback)
    if (fs.existsSync(MACOS_LAUNCHER_SCRIPT)) {
      try {
        const args = [
          MACOS_LAUNCHER_SCRIPT,
          '--kind',
          validated.kind,
          '--target',
          validated.target,
          '--title',
          validated.displayName,
        ];
        const { stdout } = await execFileAsync('python3', args, {
          shell: false,
          timeout: 8000,
        });
        const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
        if (parsed.ok) {
          telemetry.runStep(runId, 'launch', `Launched ${validated.displayName}`, 'ok');
          if (validated.kind === 'app') {
            telemetry.runStep(runId, 'wait_focus', `Checking frontmost app for ${validated.displayName}`, 'running');
            const winState = await runMacUiScriptJson<UiSnapshot>(
              resolvePythonBin(),
              MACOS_UI_AGENT_SCRIPT,
              'wait-focus',
              { target: validated.displayName, timeout_s: 2.5 },
              4500
            ).catch(() => ({ ok: false, appName: undefined } as UiSnapshot));
            telemetry.runStep(
              runId,
              'wait_focus',
              winState.ok
                ? `Frontmost app confirmed: ${winState.appName || validated.displayName}`
                : `Opened in background (active: ${winState.appName || 'unknown'})`,
              winState.ok ? 'ok' : 'skipped'
            );
          }
          telemetry.runStep(runId, 'verify', `Verified ${validated.displayName} launch`, 'ok');
          telemetry.runStep(runId, 'done', `${validated.confirmation}`, 'ok');
        } else {
          telemetry.runStep(runId, 'error', String(parsed.error || 'Launch failed'), 'error');
        }
        res.status(parsed.ok ? 200 : 404).json({ ...parsed, run_id: runId });
        return;
      } catch (err) {
        const stderrOrStdout =
          err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string'
            ? err.stdout.trim()
            : '';
        if (stderrOrStdout.startsWith('{')) {
          try {
            const parsed = JSON.parse(stderrOrStdout) as Record<string, unknown>;
            telemetry.runStep(runId, 'error', String(parsed.error || 'Launch failed'), 'error');
            res.status(404).json({ ...parsed, run_id: runId });
            return;
          } catch {
            // Fall through to direct /usr/bin/open fallback
          }
        }
      }
    }

    // Direct macOS /usr/bin/open fallback (strictly shell: false)
    try {
      let openArgs: string[];
      if (validated.kind === 'app') {
        openArgs = ['-a', validated.target];
      } else if (validated.kind === 'file') {
        const homeDir = os.homedir();
        const expanded =
          validated.target === '~'
            ? homeDir
            : validated.target.startsWith('~/')
              ? path.join(homeDir, validated.target.slice(2))
              : validated.target.startsWith('/')
                ? validated.target
                : path.join(homeDir, validated.target);
        const resolved = path.resolve(expanded);
        const allowedRoots = [path.resolve(homeDir), path.resolve('/Applications')];
        const insideAllowed = allowedRoots.some(
          (root) => resolved === root || resolved.startsWith(root + path.sep)
        );
        if (!insideAllowed) {
          res.status(400).json({ ok: false, launched: false, error: 'Path is outside allowed user folders.' });
          return;
        }
        if (!fs.existsSync(resolved)) {
          res.status(404).json({
            ok: false,
            launched: false,
            error: `File or folder "${validated.displayName}" was not found on this Mac.`,
          });
          return;
        }
        openArgs = [resolved];
      } else {
        openArgs = [validated.target];
      }

      await execFileAsync('/usr/bin/open', openArgs, { shell: false, timeout: 8000 });
      res.json({
        ok: true,
        launched: true,
        kind: validated.kind,
        target: validated.target,
        displayName: validated.displayName,
        launchedVia: 'macos_open',
        confirmation: validated.confirmation,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? `Could not open ${validated.displayName}: ${err.message}`
          : `${validated.displayName} was not found on this Mac.`;
      res.status(404).json({ ok: false, launched: false, error: msg });
    }
  });

  app.get('/api/macos/setup-check', async (_req, res) => {
    try {
      const setup = await runMacBackendJson<Record<string, unknown>>(['setup-check'], 8000);
      res.json(setup);
    } catch (err) {
      res.status(500).json({
        ok: false,
        platform: process.platform,
        error: err instanceof Error ? err.message : 'Failed to run macOS setup check.',
      });
    }
  });

  app.post('/api/macos/files/search', async (req, res) => {
    const {
      root_dir,
      query,
      extensions,
      full_disk_access_granted,
      explicitly_approved,
      max_results,
    } = (req.body ?? {}) as {
      root_dir?: unknown;
      query?: unknown;
      extensions?: unknown;
      full_disk_access_granted?: unknown;
      explicitly_approved?: unknown;
      max_results?: unknown;
    };

    const args: string[] = ['search'];
    if (typeof root_dir === 'string' && root_dir.trim()) {
      args.push('--root-dir', root_dir.trim());
    }
    if (typeof query === 'string' && query.trim()) {
      args.push('--query', query.trim());
    }
    if (Array.isArray(extensions) && extensions.length > 0) {
      const joined = extensions.map((e) => String(e).trim()).filter(Boolean).join(',');
      if (joined) args.push('--extensions', joined);
    } else if (typeof extensions === 'string' && extensions.trim()) {
      args.push('--extensions', extensions.trim());
    }
    if (full_disk_access_granted === true || process.env.MYRAA_FULL_DISK_ACCESS === 'true') {
      args.push('--fda-granted');
    }
    if (explicitly_approved === true) {
      args.push('--explicitly-approved');
    }
    const maxNum = Number(max_results);
    if (Number.isFinite(maxNum) && maxNum > 0) {
      args.push('--max-results', String(Math.min(200, Math.round(maxNum))));
    }

    try {
      const payload = await runMacBackendJson<Record<string, unknown>>(args, 20000);
      const status = payload.ok
        ? 200
        : payload.errorCode === 'PERMISSION_DENIED'
          ? 403
          : 400;
      res.status(status).json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to search files on macOS.',
      });
    }
  });

  app.post('/api/macos/web-search', async (req, res) => {
    const { query, engine } = (req.body ?? {}) as {
      query?: unknown;
      engine?: unknown;
    };
    const runId = telemetry.createRunId('web_search');
    if (typeof query !== 'string' || !query.trim()) {
      telemetry.runStep(runId, 'error', 'Missing search query', 'error');
      res.status(400).json({ ok: false, run_id: runId, error: 'Search query string is required.' });
      return;
    }
    const targetEngine = typeof engine === 'string' && engine.trim() ? engine.trim() : 'google';
    telemetry.runStep(runId, 'intent', `Search ${targetEngine}: "${query.trim()}"`, 'ok');
    telemetry.runStep(runId, 'resolve', `Encoding query URL for ${targetEngine}`, 'running');
    try {
      const { stdout } = await execFileAsync(
        resolvePythonBin(),
        [MACOS_MEDIA_SCRIPT, 'search', '--query', query.trim(), '--engine', targetEngine],
        { shell: false, timeout: 10000 }
      );
      const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
      if (parsed.ok) {
        telemetry.runStep(runId, 'resolve', `Built search URL (${String(parsed.engine)})`, 'ok');
        telemetry.runStep(runId, 'launch', `Opened via ${String(parsed.launchedVia || 'open')}`, 'ok');
        telemetry.runStep(runId, 'verify', 'Browser handoff confirmed', 'ok');
        telemetry.runStep(runId, 'done', String(parsed.confirmation || 'Search launched'), 'ok');
      } else {
        telemetry.runStep(runId, 'error', String(parsed.error || 'Search failed'), 'error');
      }
      res.status(parsed.ok ? 200 : 400).json({ ...parsed, run_id: runId });
    } catch (err) {
      const out =
        err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string'
          ? err.stdout.trim()
          : '';
      if (out.startsWith('{')) {
        try {
          const parsedErr = JSON.parse(out) as Record<string, unknown>;
          telemetry.runStep(runId, 'error', String(parsedErr.error || 'Search failed'), 'error');
          res.status(400).json({ ...parsedErr, run_id: runId });
          return;
        } catch {
          // fall through
        }
      }
      const msg = err instanceof Error ? err.message : 'Web search failed.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({ ok: false, run_id: runId, error: msg });
    }
  });

  app.post('/api/macos/play-song', async (req, res) => {
    const { query, platform, action, autoplay } = (req.body ?? {}) as {
      query?: unknown;
      platform?: unknown;
      action?: unknown;
      autoplay?: unknown;
    };
    const songQuery = typeof query === 'string' ? query.trim() : '';
    const activeProfile = profileStore.loadProfile();
    const targetPlatform =
      typeof platform === 'string' && platform.trim()
        ? platform.trim()
        : activeProfile.default_music_app || 'youtube';
    const targetAction = typeof action === 'string' && action.trim() ? action.trim() : 'play';

    const runId = telemetry.createRunId('play_song');
    telemetry.runStep(
      runId,
      'intent',
      songQuery ? `Play "${songQuery}" on ${targetPlatform}` : `${targetPlatform}: ${targetAction}`,
      'ok'
    );
    telemetry.runStep(
      runId,
      'resolve',
      targetPlatform === 'youtube'
        ? `Resolving top result via yt-dlp ytsearch1 for "${songQuery}"`
        : `Resolving direct track/control on ${targetPlatform}`,
      'running'
    );

    const args = [
      MACOS_MEDIA_SCRIPT,
      'play',
      '--query',
      songQuery,
      '--platform',
      targetPlatform,
      '--action',
      targetAction,
    ];
    if (autoplay === false) {
      args.push('--no-autoplay');
    }

    try {
      const { stdout } = await execFileAsync(resolvePythonBin(), args, {
        shell: false,
        timeout: 18000,
      });
      const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
      if (Array.isArray(parsed.logs) && parsed.logs.length > 0) {
        console.log('[play_song]', parsed.logs.join(' | '));
      }
      if (parsed.ok) {
        telemetry.runStep(
          runId,
          'resolve',
          String(parsed.resolver || parsed.platform) +
            (parsed.videoId ? ` → ${String(parsed.videoId)}` : parsed.uri ? ` → ${String(parsed.uri)}` : ''),
          'ok'
        );
        telemetry.runStep(
          runId,
          'launch',
          `Launching target via ${String(parsed.launchedVia || 'open')}`,
          'ok'
        );
        telemetry.runStep(
          runId,
          'wait_focus',
          `Checking frontmost app (${String(parsed.platform || targetPlatform)})`,
          'ok'
        );
        telemetry.runStep(
          runId,
          'act',
          parsed.fallbackFrom
            ? `Fallback playback triggered on ${String(parsed.platform)}`
            : `Playback action "${String(parsed.action || targetAction)}" dispatched`,
          'ok'
        );
        telemetry.runStep(
          runId,
          'verify',
          parsed.autoplayBlocked
            ? String(parsed.autoplayReason || 'Autoplay blocked by browser')
            : parsed.playerState
              ? `Confirmed player state: ${String(parsed.playerState)}`
              : 'Playback launch verified',
          parsed.autoplayBlocked ? 'skipped' : 'ok'
        );
        telemetry.runStep(
          runId,
          'done',
          String(parsed.confirmation || 'Playback started'),
          'ok',
          { meta: { logs: parsed.logs, directUrl: parsed.directUrl, autoplayBlocked: parsed.autoplayBlocked } }
        );
      } else {
        telemetry.runStep(runId, 'error', String(parsed.error || 'Playback failed'), 'error', {
          meta: { logs: parsed.logs },
        });
      }
      res.status(parsed.ok ? 200 : 400).json({ ...parsed, run_id: runId });
    } catch (err) {
      const out =
        err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string'
          ? err.stdout.trim()
          : '';
      if (out.startsWith('{')) {
        try {
          const parsedErr = JSON.parse(out) as Record<string, unknown>;
          telemetry.runStep(runId, 'error', String(parsedErr.error || 'Playback failed'), 'error');
          res.status(400).json({ ...parsedErr, run_id: runId });
          return;
        } catch {
          // fall through
        }
      }
      const msg = err instanceof Error ? err.message : 'Music playback failed.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({ ok: false, run_id: runId, error: msg });
    }
  });

  app.post('/api/macos/agent/type-anywhere', async (req, res) => {
    const { text, method, press_enter, target_app, confirmed, intent_hint } = (req.body ?? {}) as {
      text?: unknown;
      method?: unknown;
      press_enter?: unknown;
      target_app?: unknown;
      confirmed?: unknown;
      intent_hint?: unknown;
    };

    const runId = telemetry.createRunId('type_text_anywhere');
    const cleanText = typeof text === 'string' ? text : '';
    if (!cleanText) {
      telemetry.runStep(runId, 'error', 'Missing text to type', 'error');
      res.status(400).json({ ok: false, run_id: runId, error: 'text is required.' });
      return;
    }
    const chosenMethod = method === 'keystroke' ? 'keystroke' : 'clipboard_paste';
    telemetry.runStep(runId, 'intent', `Type ${cleanText.length} chars (${chosenMethod})`, 'ok');

    if (telemetry.isCancelled(runId)) {
      res.status(499).json({ ok: false, status: 'cancelled', run_id: runId });
      return;
    }

    telemetry.runStep(runId, 'wait_focus', 'Checking frontmost app before typing', 'running');
    try {
      const payload = await runMacUiScriptJson<Record<string, unknown>>(
        resolvePythonBin(),
        MACOS_UI_AGENT_SCRIPT,
        'type-anywhere',
        {
          text: cleanText,
          method: chosenMethod,
          press_enter: press_enter === true,
          target_app: typeof target_app === 'string' ? target_app : undefined,
          confirmed: confirmed === true,
          intent_hint: typeof intent_hint === 'string' ? intent_hint : '',
        },
        12000
      );

      if (payload.status === 'awaiting_confirmation') {
        telemetry.runStep(runId, 'wait_focus', String(payload.reason || 'Confirmation required'), 'skipped');
        res.status(409).json({
          ...payload,
          run_id: runId,
          pendingAction: {
            tool: 'type_text_anywhere',
            params: {
              text: cleanText,
              method: chosenMethod,
              press_enter: press_enter === true,
              target_app,
              intent_hint,
            },
            category: payload.category || null,
            reason: payload.reason || 'Explicit confirmation required before pressing Enter.',
          },
        });
        return;
      }

      if (payload.ok && payload.status === 'copied_manual_paste') {
        telemetry.runStep(
          runId,
          'wait_focus',
          payload.focusRestored
            ? `Restored focus to ${String(payload.appName || 'last app')}`
            : `Target app: ${String(payload.appName || 'active')}`,
          'ok'
        );
        telemetry.runStep(runId, 'act', 'Staged text in clipboard via pbcopy', 'ok');
        telemetry.runStep(
          runId,
          'verify',
          'System Events paste blocked (error 1002) — kept text in clipboard',
          'skipped'
        );
        telemetry.runStep(runId, 'done', String(payload.hudMessage || 'Copied — press Cmd+V'), 'ok');
      } else if (payload.ok) {
        telemetry.runStep(
          runId,
          'wait_focus',
          payload.focusRestored
            ? `Restored focus to ${String(payload.appName || 'last app')}`
            : `Frontmost app: ${String(payload.appName || 'active')}`,
          'ok'
        );
        telemetry.runStep(
          runId,
          'act',
          `Entered text via ${String(payload.methodUsed || chosenMethod)}${payload.pressedEnter ? ' + Return' : ''}`,
          'ok'
        );
        telemetry.runStep(
          runId,
          'verify',
          payload.clipboardRestored ? 'Previous clipboard restored' : 'Text entry dispatched',
          'ok'
        );
        telemetry.runStep(runId, 'done', `Typed into ${String(payload.appName || 'active app')}`, 'ok');
      } else {
        telemetry.runStep(
          runId,
          'error',
          String(payload.hudMessage || payload.reason || 'Type failed'),
          'error'
        );
      }
      res.status(payload.ok ? 200 : 400).json({ ...payload, run_id: runId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'type_text_anywhere failed.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({ ok: false, run_id: runId, error: msg });
    }
  });

  app.post('/api/macos/agent/mouse', async (req, res) => {
    const body = (req.body ?? {}) as {
      action?: unknown;
      x?: unknown;
      y?: unknown;
      relative?: unknown;
      anchor?: unknown;
      click?: unknown;
      button?: unknown;
      double_click?: unknown;
      dy?: unknown;
      dx?: unknown;
    };
    const isScroll = body.action === 'scroll';
    const runId = telemetry.createRunId(isScroll ? 'scroll_screen' : 'move_mouse');
    telemetry.runStep(
      runId,
      'intent',
      isScroll ? `Scroll dy=${String(body.dy ?? -300)}` : `Move mouse (${String(body.anchor ?? `${body.x ?? ''},${body.y ?? ''}`)})`,
      'ok'
    );
    try {
      const payload = await runMacUiScriptJson<Record<string, unknown>>(
        resolvePythonBin(),
        MACOS_UI_AGENT_SCRIPT,
        isScroll ? 'scroll-screen' : 'move-mouse',
        isScroll
          ? {
              dy: typeof body.dy === 'number' ? body.dy : Number(body.dy ?? -300),
              dx: typeof body.dx === 'number' ? body.dx : Number(body.dx ?? 0),
            }
          : {
              x: typeof body.x === 'number' ? body.x : body.x !== undefined ? Number(body.x) : null,
              y: typeof body.y === 'number' ? body.y : body.y !== undefined ? Number(body.y) : null,
              relative: body.relative === true,
              anchor: typeof body.anchor === 'string' ? body.anchor : undefined,
              click: body.click === true,
              button: body.button === 'right' ? 'right' : 'left',
              double_click: body.double_click === true,
            },
        8000
      );
      telemetry.runStep(
        runId,
        payload.ok ? 'done' : 'error',
        payload.ok
          ? isScroll
            ? `Scrolled screen`
            : `Cursor at (${String(payload.x)}, ${String(payload.y)})${payload.clicked ? ' + click' : ''}`
          : String(payload.reason || payload.error || 'Mouse action failed'),
        payload.ok ? 'ok' : 'error'
      );
      res.status(payload.ok ? 200 : 400).json({ ...payload, run_id: runId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mouse action failed.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({ ok: false, run_id: runId, error: msg });
    }
  });

  app.post('/api/macos/agent/tab', async (req, res) => {
    const { direction, target_app } = (req.body ?? {}) as {
      direction?: unknown;
      target_app?: unknown;
    };
    const dir = typeof direction === 'string' && direction.trim() ? direction.trim() : 'next';
    const runId = telemetry.createRunId('switch_tab');
    telemetry.runStep(runId, 'intent', `Switch tab: ${dir}`, 'ok');
    try {
      const payload = await runMacUiScriptJson<Record<string, unknown>>(
        resolvePythonBin(),
        MACOS_UI_AGENT_SCRIPT,
        'switch-tab',
        {
          direction: dir,
          target_app: typeof target_app === 'string' ? target_app : undefined,
        },
        9000
      );
      telemetry.runStep(
        runId,
        payload.ok ? 'done' : 'error',
        payload.ok
          ? `Tab ${dir} (${String(payload.shortcut || '')}) in ${String(payload.appName || 'active app')}`
          : String(payload.reason || payload.error || 'Tab switch failed'),
        payload.ok ? 'ok' : 'error'
      );
      res.status(payload.ok ? 200 : 400).json({ ...payload, run_id: runId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tab switch failed.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({ ok: false, run_id: runId, error: msg });
    }
  });

  app.post('/api/macos/agent/search-active', async (req, res) => {
    const { query, target, confirmed } = (req.body ?? {}) as {
      query?: unknown;
      target?: unknown;
      confirmed?: unknown;
    };
    const runId = telemetry.createRunId('search_in_active_app');
    const cleanQuery = typeof query === 'string' ? query.trim() : '';
    if (!cleanQuery) {
      telemetry.runStep(runId, 'error', 'Missing search query', 'error');
      res.status(400).json({ ok: false, run_id: runId, error: 'query is required.' });
      return;
    }

    const searchTarget = typeof target === 'string' && target.trim() ? target.trim() : 'auto';
    telemetry.runStep(runId, 'intent', `Search active app for "${cleanQuery}"`, 'ok');
    telemetry.runStep(runId, 'wait_focus', 'Checking frontmost app', 'running');

    try {
      const payload = await runMacUiScriptJson<Record<string, unknown>>(
        resolvePythonBin(),
        MACOS_UI_AGENT_SCRIPT,
        'search-active',
        {
          query: cleanQuery,
          target: searchTarget,
          confirmed: confirmed === true,
        },
        12000
      );

      if (payload.ok) {
        telemetry.runStep(runId, 'wait_focus', `Frontmost app: ${String(payload.appName || 'active')}`, 'ok');
        telemetry.runStep(
          runId,
          'act',
          `Focused via ${String(payload.shortcut || 'Cmd+F')} and pasted query + Return`,
          'ok'
        );
        telemetry.runStep(runId, 'verify', 'In-app search triggered', 'ok');
        telemetry.runStep(runId, 'done', `Searched "${cleanQuery}" in ${String(payload.appName || 'active app')}`, 'ok');
      } else {
        telemetry.runStep(runId, 'error', String(payload.reason || 'Search failed'), 'error');
      }
      res.status(payload.ok ? 200 : 400).json({ ...payload, run_id: runId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'search_in_active_app failed.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({ ok: false, run_id: runId, error: msg });
    }
  });

  app.get('/api/macos/agent/state', async (_req, res) => {
    try {
      const state = await runMacUiScriptJson<UiSnapshot>(
        resolvePythonBin(),
        MACOS_UI_AGENT_SCRIPT,
        'active-window',
        {},
        5000
      );
      res.status(state.ok ? 200 : 500).json(state);
    } catch (err) {
      res.status(500).json({
        ok: false,
        reason: err instanceof Error ? err.message : 'Could not inspect active macOS window.',
      });
    }
  });

  app.post('/api/macos/agent/action', async (req, res) => {
    const { action, params, confirmed } = (req.body ?? {}) as {
      action?: unknown;
      params?: unknown;
      confirmed?: unknown;
    };

    const actionName = typeof action === 'string' ? action.trim().toLowerCase() : '';
    const actionParams =
      params && typeof params === 'object' && !Array.isArray(params)
        ? (params as Record<string, unknown>)
        : {};

    const cliMap: Record<string, string> = {
      focus_app: 'focus-app',
      wait_for_focus: 'wait-focus',
      hotkey: 'hotkey',
      type_text: 'type-text',
      type_text_anywhere: 'type-anywhere',
      search_in_active_app: 'search-active',
      click_element: 'click-element',
      menu_action: 'menu-action',
      inspect_ui: 'inspect-ui',
    };
    const cliAction = cliMap[actionName];
    if (!cliAction) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_ACTION',
        reason: `Unsupported agent action "${actionName}".`,
      });
      return;
    }

    const safety = classifyActionSafety(actionName, actionParams);
    if (safety.tier === 'confirm' && confirmed !== true) {
      res.status(409).json({
        ok: false,
        status: 'awaiting_confirmation',
        errorCode: 'CONFIRMATION_REQUIRED',
        category: safety.category,
        reason: safety.reason,
        pendingAction: { tool: actionName, params: actionParams, category: safety.category, reason: safety.reason },
      });
      return;
    }

    try {
      const payload = await runMacUiScriptJson<Record<string, unknown>>(
        resolvePythonBin(),
        MACOS_UI_AGENT_SCRIPT,
        cliAction,
        actionParams,
        15000
      );
      res.status(payload.ok ? 200 : 400).json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        errorCode: 'ACTION_FAILED',
        reason: err instanceof Error ? err.message : 'macOS UI action failed.',
      });
    }
  });

  app.post('/api/macos/agent/run', async (req, res) => {
    const {
      goal,
      initial_target,
      initial_kind,
      max_steps,
      include_screenshot,
      resume_state,
      confirmed,
    } = (req.body ?? {}) as {
      goal?: unknown;
      initial_target?: unknown;
      initial_kind?: unknown;
      max_steps?: unknown;
      include_screenshot?: unknown;
      resume_state?: unknown;
      confirmed?: unknown;
    };

    const goalStr = typeof goal === 'string' ? goal.trim() : '';
    const resumeState =
      resume_state && typeof resume_state === 'object'
        ? (resume_state as AgentResumeState)
        : undefined;

    if (!goalStr && !resumeState) {
      res.status(400).json({ ok: false, error: 'goal or resume_state is required.' });
      return;
    }

    const apiKey = getGeminiApiKey();
    const groqCfg = getGroqConfig();
    if (!apiKey && !groqCfg) {
      res.status(503).json({
        ok: false,
        errorCode: 'API_KEY_MISSING',
        reason: 'Neither Groq nor Gemini API key is configured. Add one in Settings → Keys.',
      });
      return;
    }

    const ai = apiKey ? getGeminiClients(apiKey).ai : null;
    const pythonBin = resolvePythonBin();
    const kind: 'app' | 'url' | 'file' =
      initial_kind === 'url' || initial_kind === 'file' ? initial_kind : 'app';
    const runId = telemetry.createRunId('agent_task');
    telemetry.runStep(runId, 'intent', goalStr || resumeState?.goal || 'Resume agent task', 'ok');

    try {
      const result = await runBoundedAgentLoop(
        {
          goal: goalStr || resumeState?.goal || '',
          initialTarget:
            typeof initial_target === 'string' && initial_target.trim()
              ? initial_target.trim()
              : undefined,
          initialKind: kind,
          maxSteps: typeof max_steps === 'number' ? max_steps : 6,
          includeScreenshot: include_screenshot !== false,
          resumeState,
          confirmed: confirmed === true,
        },
        {
          openTarget: async (openKind, target) => {
            const validated = validateOpenRequest(openKind, target, undefined);
            if (!validated.ok) {
              return { ok: false, error: validated.reason };
            }
            if (process.platform !== 'darwin') {
              return { ok: false, error: 'macOS open requires macOS host.' };
            }
            if (fs.existsSync(MACOS_LAUNCHER_SCRIPT)) {
              try {
                const { stdout } = await execFileAsync(
                  'python3',
                  [
                    MACOS_LAUNCHER_SCRIPT,
                    '--kind',
                    validated.kind,
                    '--target',
                    validated.target,
                    '--title',
                    validated.displayName,
                  ],
                  { shell: false, timeout: 8000 }
                );
                return JSON.parse(stdout.trim()) as Record<string, unknown>;
              } catch (err) {
                return {
                  ok: false,
                  error: err instanceof Error ? err.message : `Failed to open ${validated.displayName}.`,
                };
              }
            }
            return { ok: false, error: 'macOS launcher script missing.' };
          },
          inspectUi: async (targetApp, withShot) => {
            const cachedShot = withShot ? screenShare.getLatestFrameBase64IfFresh() : null;
            const snapshot = await runMacUiScriptJson<UiSnapshot>(
              pythonBin,
              MACOS_UI_AGENT_SCRIPT,
              'inspect-ui',
              {
                target_app: targetApp,
                include_screenshot: Boolean(withShot && !cachedShot),
              },
              10000
            );
            if (cachedShot && !snapshot.screenshotBase64) {
              return {
                ...snapshot,
                screenshotBase64: cachedShot,
                hasScreenshot: true,
              };
            }
            return snapshot;
          },
          waitForFocus: async (target, timeoutMs = 4500) =>
            runMacUiScriptJson<Record<string, unknown>>(
              pythonBin,
              MACOS_UI_AGENT_SCRIPT,
              'wait-focus',
              { target, timeout_s: timeoutMs / 1000 },
              timeoutMs + 2500
            ),
          runUiAction: async (tool, params) => {
            const cliName =
              tool === 'focus_app'
                ? 'focus-app'
                : tool === 'type_text'
                  ? 'type-text'
                  : tool === 'click_element'
                    ? 'click-element'
                    : tool === 'menu_action'
                      ? 'menu-action'
                      : 'hotkey';
            return runMacUiScriptJson<Record<string, unknown>>(
              pythonBin,
              MACOS_UI_AGENT_SCRIPT,
              cliName,
              params,
              15000
            );
          },
          readPdf: async (filePath, maxPages = 15) =>
            runMacBackendJson<Record<string, unknown>>(
              ['read-pdf', '--file-path', filePath, '--max-pages', String(maxPages)],
              35000
            ),
          planNextStep: createGeminiAgentPlanner(
            ai,
            profileStore.formatPromptContext(),
            () => getGroqConfig()
          ),
          onEvent: (evt) => {
            if (evt.event === 'agent_step_start') {
              telemetry.runStep(
                runId,
                'act',
                `Step ${String(evt.step)}: ${String(evt.tool)}`,
                'running'
              );
            } else if (evt.event === 'agent_step_done') {
              const s = evt.step as { step?: number; tool?: string; ok?: boolean; stateChanged?: boolean; reason?: string };
              telemetry.runStep(
                runId,
                s.ok ? 'verify' : 'error',
                s.ok
                  ? `Step ${String(s.step)} ${String(s.tool)}${s.stateChanged ? ' (state changed)' : ''}`
                  : String(s.reason || `${String(s.tool)} failed`),
                s.ok ? 'ok' : 'error'
              );
            } else if (evt.event === 'agent_paused_confirm') {
              telemetry.runStep(
                runId,
                'wait_focus',
                `Awaiting confirmation: ${String(evt.tool)} (${String(evt.category || 'confirm')})`,
                'skipped'
              );
            }
          },
        }
      );

      if (result.ok && result.status === 'completed') {
        telemetry.runStep(runId, 'done', result.summary, 'ok');
      } else if (!result.ok) {
        telemetry.runStep(runId, 'error', String(result.reason || result.summary), 'error');
      }

      res.status(result.ok ? 200 : 422).json({ ...result, run_id: runId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent loop encountered an error.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({
        ok: false,
        run_id: runId,
        status: 'failed',
        reason: msg,
        fallback: {
          kind: 'ask_user',
          suggestion: 'Retry the command or perform the step manually on macOS.',
        },
      });
    }
  });

  app.get('/api/macos/files/arrange-status', (_req, res) => {
    res.json({
      ok: true,
      wsUrl: directArrange.getWsUrl(),
      sseUrl: '/api/macos/files/arrange-stream',
      overlayAvailable: process.platform === 'darwin' && fs.existsSync(SCANNER_OVERLAY_BIN),
      overlayBinary: SCANNER_OVERLAY_BIN,
    });
  });

  app.get('/api/macos/files/arrange-stream', (_req, res) => {
    directArrange.attachSseClient(res);
  });

  app.post('/api/macos/files/arrange/cancel', (_req, res) => {
    const cancelled = directArrange.cancelActiveRun('api');
    res.json({ ok: true, cancelled });
  });

  app.post('/api/macos/files/arrange', async (req, res) => {
    const {
      root_dir,
      rules,
      auto_arrange,
      dry_run,
      destructive,
      confirm_destructive,
      pace_ms,
      show_overlay,
      skip_open_files,
    } = (req.body ?? {}) as {
      root_dir?: unknown;
      rules?: unknown;
      auto_arrange?: unknown;
      dry_run?: unknown;
      destructive?: unknown;
      confirm_destructive?: unknown;
      pace_ms?: unknown;
      show_overlay?: unknown;
      skip_open_files?: unknown;
    };

    if (typeof root_dir !== 'string' || !root_dir.trim()) {
      res.status(400).json({ ok: false, error: 'root_dir string is required.' });
      return;
    }

    const parsedRules: string | Record<string, unknown> =
      typeof rules === 'string' && rules.trim()
        ? rules.trim()
        : rules && typeof rules === 'object' && !Array.isArray(rules)
          ? (rules as Record<string, unknown>)
          : 'by_type';

    const runId = telemetry.createRunId('organize_folder');
    telemetry.runStep(runId, 'intent', `Organize ${root_dir.trim()} (${String(parsedRules)})`, 'ok');
    telemetry.runStep(runId, 'resolve', `Validating folder bounds & rules`, 'running');

    const result = await directArrange.run({
      rootDir: root_dir.trim(),
      rules: parsedRules,
      autoArrange: auto_arrange !== false,
      dryRun: typeof dry_run === 'boolean' ? dry_run : undefined,
      destructive: destructive === true,
      confirmDestructive: confirm_destructive !== false,
      paceMs: typeof pace_ms === 'number' ? pace_ms : undefined,
      showOverlay: show_overlay !== false,
      skipOpenFiles: skip_open_files !== false,
      pythonBin: resolvePythonBin(),
      backendScript: MACOS_BACKEND_SCRIPT,
      overlayBinary: SCANNER_OVERLAY_BIN,
      wsPort: ARRANGE_WS_PORT,
    });

    if (result.ok) {
      if (result.finderFocused) {
        telemetry.runStep(runId, 'launch', `Opened ${String(result.rootDir)} in Finder`, 'ok');
        telemetry.runStep(runId, 'wait_focus', 'Aligned scanner overlay over Finder window', 'ok');
      }
      telemetry.runStep(
        runId,
        'act',
        `Moved ${result.moveCount ?? 0} file(s)${result.overlayActive ? ' with live overlay' : ''}`,
        result.cancelled ? 'cancelled' : 'ok'
      );
      telemetry.runStep(
        runId,
        'verify',
        result.logId ? `Undo log saved: ${result.logId}.json` : 'No moves required',
        'ok'
      );
      telemetry.runStep(
        runId,
        'done',
        result.cancelled ? 'Arrange cancelled safely' : `Organized ${result.moveCount ?? 0} file(s)`,
        result.cancelled ? 'cancelled' : 'ok'
      );
    } else {
      telemetry.runStep(runId, 'error', String(result.error || 'Arrange failed'), 'error');
    }

    const status = result.ok
      ? 200
      : result.requiresConfirmation
        ? 409
        : result.errorCode === 'PERMISSION_DENIED'
          ? 403
          : result.errorCode === 'ARRANGE_IN_PROGRESS'
            ? 409
            : 400;
    res.status(status).json({ ...result, run_id: runId });
  });

  app.post('/api/macos/files/organize', async (req, res) => {
    const { root_dir, rules, dry_run } = (req.body ?? {}) as {
      root_dir?: unknown;
      rules?: unknown;
      dry_run?: unknown;
    };

    if (typeof root_dir !== 'string' || !root_dir.trim()) {
      res.status(400).json({ ok: false, error: 'root_dir string is required.' });
      return;
    }

    let serializedRules = 'by_type';
    if (typeof rules === 'string' && rules.trim()) {
      serializedRules = rules.trim();
    } else if (rules && typeof rules === 'object' && !Array.isArray(rules)) {
      serializedRules = JSON.stringify(rules);
    }

    // Default strictly to dry_run=true unless dry_run is explicitly false
    const isDryRun = dry_run !== false;
    const args: string[] = ['organize', '--root-dir', root_dir.trim(), '--rules', serializedRules];
    if (!isDryRun) {
      args.push('--execute');
    }

    try {
      const payload = await runMacBackendJson<Record<string, unknown>>(args, 25000);
      const status = payload.ok
        ? 200
        : payload.errorCode === 'PERMISSION_DENIED'
          ? 403
          : 400;
      res.status(status).json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to organize folder on macOS.',
      });
    }
  });

  app.post('/api/macos/files/undo-organize', async (req, res) => {
    const { log_id } = (req.body ?? {}) as { log_id?: unknown };
    const logId =
      typeof log_id === 'string' && log_id.trim() ? log_id.trim() : 'latest';

    try {
      const payload = await runMacBackendJson<Record<string, unknown>>(
        ['undo-organize', '--log-id', logId],
        20000
      );
      res.status(payload.ok ? 200 : 404).json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to undo folder organization.',
      });
    }
  });

  app.get('/api/macos/files/organize-logs', async (_req, res) => {
    try {
      const payload = await runMacBackendJson<Record<string, unknown>>(['organize-logs'], 8000);
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to list organize move logs.',
      });
    }
  });

  app.post('/api/macos/pdf/read', async (req, res) => {
    const {
      file_path,
      max_pages,
      trigger_ocr_fallback,
      explicitly_approved,
    } = (req.body ?? {}) as {
      file_path?: unknown;
      max_pages?: unknown;
      trigger_ocr_fallback?: unknown;
      explicitly_approved?: unknown;
    };

    if (typeof file_path !== 'string' || !file_path.trim()) {
      res.status(400).json({ ok: false, error: 'file_path is required.' });
      return;
    }

    const pages = Number(max_pages);
    const safePages = Number.isFinite(pages) && pages > 0 ? Math.min(200, Math.round(pages)) : 20;
    const args: string[] = ['read-pdf', '--file-path', file_path.trim(), '--max-pages', String(safePages)];
    if (trigger_ocr_fallback === true) {
      args.push('--ocr-fallback');
    }
    if (explicitly_approved === true) {
      args.push('--explicitly-approved');
    }

    const runId = telemetry.createRunId('read_pdf');
    telemetry.runStep(runId, 'intent', `Read PDF: ${file_path.trim()}`, 'ok');
    telemetry.runStep(runId, 'act', `Extracting text (max ${safePages} pages)`, 'running');

    try {
      const payload = await runMacBackendJson<Record<string, unknown>>(args, 45000);
      if (payload.ok) {
        telemetry.runStep(
          runId,
          'verify',
          `Extracted ${String(payload.charCount ?? 0)} chars via ${String(payload.extractor || 'pdf')}`,
          'ok'
        );
        telemetry.runStep(runId, 'done', `Read ${String(payload.fileName || file_path)}`, 'ok');
      } else {
        telemetry.runStep(runId, 'error', String(payload.error || 'PDF read failed'), 'error');
      }
      const status = payload.ok
        ? 200
        : payload.errorCode === 'PERMISSION_DENIED'
          ? 403
          : 404;
      res.status(status).json({ ...payload, run_id: runId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to extract PDF text.';
      telemetry.runStep(runId, 'error', msg, 'error');
      res.status(500).json({ ok: false, run_id: runId, error: msg });
    }
  });

  app.post('/api/macos/summarize-and-narrate', async (req, res) => {
    const {
      file_path,
      mode: rawMode,
      max_pages,
      explicitly_approved,
      narration_id,
    } = (req.body ?? {}) as {
      file_path?: unknown;
      mode?: unknown;
      max_pages?: unknown;
      explicitly_approved?: unknown;
      narration_id?: unknown;
    };

    if (typeof file_path !== 'string' || !file_path.trim()) {
      res.status(400).json({ ok: false, error: 'file_path is required.' });
      return;
    }

    const mode: 'summary' | 'full' = rawMode === 'full' ? 'full' : 'summary';
    const narrationId =
      typeof narration_id === 'string' && narration_id.trim()
        ? narration_id.trim()
        : `nar_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const epochAtStart = narrationCancelEpoch;
    const abortCtrl = new AbortController();
    activeNarrationControllers.set(narrationId, abortCtrl);

    const pages = Number(max_pages);
    const safePages =
      Number.isFinite(pages) && pages > 0
        ? Math.min(200, Math.round(pages))
        : mode === 'full'
          ? 30
          : 20;

    try {
      const baseArgs = [
        'read-pdf',
        '--file-path',
        file_path.trim(),
        '--max-pages',
        String(safePages),
        ...(explicitly_approved === true ? ['--explicitly-approved'] : []),
      ];

      interface PdfReadPayload {
        ok?: boolean;
        errorCode?: string;
        error?: string;
        instructions?: string;
        settingsUrl?: string;
        fileName?: string;
        filePath?: string;
        sizeBytes?: number;
        totalPages?: number;
        pagesRead?: number;
        isScanned?: boolean;
        ocrFallbackAvailable?: boolean;
        ocrTriggered?: boolean;
        extractor?: string;
        note?: string | null;
        text?: string;
      }

      let pdfData = await runMacBackendJson<PdfReadPayload>(baseArgs, 35000, abortCtrl.signal);

      if (isNarrationStopped(epochAtStart, narrationId)) {
        res.status(499).json({ ok: false, interrupted: true, narrationId });
        return;
      }

      // Automatic OCR fallback when PDF is scanned/image-only
      if (pdfData.ok && pdfData.isScanned && pdfData.ocrFallbackAvailable && (!pdfData.text || pdfData.text.length < 40)) {
        const ocrData = await runMacBackendJson<PdfReadPayload>(
          [...baseArgs, '--ocr-fallback'],
          50000,
          abortCtrl.signal
        );
        if (ocrData.ok && (ocrData.text?.length ?? 0) > (pdfData.text?.length ?? 0)) {
          pdfData = ocrData;
        }
      }

      if (!pdfData.ok) {
        const status = pdfData.errorCode === 'PERMISSION_DENIED' ? 403 : 404;
        res.status(status).json(pdfData);
        return;
      }

      const extractedText = (pdfData.text ?? '').trim();
      const fileName = pdfData.fileName || path.basename(file_path.trim());

      if (!extractedText) {
        res.status(422).json({
          ok: false,
          errorCode: 'SCANNED_NO_TEXT',
          fileName,
          filePath: pdfData.filePath,
          isScanned: Boolean(pdfData.isScanned),
          note: pdfData.note,
          error:
            pdfData.note ||
            `No readable text could be extracted from "${fileName}" (scanned or image-only PDF).`,
        });
        return;
      }

      if (mode === 'full') {
        const chunks = chunkTextForNarration(extractedText, 400, 600);
        res.json({
          ok: true,
          mode: 'full',
          narrationId,
          fileName,
          filePath: pdfData.filePath,
          sizeBytes: pdfData.sizeBytes ?? 0,
          totalPages: pdfData.totalPages ?? 1,
          pagesRead: pdfData.pagesRead ?? 1,
          isScanned: Boolean(pdfData.isScanned),
          ocrTriggered: Boolean(pdfData.ocrTriggered),
          extractor: pdfData.extractor,
          note: pdfData.note ?? null,
          headline: fileName,
          summary: chunks[0] ?? extractedText.slice(0, 480),
          keyPoints: [],
          actionItems: [],
          script: extractedText,
          chunks,
          chunkCount: chunks.length,
        });
        return;
      }

      // mode === 'summary': generate concise summary + spoken Hindi/Hinglish narration script
      // Try Groq (openai/gpt-oss-120b) first to save Gemini quota, then fall back to Gemini.
      const groqCfg = getGroqConfig();
      const apiKey = getGeminiApiKey();
      let headline = fileName;
      let summary = '';
      let spokenScript = '';
      let keyPoints: string[] = [];
      let actionItems: string[] = [];

      const excerpt = extractedText.slice(0, 28000);
      const summaryPrompt =
        `Summarize this PDF document ("${fileName}") so Myraa (a warm, natural Hindi-speaking companion) can both display a clean visual summary card and read it aloud naturally.\n\n` +
        `Return strict JSON with keys:\n` +
        `- "headline": short 4-8 word title\n` +
        `- "summary": 2-3 sentence executive summary in natural conversational Hindi (keeping technical/English terms natural)\n` +
        `- "spokenScript": smooth spoken narration script in natural conversational Hindi (around 700-1300 characters, conversational sentences without bullet symbols or markdown so TTS reads effortlessly)\n` +
        `- "keyPoints": array of 3-5 concise bullet points\n` +
        `- "actionItems": array of any deadlines or action items (empty array if none)\n\n` +
        `Document text:\n${excerpt}`;

      const applyParsedSummary = (rawText: string) => {
        const parsed = JSON.parse(rawText) as {
          headline?: string;
          summary?: string;
          spokenScript?: string;
          keyPoints?: string[];
          actionItems?: string[];
        };
        headline = parsed.headline || fileName;
        summary = parsed.summary || '';
        spokenScript = parsed.spokenScript || summary;
        keyPoints = Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [];
        actionItems = Array.isArray(parsed.actionItems) ? parsed.actionItems : [];
      };

      let summarized = false;
      if (groqCfg) {
        try {
          const groqRes = await groqChat({
            apiKey: groqCfg.apiKey,
            model: groqCfg.model,
            prompt: summaryPrompt,
            jsonMode: true,
            maxTokens: 2400,
            timeoutMs: 25000,
          });
          if (groqRes.ok && groqRes.text) {
            applyParsedSummary(groqRes.text);
            summarized = Boolean(summary);
          }
        } catch {
          // Fall through to Gemini fallback
        }
      }

      if (!summarized && apiKey) {
        try {
          const { ai } = getGeminiClients(apiKey);
          const genRes = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: [
              {
                role: 'user',
                parts: [{ text: summaryPrompt }],
              },
            ],
            config: {
              responseMimeType: 'application/json',
            },
          });
          applyParsedSummary(genRes.text?.trim() || '{}');
        } catch {
          // Fall back to extractive summary below
        }
      }

      if (!spokenScript) {
        const fallbackChunks = chunkTextForNarration(extractedText.slice(0, 1600), 400, 600);
        summary = fallbackChunks[0] || extractedText.slice(0, 480);
        spokenScript = fallbackChunks.slice(0, 2).join(' ');
      }

      if (isNarrationStopped(epochAtStart, narrationId)) {
        res.status(499).json({ ok: false, interrupted: true, narrationId });
        return;
      }

      const chunks = chunkTextForNarration(spokenScript, 400, 600);

      res.json({
        ok: true,
        mode: 'summary',
        narrationId,
        fileName,
        filePath: pdfData.filePath,
        sizeBytes: pdfData.sizeBytes ?? 0,
        totalPages: pdfData.totalPages ?? 1,
        pagesRead: pdfData.pagesRead ?? 1,
        isScanned: Boolean(pdfData.isScanned),
        ocrTriggered: Boolean(pdfData.ocrTriggered),
        extractor: pdfData.extractor,
        note: pdfData.note ?? null,
        headline,
        summary,
        keyPoints,
        actionItems,
        script: spokenScript,
        chunks,
        chunkCount: chunks.length,
      });
    } catch (err) {
      if (abortCtrl.signal.aborted || isNarrationStopped(epochAtStart, narrationId)) {
        res.status(499).json({ ok: false, interrupted: true, narrationId });
        return;
      }
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to summarize and narrate PDF.',
      });
    } finally {
      activeNarrationControllers.delete(narrationId);
    }
  });

  app.post('/api/macos/tts', async (req, res) => {
    const { text, voice, narration_id, utterance_id, voice_owner, profile, mode, persona } = (req.body ?? {}) as {
      text?: unknown;
      voice?: unknown;
      narration_id?: unknown;
      utterance_id?: unknown;
      voice_owner?: unknown;
      profile?: unknown;
      mode?: unknown;
      persona?: unknown;
    };

    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ ok: false, error: 'Non-empty text is required for TTS.' });
      return;
    }

    const lockedNow = focusGuard.getHardLockState().locked;
    const rawMode = typeof mode === 'string' ? mode : typeof persona === 'string' ? persona : undefined;
    const requestedMode = resolveModeAlias(rawMode) ?? personaStore.getActiveMode();
    const effectiveMode = lockedNow || voice_owner === 'focus_guard'
      ? personaStore.getEffectiveMode(lockedNow || voice_owner === 'focus_guard')
      : requestedMode;
    const modeProsody = MODE_SPECS[effectiveMode];

    const requestedProfile = profile === 'calibration' ? 'calibration' : 'normal';
    const preset: TtsProfilePreset =
      requestedProfile === 'calibration'
        ? TTS_PROFILE_PRESETS.calibration
        : {
            ...TTS_PROFILE_PRESETS.normal,
            rate: modeProsody.rate,
            wpm: modeProsody.wpm,
            pitch: modeProsody.pitch,
            styleHint: modeProsody.styleHint,
          };

    const narrationId =
      typeof narration_id === 'string' && narration_id.trim()
        ? narration_id.trim()
        : typeof utterance_id === 'string' && utterance_id.trim()
          ? utterance_id.trim()
          : undefined;
    const owner = typeof voice_owner === 'string' && voice_owner.trim() ? voice_owner.trim() : 'mayra';

    // Single Voice Channel: preempt any previous active OS `say` / TTS utterance
    if (activeUtteranceId && activeUtteranceId !== narrationId) {
      markNarrationStopped(activeUtteranceId);
    }
    activeUtteranceId = narrationId ?? null;

    const epochAtStart = narrationCancelEpoch;
    if (isNarrationStopped(epochAtStart, narrationId)) {
      res.status(499).json({ ok: false, interrupted: true, utterance_id: narrationId ?? null, voice_owner: owner });
      return;
    }

    const abortCtrl = new AbortController();
    if (narrationId) {
      activeNarrationControllers.set(narrationId, abortCtrl);
    }

    const voiceName = isValidVoiceId(voice) ? voice : DEFAULT_VOICE_ID;
    const sanitizedInput = effectiveMode === 'normal'
      ? personaStore.sanitizeForMode(text.trim(), true)
      : text.trim();
    const trimmedText = sanitizedInput.slice(0, 1200);
    let fallbackUsed = false;

    try {
      const apiKey = getGeminiApiKey();
      if (apiKey) {
        const { ai } = getGeminiClients(apiKey);
        const promptCandidates =
          preset.name === 'calibration' && preset.styleHint
            ? [
                { usedProfile: 'calibration' as const, content: `${preset.styleHint}\n${trimmedText}` },
                { usedProfile: 'normal' as const, content: trimmedText },
              ]
            : [{ usedProfile: 'normal' as const, content: trimmedText }];

        for (let i = 0; i < promptCandidates.length; i++) {
          const candidate = promptCandidates[i];
          try {
            const ttsRes = await ai.models.generateContent({
              model: 'gemini-2.5-flash-preview-tts',
              contents: [{ parts: [{ text: candidate.content }] }],
              config: {
                responseModalities: [Modality.AUDIO],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
            });

            if (isNarrationStopped(epochAtStart, narrationId)) {
              res.status(499).json({ ok: false, interrupted: true });
              return;
            }

            const inline = ttsRes.candidates?.[0]?.content?.parts?.[0]?.inlineData;
            if (inline?.data) {
              const pcmBuffer = Buffer.from(inline.data, 'base64');
              const wavBytes = pcm16BytesToWavBytes(new Uint8Array(pcmBuffer), 24000);
              const durationMs = Math.round((pcmBuffer.byteLength / 2 / 24000) * 1000);
              const usedPreset = TTS_PROFILE_PRESETS[candidate.usedProfile];
              res.json({
                ok: true,
                engine: 'gemini-tts',
                voice: voiceName,
                profileRequested: preset.name,
                profileUsed: usedPreset.name,
                rate: usedPreset.rate,
                pitch: usedPreset.pitch,
                pulse: preset.pulse,
                fallbackUsed: i > 0,
                mimeType: 'audio/wav',
                sampleRate: 24000,
                durationMs,
                audioBase64: Buffer.from(wavBytes).toString('base64'),
              });
              return;
            }
          } catch {
            fallbackUsed = true;
            // Safely retry normal profile or fall through to macOS say
          }
        }
      }

      const fallbackWav = await synthesizeMacSayFallbackWav(
        trimmedText,
        abortCtrl.signal,
        preset.wpm
      );
      if (isNarrationStopped(epochAtStart, narrationId)) {
        res.status(499).json({ ok: false, interrupted: true });
        return;
      }
      if (fallbackWav) {
        const durationMs = Math.max(400, Math.round(((fallbackWav.byteLength - 44) / 2 / 24000) * 1000));
        res.json({
          ok: true,
          engine: 'macos-say',
          voice: voiceName,
          profileRequested: preset.name,
          profileUsed: preset.name,
          rate: preset.rate,
          pitch: preset.pitch,
          pulse: preset.pulse,
          fallbackUsed,
          mimeType: 'audio/wav',
          sampleRate: 24000,
          durationMs,
          audioBase64: fallbackWav.toString('base64'),
        });
        return;
      }

      res.status(200).json({
        ok: false,
        fallbackToCaptions: true,
        text: trimmedText,
        profileRequested: preset.name,
        profileUsed: 'normal',
        pulse: preset.pulse,
        fallbackUsed: true,
        error: 'TTS synthesis unavailable — continuing with live captions.',
      });
    } finally {
      if (narrationId) {
        activeNarrationControllers.delete(narrationId);
      }
    }
  });

  app.post('/api/macos/narration/stop', (req, res) => {
    const { narration_id, utterance_id } = (req.body ?? {}) as {
      narration_id?: unknown;
      utterance_id?: unknown;
    };
    const rawId = typeof narration_id === 'string' && narration_id.trim()
      ? narration_id.trim()
      : typeof utterance_id === 'string' && utterance_id.trim()
        ? utterance_id.trim()
        : undefined;
    markNarrationStopped(rawId);
    res.json({ ok: true, stopped: true, narrationId: rawId ?? null, utterance_id: rawId ?? null });
  });

  app.post('/api/workspace/summarize-pdf', async (req, res) => {
    const groqCfg = getGroqConfig();
    const apiKey = getGeminiApiKey();
    if (!groqCfg && !apiKey) {
      res.status(503).json({ error: 'Configure a Groq API key (Settings → Keys) or Gemini API key to summarize PDFs.' });
      return;
    }

    const { fileName, pdfBase64 } = (req.body ?? {}) as {
      fileName?: string;
      pdfBase64?: string;
    };

    if (typeof pdfBase64 !== 'string' || pdfBase64.length < 16) {
      res.status(400).json({ error: 'A valid PDF document payload is required.' });
      return;
    }

    const safeFileName =
      typeof fileName === 'string' && fileName.trim().length > 0
        ? fileName.trim().slice(0, 180)
        : 'Document.pdf';

    // Try Groq (openai/gpt-oss-120b) first by extracting text via local macOS PDF reader
    if (groqCfg) {
      const tmpPdf = path.join(os.tmpdir(), `myraa_ws_pdf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.pdf`);
      try {
        await fs.promises.writeFile(tmpPdf, Buffer.from(pdfBase64, 'base64'));
        const extracted = await runMacBackendJson<{ ok?: boolean; text?: string }>(
          ['read-pdf', '--file-path', tmpPdf, '--max-pages', '20', '--explicitly-approved'],
          25000
        );
        const text = (extracted.text || '').trim();
        if (extracted.ok && text.length >= 40) {
          const groqRes = await groqChat({
            apiKey: groqCfg.apiKey,
            model: groqCfg.model,
            jsonMode: true,
            maxTokens: 2000,
            timeoutMs: 25000,
            prompt:
              `Summarize this PDF "${safeFileName}" for Myraa. Return strict JSON with keys: ` +
              `"headline" (short 4-8 word title), "summary" (concise 2-3 sentence spoken-friendly summary in natural conversational Hindi), ` +
              `"keyPoints" (array of 3-5 crisp takeaways), and "actionItems" (array of deadlines/next steps, empty if none).\n\n` +
              `Document text:\n${text.slice(0, 28000)}`,
          });
          if (groqRes.ok && groqRes.text) {
            const parsed = JSON.parse(groqRes.text) as {
              headline?: string;
              summary?: string;
              keyPoints?: string[];
              actionItems?: string[];
            };
            res.json({
              provider: 'groq',
              model: groqRes.model,
              fileName: safeFileName,
              headline: parsed.headline || safeFileName,
              summary: parsed.summary || 'Finished reading this document.',
              keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [],
              actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems : [],
            });
            return;
          }
        }
      } catch {
        // Fall through to Gemini inlineData PDF fallback
      } finally {
        fs.promises.unlink(tmpPdf).catch(() => {});
      }
    }

    if (!apiKey) {
      res.status(422).json({
        error: 'Could not extract readable text for Groq (may be a scanned PDF). Add a Gemini fallback key in Settings → Keys.',
      });
      return;
    }

    const { ai } = getGeminiClients(apiKey);
    try {
      const genRes = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: pdfBase64,
                },
              },
              {
                text:
                  `Summarize the attached PDF "${safeFileName}" for Myraa. Return strict JSON with keys: ` +
                  `"headline" (short 4-8 word title), "summary" (concise 2-3 sentence spoken-friendly summary in natural conversational Hindi), ` +
                  `"keyPoints" (array of 3-5 crisp takeaways), and "actionItems" (array of deadlines/next steps, empty if none).`,
              },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
        },
      });

      const rawJson = genRes.text?.trim() || '{}';
      const parsed = JSON.parse(rawJson) as {
        headline?: string;
        summary?: string;
        keyPoints?: string[];
        actionItems?: string[];
      };

      res.json({
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        fileName: safeFileName,
        headline: parsed.headline || safeFileName,
        summary: parsed.summary || 'Finished reading this document.',
        keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [],
        actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems : [],
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to summarize this PDF document right now.';
      res.status(502).json({ error: message });
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/live' });

  wss.on('connection', async (clientWs, req) => {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      safeSend(clientWs, {
        type: 'error',
        code: 'API_KEY_MISSING',
        message: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY to .env.local.',
      });
      clientWs.close(1011, 'API key missing');
      return;
    }
    const { liveAi } = getGeminiClients(apiKey);

    const requestUrl = new URL(req.url || '/live', `http://${req.headers.host || 'localhost'}`);
    const requestedVoice = requestUrl.searchParams.get('voice');
    const requestedMode = requestUrl.searchParams.get('mode');
    const voiceName = isValidVoiceId(requestedVoice) ? requestedVoice : DEFAULT_VOICE_ID;
    const mode: ConversationMode = isValidConversationMode(requestedMode)
      ? requestedMode
      : DEFAULT_CONVERSATION_MODE;

    let isClosed = false;
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    const pendingMessages: ClientMessage[] = [];
    let resumptionHandle: string | null = null;
    let resumeAttempts = 0;
    const MAX_RESUME_ATTEMPTS = 8;
    let allowCompressionAndResume = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let sessionGen = 0;

    const closeAll = () => {
      if (isClosed) return;
      isClosed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close race errors
        }
        liveSession = null;
      }
      if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
        clientWs.close();
      }
    };

    const scheduleReconnect = (
      reason: string,
      enableProactiveAudio: boolean,
      enableTranscription: boolean
    ) => {
      if (isClosed || reconnectTimer) return;
      if (resumeAttempts >= MAX_RESUME_ATTEMPTS) {
        safeSend(clientWs, {
          type: 'error',
          code: 'LIVE_SESSION_LIMIT',
          message: `Voice session ended (${reason}). Tap the orb to reconnect.`,
        });
        closeAll();
        return;
      }
      resumeAttempts += 1;
      const delayMs = Math.min(4000, 400 * resumeAttempts);
      safeSend(clientWs, {
        type: 'reconnecting',
        attempt: resumeAttempts,
        reason,
      });
      if (liveSession) {
        const old = liveSession;
        liveSession = null;
        try {
          old.close();
        } catch {
          // ignore
        }
      }
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (isClosed) return;
        connectToLive(enableProactiveAudio, enableTranscription).catch((retryErr) => {
          scheduleReconnect(
            retryErr instanceof Error ? retryErr.message : 'reconnect failed',
            enableProactiveAudio,
            enableTranscription
          );
        });
      }, delayMs);
    };

    const forwardToLive = (msg: ClientMessage) => {
      if (!liveSession || isClosed) return;
      if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
        liveSession.sendRealtimeInput({
          audio: {
            data: msg.data,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } else if (msg.type === 'tool_response' && Array.isArray(msg.functionResponses)) {
        liveSession.sendToolResponse({
          functionResponses: msg.functionResponses,
        });
      } else if (msg.type === 'presence_cue') {
        const prompt = buildPresencePrompt(msg, mode);
        liveSession.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: prompt }] }],
          turnComplete: true,
        });
      } else if (msg.type === 'ping') {
        safeSend(clientWs, { type: 'pong' });
      }
    };

    clientWs.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as ClientMessage;
        if (liveSession) {
          forwardToLive(parsed);
        } else if (!isClosed && pendingMessages.length < 32) {
          pendingMessages.push(parsed);
        }
      } catch {
        // Ignore malformed frames
      }
    });

    clientWs.on('close', closeAll);
    clientWs.on('error', closeAll);

    const connectToLive = async (
      enableProactiveAudio: boolean,
      enableTranscription = true
    ) => {
      const gen = ++sessionGen;
      let receivedOpen = false;
      let retriedFallback = false;
      const liveSessionId = `live_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      let userTranscriptBuf = '';
      let assistantTranscriptBuf = '';

      // Hybrid recall top 6 snippets + active persona prompt + user profile injected into Live router
      const recalled = await memory.recallMemory('', 6).catch(() => null);
      const profileContext = profileStore.formatPromptContext();
      const personaBlock = personaStore.formatPromptBlock(focusGuard.getHardLockState().locked);
      const dynamicSystemInstruction = [
        personaBlock,
        MYRAA_SYSTEM_INSTRUCTION,
        profileContext,
        recalled?.promptSnippet || '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const session = await liveAi.live.connect({
        model: MYRAA_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            languageCode: 'hi-IN',
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName,
              },
            },
          },
          ...(enableProactiveAudio ? { proactivity: { proactiveAudio: true } } : {}),
          ...(enableTranscription
            ? {
                inputAudioTranscription: {},
                outputAudioTranscription: {},
              }
            : {}),
          // Keeps audio sessions alive well past Gemini Live's default 10-15 min cap
          ...(allowCompressionAndResume
            ? {
                contextWindowCompression: { slidingWindow: {} },
                sessionResumption: resumptionHandle ? { handle: resumptionHandle } : {},
              }
            : {}),
          systemInstruction: dynamicSystemInstruction,
          tools: [{ functionDeclarations: liveFunctionDeclarations }],
        },
        callbacks: {
          onopen: () => {
            if (isClosed || gen !== sessionGen) return;
            receivedOpen = true;
            resumeAttempts = 0;
            safeSend(clientWs, {
              type: 'ready',
              voice: voiceName,
              model: MYRAA_MODEL,
              mode,
            });
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed || gen !== sessionGen) return;

            const extMsg = message as LiveServerMessage & {
              sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
              goAway?: { timeLeft?: string };
            };
            if (extMsg.sessionResumptionUpdate?.newHandle) {
              resumptionHandle = extMsg.sessionResumptionUpdate.newHandle;
            }
            if (extMsg.goAway) {
              scheduleReconnect('session refresh (goAway)', enableProactiveAudio, enableTranscription);
              return;
            }

            const serverContent = message.serverContent as
              | (typeof message.serverContent & {
                  inputTranscription?: { text?: string };
                  outputTranscription?: { text?: string };
                })
              | undefined;

            if (serverContent?.inputTranscription?.text) {
              userTranscriptBuf += serverContent.inputTranscription.text;
            }
            if (serverContent?.outputTranscription?.text) {
              assistantTranscriptBuf += serverContent.outputTranscription.text;
            }

            const parts = message.serverContent?.modelTurn?.parts ?? [];
            for (const part of parts) {
              if (part.inlineData?.data) {
                safeSend(clientWs, {
                  type: 'audio',
                  data: part.inlineData.data,
                });
              }
            }

            if (message.serverContent?.interrupted) {
              safeSend(clientWs, { type: 'interrupted' });
            }

            if (message.serverContent?.turnComplete) {
              const userText = userTranscriptBuf.trim();
              const assistantText = assistantTranscriptBuf.trim();
              userTranscriptBuf = '';
              assistantTranscriptBuf = '';

              if (userText) {
                const forgetMatch = userText.match(/^\/forget\s+(.+)$/i);
                if (forgetMatch) {
                  void memory.forgetTopic(forgetMatch[1].trim()).catch(() => {});
                } else {
                  void memory
                    .appendTurn(liveSessionId, 'user', userText, ['voice'])
                    .catch(() => {});
                }
              }
              if (assistantText) {
                void memory
                  .appendTurn(liveSessionId, 'assistant', assistantText, ['voice'])
                  .catch(() => {});
              }
              if (userText) {
                const groqNow = getGroqConfig();
                const apiKeyNow = getGeminiApiKey();
                if (groqNow || apiKeyNow) {
                  const aiNow = apiKeyNow ? getGeminiClients(apiKeyNow).ai : null;
                  void memory.extractFactsWithGemini(aiNow, userText, assistantText, groqNow);
                }
              }

              safeSend(clientWs, { type: 'turn_complete' });
            }

            if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
              safeSend(clientWs, {
                type: 'tool_call',
                functionCalls: message.toolCall.functionCalls.map((call) => ({
                  id: call.id,
                  name: call.name,
                  args: call.args ?? {},
                })),
              });
            }

            if (
              message.toolCallCancellation?.ids &&
              message.toolCallCancellation.ids.length > 0
            ) {
              safeSend(clientWs, {
                type: 'tool_call_cancellation',
                ids: message.toolCallCancellation.ids,
              });
            }
          },
          onerror: (err: ErrorEvent | Error | unknown) => {
            if (isClosed || gen !== sessionGen || retriedFallback || reconnectTimer) return;
            const errorMsg =
              err instanceof Error
                ? err.message
                : typeof err === 'object' && err !== null && 'message' in err
                  ? String((err as { message: unknown }).message)
                  : 'Live voice session encountered a connection error.';
            if (receivedOpen && resumeAttempts < MAX_RESUME_ATTEMPTS) {
              scheduleReconnect(errorMsg, enableProactiveAudio, enableTranscription);
              return;
            }
            safeSend(clientWs, {
              type: 'error',
              code: 'LIVE_SESSION_ERROR',
              message: errorMsg,
            });
          },
          onclose: (event?: CloseEvent) => {
            if (isClosed || gen !== sessionGen || reconnectTimer) return;
            const reason = event?.reason || '';
            const code = event?.code ?? 1000;

            // If optional setup flags (compression / resumption / proactiveAudio / transcription) were rejected (1007), retry cleanly
            if (code === 1007 && !retriedFallback) {
              retriedFallback = true;
              liveSession = null;
              if (allowCompressionAndResume && !receivedOpen) {
                allowCompressionAndResume = false;
                resumptionHandle = null;
                connectToLive(enableProactiveAudio, enableTranscription).catch((retryErr) => {
                  safeSend(clientWs, {
                    type: 'error',
                    code: 'CONNECT_FAILED',
                    message:
                      retryErr instanceof Error
                        ? retryErr.message
                        : 'Unable to connect to Gemini Live API.',
                  });
                  closeAll();
                });
                return;
              }
              if (enableProactiveAudio || enableTranscription) {
                connectToLive(false, false).catch((retryErr) => {
                  safeSend(clientWs, {
                    type: 'error',
                    code: 'CONNECT_FAILED',
                    message:
                      retryErr instanceof Error
                        ? retryErr.message
                        : 'Unable to connect to Gemini Live API.',
                  });
                  closeAll();
                });
                return;
              }
            }

            // Seamlessly renew sessions that drop around the 10-15 min limit (1000/1006/1011/1012/1013)
            if (receivedOpen && clientWs.readyState === WebSocket.OPEN && code !== 1008) {
              scheduleReconnect(
                reason || `session closed (${code})`,
                enableProactiveAudio,
                enableTranscription
              );
              return;
            }

            if (code !== 1000 && code !== 1001) {
              safeSend(clientWs, {
                type: 'error',
                code: `LIVE_CLOSED_${code}`,
                message: reason || 'Voice session closed unexpectedly.',
              });
            } else if (receivedOpen) {
              safeSend(clientWs, { type: 'closed' });
            }
            closeAll();
          },
        },
      });

      if (isClosed || gen !== sessionGen) {
        session.close();
        return;
      }

      liveSession = session;
      while (pendingMessages.length > 0) {
        const queued = pendingMessages.shift();
        if (queued) forwardToLive(queued);
      }
    };

    try {
      await connectToLive(mode !== 'responsive');
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unable to connect to Gemini Live API.';
      safeSend(clientWs, {
        type: 'error',
        code: 'CONNECT_FAILED',
        message,
      });
      closeAll();
    }
  });

  const buildSettingsSnapshot = () => {
    const config = readMayraConfig();
    const profile = profileStore.loadProfile();
    const focus = focusGuard.getStatus();
    const locked = focusGuard.getHardLockState().locked;
    const persona = personaStore.getStatus(locked);
    return {
      ok: true,
      calibrated: Boolean(config.calibrated),
      config,
      profile,
      persona,
      focus,
      active_mode: persona.active_mode,
      default_editor: String(profile.default_code_editor || '').toLowerCase().includes('anti')
        ? 'antigravity'
        : 'vscode',
      voice_bus: 'MayraVoiceBus',
      sidecar_url: 'http://127.0.0.1:8766',
      groq: getGroqKeyStatus(
        normalizeGroqKey(process.env.GROQ_API_KEY),
        process.env.GROQ_MODEL,
        undefined,
        process.env.GROQ_VISION_MODEL
      ),
      endpoints: {
        config: '/api/macos/config',
        calibration: '/api/macos/config/calibration',
        profile: '/api/macos/profile',
        persona: '/api/macos/persona',
        focus: '/api/macos/focus/status',
        groq: '/api/config/groq',
        sidecar_mic: 'http://127.0.0.1:8766/api/mic/status',
      },
    };
  };

  // Unified /api/settings alias over /api/macos/{config,profile,persona,focus/*}
  app.get('/api/settings', (_req, res) => {
    res.json(buildSettingsSnapshot());
  });

  const handleSettingsUpdate = (req: express.Request, res: express.Response) => {
    const body = (req.body ?? {}) as {
      calibrated?: unknown;
      mode?: unknown;
      active_mode?: unknown;
      default_code_editor?: unknown;
      default_editor?: unknown;
      focus_enabled?: unknown;
      enabled?: unknown;
      source?: unknown;
    };
    const source = body.source === 'voice' ? 'voice' : 'settings';

    if (typeof body.calibrated === 'boolean') {
      writeMayraConfig({ calibrated: body.calibrated });
    }

    const rawMode =
      typeof body.mode === 'string'
        ? body.mode
        : typeof body.active_mode === 'string'
          ? body.active_mode
          : undefined;
    if (rawMode !== undefined) {
      const resolved = resolveModeAlias(rawMode);
      if (!resolved) {
        res.status(400).json({
          ok: false,
          error: 'Unsupported mode. Use "normal" (Normal / Boss) or "gf".',
        });
        return;
      }
      personaStore.saveMode(resolved, source);
      const locked = focusGuard.getHardLockState().locked;
      directArrange.broadcast({ event: 'persona_update', ...personaStore.getStatus(locked) });
    }

    const rawEditor =
      typeof body.default_code_editor === 'string'
        ? body.default_code_editor
        : typeof body.default_editor === 'string'
          ? body.default_editor
          : undefined;
    if (rawEditor !== undefined) {
      const normalized = rawEditor.toLowerCase().includes('anti')
        ? 'Antigravity IDE'
        : 'Visual Studio Code';
      profileStore.saveProfile({ default_code_editor: normalized });
    }

    const focusToggle =
      typeof body.focus_enabled === 'boolean'
        ? body.focus_enabled
        : typeof body.enabled === 'boolean'
          ? body.enabled
          : undefined;
    if (focusToggle !== undefined) {
      const toggleRes = focusGuard.toggle(focusToggle, source === 'voice' ? 'voice' : 'hud');
      if (toggleRes.errorCode === 'FOCUS_LOCKED') {
        res.status(423).json({ ...toggleRes, settings: buildSettingsSnapshot() });
        return;
      }
    }

    res.json(buildSettingsSnapshot());
  };

  app.post('/api/settings', handleSettingsUpdate);
  app.put('/api/settings', handleSettingsUpdate);
  app.patch('/api/settings', handleSettingsUpdate);

  // JSON 404 guard for any unknown /api/* path ahead of Vite / SPA HTML fallback
  app.all('/api/*', (req, res) => {
    res.status(404).json({
      ok: false,
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
      knownPrefixes: [
        '/api/settings',
        '/api/macos/config',
        '/api/macos/profile',
        '/api/macos/persona',
        '/api/macos/focus/*',
        '/api/macos/memory/*',
        '/api/macos/editor/*',
        '/api/macos/shopper/*',
        '/api/macos/screen/*',
      ],
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrOption =
      process.env.DISABLE_HMR === 'true'
        ? false
        : { port: 24678 + Math.max(0, PORT - 3000) };
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrOption,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = process.env.MYRAA_DIST_DIR
      ? path.resolve(process.env.MYRAA_DIST_DIR)
      : path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    const wsInfo = directArrange.getWsUrl();
    const screenWsInfo = directArrange.getScreenWsUrl();
    console.log(`Myraa voice server listening on http://localhost:${PORT}`);
    console.log(
      `Arrange event stream: SSE /api/macos/files/arrange-stream${wsInfo ? ` · WS ${wsInfo}` : ''}${screenWsInfo ? ` · Screen WS ${screenWsInfo}` : ''}`
    );
  });

  const handleShutdown = () => {
    focusGuard.stop();
    shopper.close();
    screenShare.stopShare();
    directArrange.close();
  };
  process.once('SIGTERM', handleShutdown);
  process.once('SIGINT', handleShutdown);
}

startServer().catch((err) => {
  console.error('Failed to start Myraa server:', err);
  process.exit(1);
});
