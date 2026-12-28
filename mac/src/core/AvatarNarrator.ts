import type { VoiceOptionId } from '../shared/myraaConfig';
import { mayraVoiceBus, type VoiceOwner } from './MayraVoiceBus';
import {
  chunkTextForNarration,
  computeVisemeFromFrequencyBins,
  textCharToViseme,
  type AvatarStatePayload,
  type AvatarViseme,
} from '../shared/narrationUtils';

export interface WindowAvatarAPI {
  setState: (payload: AvatarStatePayload) => void;
  getState?: () => AvatarStatePayload;
  attachAudioElement?: (audioEl: HTMLAudioElement) => void;
  stop?: () => void;
}

declare global {
  interface Window {
    avatarAPI?: WindowAvatarAPI;
  }
}

export interface TtsChunkResponse {
  ok: boolean;
  audioBase64?: string;
  mimeType?: string;
  durationMs?: number;
  engine?: string;
  interrupted?: boolean;
  fallbackToCaptions?: boolean;
  error?: string;
}

export interface NarrationSnapshot {
  isNarrating: boolean;
  stopRequested: boolean;
  narrationId: string | null;
  title: string | null;
  viseme: AvatarViseme;
  mouthOpen: number;
  currentText: string;
  chunkIndex: number;
  totalChunks: number;
  error: string | null;
}

export interface AvatarNarratorDependencies {
  fetchTtsChunk?: (
    text: string,
    voice: VoiceOptionId,
    narrationId: string,
    signal: AbortSignal,
    profile?: 'normal' | 'calibration',
    mode?: 'normal' | 'gf'
  ) => Promise<TtsChunkResponse>;
  notifyServerStop?: (narrationId: string | null) => Promise<void>;
  playChunkAudio?: (
    audioBase64: string,
    mimeType: string,
    chunkText: string,
    chunkIndex: number,
    totalChunks: number,
    signal: AbortSignal
  ) => Promise<void>;
}

type NarrationListener = (snapshot: NarrationSnapshot) => void;

function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(base64, 'base64'));
}

async function defaultFetchTtsChunk(
  text: string,
  voice: VoiceOptionId,
  narrationId: string,
  signal: AbortSignal,
  profile: 'normal' | 'calibration' = 'normal',
  mode?: 'normal' | 'gf'
): Promise<TtsChunkResponse> {
  const res = await fetch('/api/macos/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      voice,
      profile,
      mode,
      narration_id: narrationId,
      utterance_id: narrationId,
      voice_owner: mayraVoiceBus.getActive()?.owner ?? 'narrator',
    }),
    signal,
  });
  return (await res.json()) as TtsChunkResponse;
}

async function defaultNotifyServerStop(narrationId: string | null): Promise<void> {
  if (typeof fetch !== 'function') return;
  try {
    await fetch('/api/macos/narration/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ narration_id: narrationId }),
    });
  } catch {
    // Ignore network race on stop
  }
}

export class AvatarNarrator {
  private snapshot: NarrationSnapshot = {
    isNarrating: false,
    stopRequested: false,
    narrationId: null,
    title: null,
    viseme: 'sil',
    mouthOpen: 0,
    currentText: '',
    chunkIndex: 0,
    totalChunks: 0,
    error: null,
  };

  private listeners = new Set<NarrationListener>();
  private audioElement: HTMLAudioElement | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private connectedElements = new WeakSet<HTMLAudioElement>();
  private externalAvatarApi: WindowAvatarAPI | null = null;
  private activeAbortController: AbortController | null = null;
  private activeBlobUrl: string | null = null;
  private visemeRafId: number | null = null;
  private isMuted = false;
  private runToken = 0;
  private activeVoiceOwner: VoiceOwner | null = null;
  private activeUtteranceId: string | null = null;
  private deps: AvatarNarratorDependencies;

  constructor(deps: AvatarNarratorDependencies = {}) {
    this.deps = deps;
    this.installWindowAvatarBridge();
    // Register with the centralized single-voice bus so any new speaker stops this narrator cleanly
    mayraVoiceBus.registerStopper('narrator', (_nextOwner, nextUtteranceId) => {
      if (nextUtteranceId && nextUtteranceId === this.activeUtteranceId) return;
      this.stopInternal(false);
    });
  }

