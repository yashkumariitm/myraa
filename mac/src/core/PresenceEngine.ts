import type { ConversationMode } from '../shared/myraaConfig';

export type PresenceCueKind = 'session_started' | 'spontaneous_moment';

export interface PresenceCue {
  kind: PresenceCueKind;
  silenceSeconds: number;
  unansweredCount: number;
}

export interface PresenceEngineOptions {
  random?: () => number;
}

const SPEECH_ENERGY_THRESHOLD = 0.085;

/**
 * Pure human conversational timing engine.
 * Gives Myraa organic, non-robotic spontaneity (starting a greeting, chiming in after natural pauses)
 * while respecting quiet stretches, user speech, mute state, and backoff so she never nags.
 */
export class PresenceEngine {
  private mode: ConversationMode;
  private random: () => number;
  private connectedAt: number | null = null;
  private lastActivityAt: number = 0;
  private nextMomentAt: number | null = null;
  private greetingSent = false;
  private unansweredCount = 0;
  private quietUntil: number | null = null;
  private isAssistantSpeaking = false;
  private isUserMuted = false;

  constructor(mode: ConversationMode = 'autonomous', options: PresenceEngineOptions = {}) {
    this.mode = mode;
    this.random = options.random ?? Math.random;
  }

  setMode(mode: ConversationMode, now: number) {
    this.mode = mode;
    if (this.connectedAt === null) return;

    if (mode === 'responsive') {
      this.nextMomentAt = null;
    } else if (!this.isAssistantSpeaking && this.nextMomentAt === null) {
      this.scheduleNextMoment(now);
    }
  }

  getMode(): ConversationMode {
    return this.mode;
  }

  onSessionReady(now: number) {
    this.connectedAt = now;
    this.lastActivityAt = now;
    this.greetingSent = false;
    this.unansweredCount = 0;
    this.quietUntil = null;
    this.isAssistantSpeaking = false;

    if (this.mode === 'autonomous' || this.mode === 'balanced') {
      // Natural phone-pickup greeting delay (~0.9s - 1.4s)
      this.nextMomentAt = now + 900 + Math.round(this.random() * 500);
    } else {
      this.nextMomentAt = null;
    }
  }

  onSessionEnded() {
    this.connectedAt = null;
    this.nextMomentAt = null;
    this.greetingSent = false;
    this.unansweredCount = 0;
    this.quietUntil = null;
    this.isAssistantSpeaking = false;
    this.isUserMuted = false;
  }

  onMutedChange(muted: boolean, now: number) {
    this.isUserMuted = muted;
    if (!muted && this.connectedAt !== null && !this.isAssistantSpeaking) {
      this.lastActivityAt = now;
      if (this.mode !== 'responsive') {
        this.scheduleNextMoment(now);
      }
    }
  }

  onMicEnergy(energy: number, now: number) {
    if (energy >= SPEECH_ENERGY_THRESHOLD) {
      this.onUserSpoke(now);
    }
  }

  onUserSpoke(now: number) {
    this.lastActivityAt = now;
    this.unansweredCount = 0;
    this.greetingSent = true;
    // If the user starts talking again, end any self-imposed quiet hold
    this.quietUntil = null;
    if (this.connectedAt !== null && !this.isAssistantSpeaking && this.mode !== 'responsive') {
      this.scheduleNextMoment(now);
    }
  }

  onAssistantSpeakingChange(speaking: boolean, now: number) {
    this.isAssistantSpeaking = speaking;
    this.lastActivityAt = now;
    if (speaking) {
      this.greetingSent = true;
      this.quietUntil = null;
      this.nextMomentAt = null;
    } else if (this.connectedAt !== null && this.mode !== 'responsive') {
      this.scheduleNextMoment(now);
    }
  }

  onStayQuiet(durationSeconds: number, now: number) {
    const safeSeconds = Math.max(15, Math.min(300, Math.round(durationSeconds)));
    this.quietUntil = now + safeSeconds * 1000;
    this.lastActivityAt = now;
    if (this.connectedAt !== null && this.mode !== 'responsive') {
      this.nextMomentAt = this.quietUntil + this.randomRange(4000, 10000);
    }
  }

  isQuietActive(now: number): boolean {
    return this.quietUntil !== null && now < this.quietUntil;
  }

  /**
   * Evaluates whether Myraa has reached a natural human moment to speak (or silently choose quiet).
   */
  tick(now: number): PresenceCue | null {
    if (this.connectedAt === null) return null;
    if (this.mode === 'responsive') return null;
    if (this.isAssistantSpeaking || this.isUserMuted) return null;
    if (this.quietUntil !== null && now < this.quietUntil) return null;
    if (this.nextMomentAt === null || now < this.nextMomentAt) return null;

    if (!this.greetingSent) {
      this.greetingSent = true;
      this.lastActivityAt = now;
      this.scheduleNextMoment(now);
      return {
        kind: 'session_started',
        silenceSeconds: 0,
        unansweredCount: 0,
      };
    }

    const maxUnanswered = this.mode === 'autonomous' ? 3 : 2;
    if (this.unansweredCount >= maxUnanswered) {
      this.nextMomentAt = null;
      return null;
    }

    const silenceSeconds = Math.max(1, Math.round((now - this.lastActivityAt) / 1000));
    this.unansweredCount += 1;
    this.lastActivityAt = now;
    this.scheduleNextMoment(now);

    return {
      kind: 'spontaneous_moment',
      silenceSeconds,
      unansweredCount: this.unansweredCount,
    };
  }

  private scheduleNextMoment(now: number) {
    const maxUnanswered = this.mode === 'autonomous' ? 3 : 2;
    if (this.unansweredCount >= maxUnanswered) {
      this.nextMomentAt = null;
      return;
    }

    let minMs: number;
    let maxMs: number;

    if (this.mode === 'autonomous') {
      // Natural widening rhythm: 13-23s -> 24-40s -> 42-68s
      if (this.unansweredCount === 0) {
        minMs = 13000;
        maxMs = 23000;
      } else if (this.unansweredCount === 1) {
        minMs = 24000;
        maxMs = 40000;
      } else {
        minMs = 42000;
        maxMs = 68000;
      }
    } else {
      // Balanced: gentler check-ins after longer lulls (28-46s -> 50-80s)
      if (this.unansweredCount === 0) {
        minMs = 28000;
        maxMs = 46000;
      } else {
        minMs = 50000;
        maxMs = 80000;
      }
    }

    this.nextMomentAt = now + this.randomRange(minMs, maxMs);
  }

  private randomRange(min: number, max: number): number {
    return Math.round(min + this.random() * (max - min));
  }
}
