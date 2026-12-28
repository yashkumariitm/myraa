import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const SECRETS_FILE_PATH = path.join(os.homedir(), '.mayra', 'secrets.json');

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
export const DEFAULT_GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';

export interface LocalSecrets {
  geminiApiKey?: string;
  groqApiKey?: string;
  groqModel?: string;
  groqVisionModel?: string;
  updatedAt?: string;
}

export interface ApiKeyStatus {
  configured: boolean;
  source: 'secrets' | 'env' | 'none';
  masked: string | null;
}

export interface GroqKeyStatus extends ApiKeyStatus {
  model: string;
  defaultModel: string;
  visionModel: string;
  defaultVisionModel: string;
}

export interface BatteryStats {
  percent: number | null;
  charging: boolean;
  source: 'battery' | 'ac' | 'unknown';
  timeRemaining: string | null;
}

export interface VolumeStats {
  level: number | null;
  muted: boolean;
  adjustable: boolean;
}

export interface SystemStats {
  cpuPercent: number;
  ram: {
    usedGb: number;
    totalGb: number;
    percent: number;
  };
  battery: BatteryStats;
  volume: VolumeStats;
  timestamp: string;
}

export function normalizeApiKey(raw?: string | null): string | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed === 'MY_GEMINI_API_KEY') return undefined;
  return trimmed;
}

export function maskApiKey(key?: string | null): string | null {
  const clean = normalizeApiKey(key);
  if (!clean) return null;
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function readLocalSecrets(filePath: string = SECRETS_FILE_PATH): LocalSecrets {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as LocalSecrets;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeLocalApiKey(key: string, filePath: string = SECRETS_FILE_PATH): ApiKeyStatus {
  const clean = normalizeApiKey(key);
  if (!clean || clean.length < 10) {
    throw new Error('Enter a valid Gemini API key (at least 10 characters).');
  }
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const current = readLocalSecrets(filePath);
  const next: LocalSecrets = {
    ...current,
    geminiApiKey: clean,
    updatedAt: new Date().toISOString(),
  };
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore fs chmod restrictions
  }
  return {
    configured: true,
    source: 'secrets',
    masked: maskApiKey(clean),
  };
}

export function clearLocalApiKey(filePath: string = SECRETS_FILE_PATH): void {
  const current = readLocalSecrets(filePath);
  if (!current.geminiApiKey) return;
  const next: LocalSecrets = { ...current, updatedAt: new Date().toISOString() };
  delete next.geminiApiKey;
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore
  }
}

export function getApiKeyStatus(envKey?: string, filePath: string = SECRETS_FILE_PATH): ApiKeyStatus {
  const saved = normalizeApiKey(readLocalSecrets(filePath).geminiApiKey);
  if (saved) {
    return { configured: true, source: 'secrets', masked: maskApiKey(saved) };
  }
  const envClean = normalizeApiKey(envKey);
  if (envClean) {
    return { configured: true, source: 'env', masked: maskApiKey(envClean) };
  }
  return { configured: false, source: 'none', masked: null };
}

export function normalizeGroqKey(raw?: string | null): string | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed === 'MY_GROQ_API_KEY') return undefined;
  return trimmed;
}

export function writeLocalGroqConfig(
  opts: { apiKey?: string; model?: string; visionModel?: string },
  filePath: string = SECRETS_FILE_PATH
): GroqKeyStatus {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const current = readLocalSecrets(filePath);
  const next: LocalSecrets = { ...current, updatedAt: new Date().toISOString() };

  if (opts.apiKey !== undefined) {
    const clean = normalizeGroqKey(opts.apiKey);
    if (!clean || clean.length < 10) {
      throw new Error('Enter a valid Groq API key (at least 10 characters, usually starts with gsk_).');
    }
    next.groqApiKey = clean;
  }
  if (typeof opts.model === 'string' && opts.model.trim()) {
    next.groqModel = opts.model.trim();
  } else if (!next.groqModel) {
    next.groqModel = DEFAULT_GROQ_MODEL;
  }
  if (typeof opts.visionModel === 'string' && opts.visionModel.trim()) {
    next.groqVisionModel = opts.visionModel.trim();
  } else if (!next.groqVisionModel) {
    next.groqVisionModel = DEFAULT_GROQ_VISION_MODEL;
  }

  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore
  }
  return getGroqKeyStatus(
    process.env.GROQ_API_KEY,
    process.env.GROQ_MODEL,
    filePath,
    process.env.GROQ_VISION_MODEL
  );
}