  private installWindowAvatarBridge() {
    if (typeof window === 'undefined') return;

    const existing = window.avatarAPI;
    if (existing && !(existing as { __myraaInternal?: boolean }).__myraaInternal) {
      this.externalAvatarApi = existing;
    }

    const bridge: WindowAvatarAPI & { __myraaInternal?: boolean } = {
      __myraaInternal: true,
      setState: (payload: AvatarStatePayload) => {
        this.externalAvatarApi?.setState?.(payload);
        const nextViseme = payload.viseme ?? this.snapshot.viseme;
        this.commit({
          viseme: nextViseme,
          mouthOpen:
            payload.mouthOpen ??
            (payload.viseme !== undefined
              ? payload.state === 'speaking' && payload.viseme !== 'sil'
                ? 0.45
                : 0
              : this.snapshot.mouthOpen),
          currentText: payload.text,
          ...(typeof payload.chunkIndex === 'number' ? { chunkIndex: payload.chunkIndex } : {}),
          ...(typeof payload.totalChunks === 'number' ? { totalChunks: payload.totalChunks } : {}),
        });
      },
      getState: () => ({
        state: this.snapshot.isNarrating ? 'speaking' : 'idle',
        viseme: this.snapshot.viseme,
        text: this.snapshot.currentText,
        mouthOpen: this.snapshot.mouthOpen,
        chunkIndex: this.snapshot.chunkIndex,
        totalChunks: this.snapshot.totalChunks,
      }),
      attachAudioElement: (el: HTMLAudioElement) => {
        this.attachAudioElement(el);
      },
      stop: () => {
        this.stop();
      },
    };

    window.avatarAPI = bridge;
  }

  getSnapshot(): NarrationSnapshot {
    return this.snapshot;
  }

