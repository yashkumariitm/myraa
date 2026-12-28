import {
  computeRmsEnergy,
  downsampleTo16kHz,
  float32ToPcm16,
  INPUT_SAMPLE_RATE,
  int16ToBase64,
} from './pcmUtils';

export interface AudioStreamerCallbacks {
  onAudioChunk: (base64Pcm16: string, energy: number) => void;
}

export const SIDECAR_BASE_URL = 'http://127.0.0.1:8766';

export interface SidecarMicStatus {
  reachable: boolean;
  hasInputDevice: boolean | null;
  inputDevices: string[];
  nativeCaptureAvailable?: boolean;
  capturing?: boolean;
  error?: string;
}

export type MicErrorCode =
  | 'WKWEBVIEW_MIC_UNAVAILABLE'
  | 'WKWEBVIEW_SECURITY_ERROR'
  | 'MIC_PERMISSION_DENIED'
  | 'MIC_NOT_FOUND'
  | 'MIC_IN_USE'
  | 'MIC_UNKNOWN';

const INSECURE_OP_RE = /operation is insecure|insecure context|secure origin|securityerror/i;

export function classifyMicError(err: unknown): MicErrorCode {
  if (err instanceof MicrophoneAccessError) {
    return err.code;
  }
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : String(err || '');

  if (name === 'SecurityError' || INSECURE_OP_RE.test(message)) {
    return 'WKWEBVIEW_SECURITY_ERROR';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'MIC_PERMISSION_DENIED';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'MIC_NOT_FOUND';
  }
  if (name === 'NotReadableError') {
    return 'MIC_IN_USE';
  }
  return 'MIC_UNKNOWN';
}

export class MicrophoneAccessError extends Error {
  readonly code: MicErrorCode;
  readonly sidecar: SidecarMicStatus;

  constructor(message: string, code: MicErrorCode, sidecar: SidecarMicStatus) {
    super(message);
    this.name = 'MicrophoneAccessError';
    this.code = code;
    this.sidecar = sidecar;
  }
}

export function isBundledTauriOrigin(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  return (
    window.location.protocol === 'tauri:' ||
    window.location.protocol === 'file:' ||
    window.location.hostname === 'tauri.localhost'
  );
}

export function isTauriWKWebView(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  if ('__TAURI_INTERNALS__' in win || '__TAURI__' in win || isBundledTauriOrigin()) return true;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
}

/**
 * Re-checks microphone / sidecar readiness against the local Python sidecar (127.0.0.1:8766).
 * Falls back cleanly to `/health` if an older sidecar build is running.
 */
