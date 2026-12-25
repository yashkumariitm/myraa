/**
 * Centralized Single-Voice-Channel Bus for Myraa (`MayraVoiceBus`).
 *
 * Guarantees ONLY ONE voice plays at a time across:
 *   - Gemini Live PCM stream (`owner: "live"`)
 *   - AvatarNarrator <audio> / TTS (`owner: "narrator" | "focus_guard" | "yt_guard" | "calibration"`)
 *   - Browser `window.speechSynthesis`
 *   - Stray DOM `<audio>` elements
 *   - Backend OS `say` / TTS subprocesses (via `/api/macos/narration/stop`)
 *
 * Every utterance receives a unique `utteranceId`. Any stale chunk, callback,
 * or analyser frame whose `(owner, utteranceId)` no longer matches the active
 * claim is ignored so two voices can NEVER overlap or fight over lip-sync.
 */

export type VoiceOwner =
  | 'live'
  | 'narrator'
  | 'focus_guard'
  | 'yt_guard'
  | 'calibration'
  | string;

export interface VoiceLease {
  owner: VoiceOwner;
  utteranceId: string;
}

type ChannelStopper = (nextOwner: VoiceOwner | null, nextUtteranceId: string | null) => void;

export class MayraVoiceBus {
  private activeOwner: VoiceOwner | null = null;
  private activeUtteranceId: string | null = null;
  private counter = 0;
  private stoppers = new Map<VoiceOwner, ChannelStopper>();
  private notifyBackendStop?: (utteranceId: string | null) => void;

  constructor(opts?: { notifyBackendStop?: (utteranceId: string | null) => void }) {
    this.notifyBackendStop = opts?.notifyBackendStop;
  }

  registerStopper(owner: VoiceOwner, stopper: ChannelStopper): () => void {
    this.stoppers.set(owner, stopper);
    return () => {
      if (this.stoppers.get(owner) === stopper) {
        this.stoppers.delete(owner);
      }
    };
  }

  getActive(): VoiceLease | null {
    if (!this.activeOwner || !this.activeUtteranceId) return null;
    return { owner: this.activeOwner, utteranceId: this.activeUtteranceId };
  }

  isActive(owner: VoiceOwner, utteranceId: string | null | undefined): boolean {
    return (
      Boolean(utteranceId) &&
      this.activeOwner === owner &&
      this.activeUtteranceId === utteranceId
    );
  }

  isOwnerActive(owner: VoiceOwner): boolean {
    return this.activeOwner === owner && Boolean(this.activeUtteranceId);
  }

  private createUtteranceId(owner: VoiceOwner): string {
    this.counter += 1;
    const rand = Math.random().toString(36).slice(2, 7);
    return `utt_${owner}_${this.counter}_${rand}`;
  }

  private haltBrowserSpeechAndAudio(skipOwnerAudioEl?: HTMLAudioElement | null) {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore speechSynthesis errors
      }
    }
    if (typeof document !== 'undefined') {
      try {
        const audioEls = document.querySelectorAll('audio');
        audioEls.forEach((el) => {
          if (skipOwnerAudioEl && el === skipOwnerAudioEl) return;
          try {
            el.pause();
            el.currentTime = 0;
          } catch {
            // ignore detached audio element
          }
        });
      } catch {
        // ignore DOM errors in non-browser tests
      }
    }
  }

  /**
   * Claims exclusive voice output for `owner`. Immediately stops any previously
   * active channel, browser speechSynthesis, stray <audio> tags, and backend TTS.
   */
  claim(
    owner: VoiceOwner,
    opts?: {
      utteranceId?: string;
      keepAudioElement?: HTMLAudioElement | null;
      skipBackendStop?: boolean;
    }
  ): VoiceLease {
    const nextUtteranceId = opts?.utteranceId?.trim() || this.createUtteranceId(owner);
    const prevOwner = this.activeOwner;
    const prevUtteranceId = this.activeUtteranceId;

    // Update active claim first so in-flight callbacks from previous owner fail `isActive()` immediately
    this.activeOwner = owner;
    this.activeUtteranceId = nextUtteranceId;

    // Stop all OTHER registered channels (and self if replacing an older utterance from same owner)
    for (const [registeredOwner, stopper] of this.stoppers.entries()) {
      if (registeredOwner === owner && prevOwner !== owner) continue;
      if (registeredOwner === owner && prevUtteranceId === nextUtteranceId) continue;
      try {
        stopper(owner, nextUtteranceId);
      } catch {
        // isolate channel stop failures
      }
    }

    this.haltBrowserSpeechAndAudio(opts?.keepAudioElement ?? null);

    if (
      !opts?.skipBackendStop &&
      prevUtteranceId &&
      prevUtteranceId !== nextUtteranceId &&
      this.notifyBackendStop
    ) {
      this.notifyBackendStop(prevUtteranceId);
    }

    return { owner, utteranceId: nextUtteranceId };
  }

  release(owner: VoiceOwner, utteranceId: string) {
    if (this.activeOwner === owner && this.activeUtteranceId === utteranceId) {
      this.activeOwner = null;
      this.activeUtteranceId = null;
    }
  }

  stopAll(notifyBackend = true) {
    const prevUtteranceId = this.activeUtteranceId;
    this.activeOwner = null;
    this.activeUtteranceId = null;

    for (const stopper of this.stoppers.values()) {
      try {
        stopper(null, null);
      } catch {
        // isolate channel stop failures
      }
    }

    this.haltBrowserSpeechAndAudio(null);

    if (notifyBackend && this.notifyBackendStop) {
      this.notifyBackendStop(prevUtteranceId);
    }
  }
}

export const mayraVoiceBus = new MayraVoiceBus({
  notifyBackendStop: (utteranceId) => {
    if (typeof fetch !== 'function') return;
    void fetch('/api/macos/narration/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ narration_id: utteranceId, utterance_id: utteranceId }),
    }).catch(() => {});
  },
});