export function clearLocalGroqKey(filePath: string = SECRETS_FILE_PATH): void {
  const current = readLocalSecrets(filePath);
  if (!current.groqApiKey) return;
  const next: LocalSecrets = { ...current, updatedAt: new Date().toISOString() };
  delete next.groqApiKey;
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore
  }
}

export function getGroqKeyStatus(
  envKey?: string,
  envModel?: string,
  filePath: string = SECRETS_FILE_PATH,
  envVisionModel?: string
): GroqKeyStatus {
  const secrets = readLocalSecrets(filePath);
  const model = (secrets.groqModel || envModel || DEFAULT_GROQ_MODEL).trim() || DEFAULT_GROQ_MODEL;
  const visionModel =
    (secrets.groqVisionModel || envVisionModel || DEFAULT_GROQ_VISION_MODEL).trim() ||
    DEFAULT_GROQ_VISION_MODEL;
  const saved = normalizeGroqKey(secrets.groqApiKey);
  if (saved) {
    return {
      configured: true,
      source: 'secrets',
      masked: maskApiKey(saved),
      model,
      defaultModel: DEFAULT_GROQ_MODEL,
      visionModel,
      defaultVisionModel: DEFAULT_GROQ_VISION_MODEL,
    };
  }
  const envClean = normalizeGroqKey(envKey);
  if (envClean) {
    return {
      configured: true,
      source: 'env',
      masked: maskApiKey(envClean),
      model,
      defaultModel: DEFAULT_GROQ_MODEL,
      visionModel,
      defaultVisionModel: DEFAULT_GROQ_VISION_MODEL,
    };
  }
  return {
    configured: false,
    source: 'none',
    masked: null,
    model,
    defaultModel: DEFAULT_GROQ_MODEL,
    visionModel,
    defaultVisionModel: DEFAULT_GROQ_VISION_MODEL,
  };
}

export function parsePmsetBattery(raw: string): BatteryStats {
  const source: BatteryStats['source'] = /AC Power/i.test(raw)
    ? 'ac'
    : /Battery Power/i.test(raw)
      ? 'battery'
      : 'unknown';
  const pctMatch = raw.match(/(\d{1,3})%/);
  const percent = pctMatch ? Math.min(100, Math.max(0, Number(pctMatch[1]))) : null;
  const charging = /\bcharging\b/i.test(raw) && !/\bdischarging\b/i.test(raw);
  const remMatch = raw.match(/(\d+:\d+)\s+remaining/i);
  return {
    percent,
    charging: charging || (source === 'ac' && /charged/i.test(raw)),
    source,
    timeRemaining: remMatch ? remMatch[1] : null,
  };
}

export function parseOsascriptVolume(raw: string): VolumeStats {
  const volMatch = raw.match(/output volume:\s*([^,]+)/i);
  const muteMatch = raw.match(/output muted:\s*([^,\n]+)/i);
  const rawVol = volMatch?.[1]?.trim().toLowerCase() ?? '';
  const rawMute = muteMatch?.[1]?.trim().toLowerCase() ?? '';
  const levelNum = /^\d+(\.\d+)?$/.test(rawVol) ? Math.min(100, Math.max(0, Math.round(Number(rawVol)))) : null;
  return {
    level: levelNum,
    muted: rawMute === 'true',
    adjustable: levelNum !== null,
  };
}

export function parseVmStatUsedBytes(vmStatRaw: string, totalBytes: number): number | null {
  const pageSizeMatch = vmStatRaw.match(/page size of (\d+) bytes/i);
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096;
  const readPages = (label: string): number => {
    const re = new RegExp(`${label}:\\s*(\\d+)`, 'i');
    const m = vmStatRaw.match(re);
    return m ? Number(m[1]) : 0;
  };
  const active = readPages('Pages active');
  const wired = readPages('Pages wired down');
  const compressed = readPages('Pages occupied by compressor');
  if (active + wired + compressed <= 0) return null;
  return Math.min(totalBytes, (active + wired + compressed) * pageSize);
}