export async function checkSidecarMicStatus(
  baseUrl: string = SIDECAR_BASE_URL,
  fetchImpl?: typeof fetch
): Promise<SidecarMicStatus> {
  const fn = fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  if (!fn) {
    return { reachable: false, hasInputDevice: null, inputDevices: [], error: 'fetch unavailable' };
  }
  const makeSignal = () =>
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(2500)
      : undefined;

  try {
    const res = await fn(`${baseUrl}/api/mic/status`, { method: 'GET', signal: makeSignal() });
    if (res.ok) {
      const data = (await res.json()) as {
        has_input_device?: boolean;
        input_devices?: string[];
        native_capture_available?: boolean;
        capturing?: boolean;
      };
      const devices = Array.isArray(data.input_devices) ? data.input_devices : [];
      return {
        reachable: true,
        hasInputDevice: typeof data.has_input_device === 'boolean' ? data.has_input_device : devices.length > 0,
        inputDevices: devices,
        nativeCaptureAvailable: Boolean(data.native_capture_available),
        capturing: Boolean(data.capturing),
      };
    }
    if (res.status === 404) {
      const h = await fn(`${baseUrl}/health`, { method: 'GET', signal: makeSignal() });
      if (h.ok) {
        return { reachable: true, hasInputDevice: null, inputDevices: [] };
      }
    }
    return {
      reachable: false,
      hasInputDevice: null,
      inputDevices: [],
      error: `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      reachable: false,
      hasInputDevice: null,
      inputDevices: [],
      error: err instanceof Error ? err.message : 'Connection refused',
    };
  }
}

export function formatMacMicrophoneGuidance(
  code: MicErrorCode,
  sidecar: SidecarMicStatus,
  inWKWebView: boolean = isTauriWKWebView()
): string {
  const sidecarNote = sidecar.reachable
    ? sidecar.hasInputDevice === true
      ? `Local sidecar (127.0.0.1:8766) is online and detects mic: ${sidecar.inputDevices[0] || 'input device ready'}.`
      : sidecar.hasInputDevice === false
        ? 'Local sidecar (127.0.0.1:8766) is online, but macOS reports no audio input device.'
        : 'Local sidecar (127.0.0.1:8766) is online.'
    : `Local sidecar (127.0.0.1:8766) is offline (${sidecar.error || 'not running'}) — launch it with "npm run sidecar:dev".`;

  if (code === 'WKWEBVIEW_SECURITY_ERROR') {
    return `macOS WKWebView blocked microphone access on this origin. Enable Myraa in System Settings → Privacy & Security → Microphone (with NSMicrophoneUsageDescription in the app bundle) and relaunch, or run the dev app on http://localhost:3001. ${sidecarNote}`;
  }
  if (code === 'MIC_PERMISSION_DENIED') {
    return `macOS blocked Microphone access. Open System Settings → Privacy & Security → Microphone, enable Myraa, then restart. ${sidecarNote}`;
  }
  if (code === 'MIC_NOT_FOUND') {
    return `No microphone detected by macOS. Check your input device in System Settings → Sound → Input. ${sidecarNote}`;
  }
  if (code === 'MIC_IN_USE') {
    return `Your microphone is busy in another app. Close the other call/recorder and tap Try again. ${sidecarNote}`;
  }
  if (inWKWebView) {
    return `WKWebView couldn't open the microphone. Enable Myraa in System Settings → Privacy & Security → Microphone (requires NSMicrophoneUsageDescription in the app bundle) and relaunch. ${sidecarNote}`;
  }
  return `Microphone capture is unavailable in this window. Check System Settings → Privacy & Security → Microphone and relaunch Myraa (or run via the Tauri macOS app). ${sidecarNote}`;
}

const WORKLET_PROCESSOR_CODE = `
class MyraaMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = [];
    this.targetSize = 512;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    for (let i = 0; i < channel.length; i++) {
      this.buffer.push(channel[i]);
    }
    if (this.buffer.length >= this.targetSize) {
      const chunk = new Float32Array(this.buffer.splice(0, this.targetSize));
      this.port.postMessage(chunk, [chunk.buffer]);
    }
    return true;
  }
}
registerProcessor('myraa-mic-processor', MyraaMicProcessor);
`;

export class AudioStreamer {
  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private workletBlobUrl: string | null = null;
  private sidecarCaptureActive = false;
  private sidecarPollTimer: ReturnType<typeof setInterval> | null = null;
  private sidecarPollInFlight = false;
  private sidecarSeq = 0;
  private isMuted = false;
  private currentLevel = 0;
  private active = false;

  private async tryStartSidecarNativeMic(
    callbacks: AudioStreamerCallbacks,
    opts?: { retries?: number; delayMs?: number }
  ): Promise<boolean> {
    if (typeof fetch !== 'function') return false;
    const maxAttempts = Math.max(1, opts?.retries ?? 4);
    const delayMs = opts?.delayMs ?? 350;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const makeSignal = () =>
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(3000)
            : undefined;
        const res = await fetch(`${SIDECAR_BASE_URL}/api/mic/capture/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          signal: makeSignal(),
        });
        if (!res.ok) {
          // 503 means sidecar responded cleanly but native capture is unavailable/denied — don't spin
          if (res.status >= 400 && res.status < 600) return false;
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as { ok?: boolean; active?: boolean; seq?: number };
        if (!data.ok || !data.active) return false;

        this.sidecarCaptureActive = true;
        this.sidecarSeq = typeof data.seq === 'number' ? data.seq : 0;
        this.active = true;
        this.sidecarPollTimer = setInterval(() => {
          if (!this.active || !this.sidecarCaptureActive || this.sidecarPollInFlight) return;
          this.sidecarPollInFlight = true;
          void (async () => {
            try {
              const pollRes = await fetch(
                `${SIDECAR_BASE_URL}/api/mic/capture/chunks?since=${this.sidecarSeq}`,
                { method: 'GET' }
              );
              if (!pollRes.ok) return;
              const payload = (await pollRes.json()) as {
                seq?: number;
                chunks?: Array<{ seq: number; pcm16: string; energy: number }>;
              };
              if (Array.isArray(payload.chunks)) {
                for (const chunk of payload.chunks) {
                  if (chunk.seq > this.sidecarSeq) {
                    this.sidecarSeq = chunk.seq;
                  }
                  if (!this.active || this.isMuted) {
                    this.currentLevel *= 0.7;
                    continue;
                  }
                  this.currentLevel = this.currentLevel * 0.45 + chunk.energy * 0.55;
                  callbacks.onAudioChunk(chunk.pcm16, this.currentLevel);
                }
              }
              if (typeof payload.seq === 'number' && payload.seq > this.sidecarSeq) {
                this.sidecarSeq = payload.seq;
              }
            } catch {
              // tolerate transient poll errors without dropping session
            } finally {
              this.sidecarPollInFlight = false;
            }
          })();
        }, 45);
        return true;
      } catch {
        // Frozen sidecar binary may still be unpacking on cold launch; wait briefly and retry
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    }
    return false;
  }

  async startSidecarFallback(callbacks: AudioStreamerCallbacks): Promise<boolean> {
    if (this.active) return this.sidecarCaptureActive;
    return this.tryStartSidecarNativeMic(callbacks, { retries: 4, delayMs: 350 });
  }

  isUsingSidecarFallback(): boolean {
    return this.sidecarCaptureActive;
  }

  async start(callbacks: AudioStreamerCallbacks): Promise<void> {
    if (this.active) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (await this.tryStartSidecarNativeMic(callbacks)) {
        return;
      }
      const sidecar = await checkSidecarMicStatus();
      throw new MicrophoneAccessError(
        formatMacMicrophoneGuidance('WKWEBVIEW_MIC_UNAVAILABLE', sidecar),
        'WKWEBVIEW_MIC_UNAVAILABLE',
        sidecar
      );
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: INPUT_SAMPLE_RATE,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const code = classifyMicError(err);
      // When bundled WKWebView blocks getUserMedia (SecurityError / operation is insecure / unavailable),
      // transparently fall back to native 16kHz PCM16 capture on the local Python sidecar (127.0.0.1:8766).
      if (
        code === 'WKWEBVIEW_SECURITY_ERROR' ||
        code === 'WKWEBVIEW_MIC_UNAVAILABLE' ||
        (code === 'MIC_PERMISSION_DENIED' && isTauriWKWebView())
      ) {
        if (await this.tryStartSidecarNativeMic(callbacks)) {
          return;
        }
      }
      const sidecar = await checkSidecarMicStatus();
      throw new MicrophoneAccessError(
        formatMacMicrophoneGuidance(code, sidecar),
        code,
        sidecar
      );
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ sampleRate: INPUT_SAMPLE_RATE });
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;

    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    source.connect(analyser);

    const handleFloatSamples = (rawSamples: Float32Array) => {
      if (!this.active) return;
      if (this.isMuted) {
        this.currentLevel *= 0.7;
        return;
      }
      const resampled = downsampleTo16kHz(rawSamples, ctx.sampleRate);
      const energy = computeRmsEnergy(resampled);
      this.currentLevel = this.currentLevel * 0.45 + energy * 0.55;
      const pcm16 = float32ToPcm16(resampled);
      const base64 = int16ToBase64(pcm16);
      callbacks.onAudioChunk(base64, this.currentLevel);
    };

    let usedWorklet = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
        this.workletBlobUrl = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(this.workletBlobUrl);
        const worklet = new AudioWorkletNode(ctx, 'myraa-mic-processor');
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          handleFloatSamples(event.data);
        };
        analyser.connect(worklet);
        worklet.connect(silentGain);
        silentGain.connect(ctx.destination);
        this.workletNode = worklet;
        usedWorklet = true;
      } catch {
        usedWorklet = false;
      }
    }

    if (!usedWorklet) {
      const processor = ctx.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = (event) => {
        const inputData = event.inputBuffer.getChannelData(0);
        handleFloatSamples(new Float32Array(inputData));
      };
      analyser.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);
      this.scriptNode = processor;
    }

    this.audioContext = ctx;
    this.mediaStream = stream;
    this.sourceNode = source;
    this.analyser = analyser;
    this.muteGain = silentGain;
    this.active = true;
  }

  setMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (muted) {
      this.currentLevel = 0;
    }
  }

  getInputLevel(): number {
    return this.isMuted ? 0 : this.currentLevel;
  }

  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser || this.isMuted || !this.active) {
      target.fill(0);
      return false;
    }
    this.analyser.getByteFrequencyData(target);
    return true;
  }

  stop() {
    this.active = false;
    this.currentLevel = 0;
    this.isMuted = false;

    if (this.sidecarPollTimer !== null) {
      clearInterval(this.sidecarPollTimer);
      this.sidecarPollTimer = null;
    }
    this.sidecarPollInFlight = false;
    if (this.sidecarCaptureActive) {
      this.sidecarCaptureActive = false;
      this.sidecarSeq = 0;
      if (typeof fetch === 'function') {
        void fetch(`${SIDECAR_BASE_URL}/api/mic/capture/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }).catch(() => {});
      }
    }

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null;
      this.scriptNode.disconnect();
      this.scriptNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.muteGain) {
      this.muteGain.disconnect();
      this.muteGain = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
  }
}