  subscribe(listener: NarrationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private commit(patch: Partial<NarrationSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private emitAvatarState(payload: AvatarStatePayload) {
    if (typeof window !== 'undefined' && window.avatarAPI) {
      window.avatarAPI.setState(payload);
    } else {
      this.commit({
        viseme: payload.viseme,
        mouthOpen: payload.mouthOpen ?? 0,
        currentText: payload.text,
      });
    }
  }

  /**
   * Binds the overlay's <audio> element so TTS audio chunks play through it
   * and connects a Web Audio AnalyserNode for 60fps real-time viseme lip-sync.
   */
  attachAudioElement(audioEl: HTMLAudioElement | null) {
    this.audioElement = audioEl;
    if (!audioEl) return;

    audioEl.muted = this.isMuted;
    audioEl.preload = 'auto';
    this.externalAvatarApi?.attachAudioElement?.(audioEl);
  }

  private ensureAudioGraph(audioEl: HTMLAudioElement) {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.audioContext) {
      this.audioContext = new AudioCtx();
    }
    if (this.audioContext.state === 'suspended') {
      void this.audioContext.resume().catch(() => {});
    }

    if (!this.analyser) {
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.62;
      analyser.connect(this.audioContext.destination);
      this.analyser = analyser;
    }

    if (!this.connectedElements.has(audioEl)) {
      try {
        const mediaSource = this.audioContext.createMediaElementSource(audioEl);
        mediaSource.connect(this.analyser);
        this.connectedElements.add(audioEl);
      } catch {
        // Element may already be bound by external host overlay
      }
    }
  }

  setMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.audioElement) {
      this.audioElement.muted = muted;
    }
  }

  /**
   * Updates avatar lip-sync state from LiveSession's real-time PCM voice stream when not reading a document.
   * Guarded by `mayraVoiceBus` so only the active voice owner drives lip-sync visuals.
   */
  syncFromLiveVoiceBins(freqBins: Uint8Array, isSpeaking: boolean) {
    if (this.snapshot.isNarrating) return;
    if (mayraVoiceBus.getActive() && !mayraVoiceBus.isOwnerActive('live')) return;
    if (!isSpeaking) {
      if (this.snapshot.viseme !== 'sil' || this.snapshot.mouthOpen !== 0) {
        this.emitAvatarState({ state: 'idle', viseme: 'sil', text: '', mouthOpen: 0 });
      }
      return;
    }
    const { viseme, mouthOpen } = computeVisemeFromFrequencyBins(freqBins);
    this.emitAvatarState({ state: 'speaking', viseme, text: '', mouthOpen });
  }

  private stopInternal(notifyServer: boolean): boolean {
    const wasActive = this.snapshot.isNarrating || this.activeAbortController !== null;
    const activeId = this.activeUtteranceId ?? this.snapshot.narrationId;
    const activeOwner = this.activeVoiceOwner;
    this.runToken += 1;
    this.activeVoiceOwner = null;
    this.activeUtteranceId = null;

    if (activeOwner && activeId) {
      mayraVoiceBus.release(activeOwner, activeId);
    }

    this.commit({
      stopRequested: true,
      isNarrating: false,
      viseme: 'sil',
      mouthOpen: 0,
      currentText: '',
    });

    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }

    this.stopVisemeLoop();
    this.haltAudioElement();
    this.externalAvatarApi?.stop?.();
    this.emitAvatarState({ state: 'idle', viseme: 'sil', text: '', mouthOpen: 0 });

    if (notifyServer) {
      const notifyStop = this.deps.notifyServerStop ?? defaultNotifyServerStop;
      void notifyStop(activeId);
    }

    return wasActive;
  }

  /**
   * Immediately cancels active narration mid-sentence, halts <audio>, resets viseme to 'sil',
   * and signals the backend stop/interrupt flag.
   */
  stop(): boolean {
    return this.stopInternal(true);
  }

  private stopVisemeLoop() {
    if (this.visemeRafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.visemeRafId);
      this.visemeRafId = null;
    }
  }

  private haltAudioElement() {
    if (this.audioElement) {
      try {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;
        this.audioElement.removeAttribute('src');
        this.audioElement.load();
      } catch {
        // Ignore media reset errors in non-DOM environments
      }
    }
    if (this.activeBlobUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      URL.revokeObjectURL(this.activeBlobUrl);
      this.activeBlobUrl = null;
    }
  }

  private startVisemeLoop(
    audioEl: HTMLAudioElement,
    chunkText: string,
    chunkIndex: number,
    totalChunks: number
  ) {
    this.stopVisemeLoop();
    if (typeof window === 'undefined') return;

    const freqBins = new Uint8Array(this.analyser?.frequencyBinCount ?? 64);

    const tick = () => {
      if (!this.snapshot.isNarrating || this.snapshot.stopRequested || audioEl.paused || audioEl.ended) {
        return;
      }

      this.visemeRafId = window.requestAnimationFrame(tick);

      const duration = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : 0;
      const progress = duration > 0 ? Math.min(0.999, Math.max(0, audioEl.currentTime / duration)) : 0;
      const charIdx = Math.floor(progress * chunkText.length);
      const hintChar = chunkText[charIdx] || '';

      let viseme: AvatarViseme = 'sil';
      let mouthOpen = 0;

      if (this.analyser) {
        this.analyser.getByteFrequencyData(freqBins);
        const computed = computeVisemeFromFrequencyBins(freqBins, hintChar);
        viseme = computed.viseme;
        mouthOpen = computed.mouthOpen;
      } else {
        viseme = textCharToViseme(hintChar);
        mouthOpen = viseme === 'sil' ? 0.05 : 0.48;
      }

      this.emitAvatarState({
        state: 'speaking',
        viseme,
        text: chunkText,
        mouthOpen,
        chunkIndex,
        totalChunks,
      });
    };

    this.visemeRafId = window.requestAnimationFrame(tick);
  }

  private async defaultPlayChunkOnAudioElement(
    audioBase64: string,
    mimeType: string,
    chunkText: string,
    chunkIndex: number,
    totalChunks: number,
    signal: AbortSignal
  ): Promise<void> {
    if (signal.aborted) return;

    // Ensure an <audio> element exists (use attached overlay element or create ephemeral fallback)
    let audioEl = this.audioElement;
    if (!audioEl && typeof Audio !== 'undefined') {
      audioEl = new Audio();
      this.attachAudioElement(audioEl);
    }
    if (!audioEl) {
      // Headless environment fallback: emit speaking viseme state briefly
      const firstViseme = textCharToViseme(chunkText[0] || 'a');
      this.emitAvatarState({
        state: 'speaking',
        viseme: firstViseme,
        text: chunkText,
        mouthOpen: 0.5,
        chunkIndex,
        totalChunks,
      });
      return;
    }

    this.ensureAudioGraph(audioEl);
    audioEl.muted = this.isMuted;

    if (this.activeBlobUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      URL.revokeObjectURL(this.activeBlobUrl);
      this.activeBlobUrl = null;
    }

    const bytes = base64ToUint8Array(audioBase64);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType || 'audio/wav' });
    const blobUrl = URL.createObjectURL(blob);
    this.activeBlobUrl = blobUrl;

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.stopVisemeLoop();
        audioEl!.onended = null;
        audioEl!.onerror = null;
        signal.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        cleanup();
        this.haltAudioElement();
        resolve();
      };

      signal.addEventListener('abort', onAbort, { once: true });

      audioEl!.onended = () => {
        cleanup();
        resolve();
      };

      audioEl!.onerror = () => {
        cleanup();
        reject(new Error('Audio element failed to play narration chunk.'));
      };

      audioEl!.src = blobUrl;
      this.emitAvatarState({
        state: 'speaking',
        viseme: textCharToViseme(chunkText[0] || 'a'),
        text: chunkText,
        mouthOpen: 0.35,
        chunkIndex,
        totalChunks,
      });

      audioEl!
        .play()
        .then(() => {
          if (!signal.aborted) {
            this.startVisemeLoop(audioEl!, chunkText, chunkIndex, totalChunks);
          }
        })
        .catch((err) => {
          cleanup();
          if (signal.aborted) resolve();
          else reject(err);
        });
    });
  }

  /**
   * Speaks text or pre-chunked narration (~400-600 chars/chunk) through the attached <audio> element
   * while driving window.avatarAPI.setState({ state: 'speaking', viseme, text }) and prefetching
   * the next TTS chunk so playback has zero inter-chunk lag.
   */
  async speakWithAvatar(
    textOrChunks: string | string[],
    options: {
      voice?: VoiceOptionId;
      title?: string;
      narrationId?: string;
      profile?: 'normal' | 'calibration';
      owner?: VoiceOwner;
      mode?: 'normal' | 'gf';
    } = {}
  ): Promise<{
    ok: boolean;
    interrupted: boolean;
    chunksSpoken: number;
    totalChunks: number;
    narrationId: string;
    error?: string;
  }> {
    // Cancel any active narration before starting a new one
    if (this.snapshot.isNarrating) {
      this.stop();
    }

    const chunks = Array.isArray(textOrChunks)
      ? textOrChunks.map((c) => c.trim()).filter(Boolean)
      : chunkTextForNarration(textOrChunks, 400, 600);

    const narrationId =
      options.narrationId || `nar_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const voiceOwner: VoiceOwner = options.owner || 'narrator';
    // Claim exclusive single-voice-channel lease (kills any active Live PCM, speechSynthesis, <audio>, or OS say)
    const lease = mayraVoiceBus.claim(voiceOwner, {
      utteranceId: narrationId,
      keepAudioElement: this.audioElement,
    });
    this.activeVoiceOwner = lease.owner;
    this.activeUtteranceId = lease.utteranceId;

    if (chunks.length === 0) {
      return {
        ok: false,
        interrupted: false,
        chunksSpoken: 0,
        totalChunks: 0,
        narrationId,
        error: 'No readable text provided to speak.',
      };
    }

    const token = ++this.runToken;
    const abortCtrl = new AbortController();
    this.activeAbortController = abortCtrl;
    const voice: VoiceOptionId = options.voice || 'Aoede';
    const profile: 'normal' | 'calibration' = options.profile || 'normal';
    const mode = options.mode;

    this.commit({
      isNarrating: true,
      stopRequested: false,
      narrationId,
      title: options.title || 'Reading aloud',
      viseme: 'sil',
      mouthOpen: 0,
      currentText: chunks[0],
      chunkIndex: 0,
      totalChunks: chunks.length,
      error: null,
    });

    const fetchChunk = this.deps.fetchTtsChunk ?? defaultFetchTtsChunk;
    const playChunk =
      this.deps.playChunkAudio ?? this.defaultPlayChunkOnAudioElement.bind(this);

    let chunksSpoken = 0;
    // Start synthesizing chunk 0 immediately, and pipeline chunk i+1 while chunk i plays!
    let nextFetchPromise: Promise<TtsChunkResponse> | null = fetchChunk(
      chunks[0],
      voice,
      narrationId,
      abortCtrl.signal,
      profile,
      mode
    );

    try {
      for (let i = 0; i < chunks.length; i++) {
        if (
          abortCtrl.signal.aborted ||
          this.runToken !== token ||
          this.snapshot.stopRequested
        ) {
          return {
            ok: true,
            interrupted: true,
            chunksSpoken,
            totalChunks: chunks.length,
            narrationId,
          };
        }

        const currentPromise =
          nextFetchPromise ?? fetchChunk(chunks[i], voice, narrationId, abortCtrl.signal, profile, mode);
        // Kick off prefetch of chunk i + 1 immediately once current synthesis resolves
        const ttsRes = await currentPromise;

        if (
          abortCtrl.signal.aborted ||
          this.runToken !== token ||
          this.snapshot.stopRequested ||
          ttsRes.interrupted
        ) {
          return {
            ok: true,
            interrupted: true,
            chunksSpoken,
            totalChunks: chunks.length,
            narrationId,
          };
        }

        if (!ttsRes.ok || !ttsRes.audioBase64) {
          if (ttsRes.fallbackToCaptions) {
            // Degrade cleanly to live captions without crashing the voice loop
            this.commit({
              currentText: chunks[i],
              chunkIndex: i,
              totalChunks: chunks.length,
              error: null,
            });
            this.emitAvatarState({ state: 'speaking', viseme: 'sil', text: chunks[i], mouthOpen: 0 });
            chunksSpoken += 1;
            continue;
          }
          throw new Error(ttsRes.error || 'TTS synthesis failed for narration chunk.');
        }

        nextFetchPromise =
          i + 1 < chunks.length
            ? fetchChunk(chunks[i + 1], voice, narrationId, abortCtrl.signal, profile, mode)
            : null;
        // Prevent unhandled rejection if abort happens while nextFetchPromise is in flight
        nextFetchPromise?.catch(() => {});

        this.commit({
          currentText: chunks[i],
          chunkIndex: i,
          totalChunks: chunks.length,
        });

        await playChunk(
          ttsRes.audioBase64,
          ttsRes.mimeType || 'audio/wav',
          chunks[i],
          i,
          chunks.length,
          abortCtrl.signal
        );

        if (
          abortCtrl.signal.aborted ||
          this.runToken !== token ||
          this.snapshot.stopRequested ||
          !mayraVoiceBus.isActive(lease.owner, lease.utteranceId)
        ) {
          return {
            ok: true,
            interrupted: true,
            chunksSpoken,
            totalChunks: chunks.length,
            narrationId,
          };
        }

        chunksSpoken += 1;
      }

      return {
        ok: true,
        interrupted: false,
        chunksSpoken,
        totalChunks: chunks.length,
        narrationId,
      };
    } catch (err) {
      if (abortCtrl.signal.aborted || this.runToken !== token || this.snapshot.stopRequested) {
        return {
          ok: true,
          interrupted: true,
          chunksSpoken,
          totalChunks: chunks.length,
          narrationId,
        };
      }
      const message = err instanceof Error ? err.message : 'Narration playback failed.';
      this.commit({ error: message });
      return {
        ok: false,
        interrupted: false,
        chunksSpoken,
        totalChunks: chunks.length,
        narrationId,
        error: message,
      };
    } finally {
      mayraVoiceBus.release(lease.owner, lease.utteranceId);
      if (this.runToken === token) {
        this.activeAbortController = null;
        this.activeVoiceOwner = null;
        this.activeUtteranceId = null;
        this.stopVisemeLoop();
        this.commit({
          isNarrating: false,
          viseme: 'sil',
          mouthOpen: 0,
          currentText: '',
        });
        this.emitAvatarState({ state: 'idle', viseme: 'sil', text: '', mouthOpen: 0 });
      }
    }
  }
}