let prevCpuTotals: { idle: number; total: number } | null = null;

export function sampleCpuPercent(): number {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  if (!prevCpuTotals || total <= prevCpuTotals.total) {
    prevCpuTotals = { idle, total };
    // First sample fallback from 1m load average normalized by core count
    const load = os.loadavg()[0] || 0;
    return Math.min(100, Math.max(0, Math.round((load / Math.max(1, cpus.length)) * 100)));
  }
  const idleDiff = idle - prevCpuTotals.idle;
  const totalDiff = total - prevCpuTotals.total;
  prevCpuTotals = { idle, total };
  return Math.min(100, Math.max(0, Math.round((1 - idleDiff / totalDiff) * 100)));
}

export async function collectSystemStats(): Promise<SystemStats> {
  const cpuPercent = sampleCpuPercent();
  const totalBytes = os.totalmem();
  let usedBytes = Math.max(0, totalBytes - os.freemem());
  let battery: BatteryStats = { percent: null, charging: false, source: 'unknown', timeRemaining: null };
  let volume: VolumeStats = { level: null, muted: false, adjustable: false };

  if (process.platform === 'darwin') {
    const [vmRes, battRes, volRes] = await Promise.allSettled([
      execFileAsync('/usr/bin/vm_stat', [], { timeout: 2000 }),
      execFileAsync('/usr/bin/pmset', ['-g', 'batt'], { timeout: 2000 }),
      execFileAsync('/usr/bin/osascript', ['-e', 'get volume settings'], { timeout: 2000 }),
    ]);
    if (vmRes.status === 'fulfilled') {
      const parsedUsed = parseVmStatUsedBytes(vmRes.value.stdout, totalBytes);
      if (parsedUsed !== null) usedBytes = parsedUsed;
    }
    if (battRes.status === 'fulfilled') {
      battery = parsePmsetBattery(battRes.value.stdout);
    }
    if (volRes.status === 'fulfilled') {
      volume = parseOsascriptVolume(volRes.value.stdout);
    }
  }

  const gb = 1024 ** 3;
  const usedGb = Number((usedBytes / gb).toFixed(1));
  const totalGb = Number((totalBytes / gb).toFixed(1));
  const ramPct = totalBytes > 0 ? Math.min(100, Math.max(0, Math.round((usedBytes / totalBytes) * 100))) : 0;

  return {
    cpuPercent,
    ram: { usedGb, totalGb, percent: ramPct },
    battery,
    volume,
    timestamp: new Date().toISOString(),
  };
}

export async function setMacSystemVolume(opts: {
  level?: number;
  muted?: boolean;
}): Promise<{ ok: boolean; volume: VolumeStats; error?: string }> {
  if (process.platform !== 'darwin') {
    return { ok: false, volume: { level: null, muted: false, adjustable: false }, error: 'macOS only' };
  }
  const cmds: string[] = [];
  if (typeof opts.level === 'number' && Number.isFinite(opts.level)) {
    const clamped = Math.min(100, Math.max(0, Math.round(opts.level)));
    cmds.push(`set volume output volume ${clamped}`);
  }
  if (typeof opts.muted === 'boolean') {
    cmds.push(`set volume ${opts.muted ? 'with' : 'without'} output muted`);
  }
  if (cmds.length === 0) {
    const stats = await collectSystemStats();
    return { ok: true, volume: stats.volume };
  }
  try {
    for (const script of cmds) {
      await execFileAsync('/usr/bin/osascript', ['-e', script], { timeout: 2500 });
    }
    const { stdout } = await execFileAsync('/usr/bin/osascript', ['-e', 'get volume settings'], {
      timeout: 2000,
    });
    return { ok: true, volume: parseOsascriptVolume(stdout) };
  } catch (err) {
    return {
      ok: false,
      volume: { level: null, muted: false, adjustable: false },
      error: err instanceof Error ? err.message : 'Could not update macOS system volume.',
    };
  }
}
