import {
  DEFAULT_CONVERSATION_MODE,
  DEFAULT_VOICE_ID,
  type AmbientMood,
  type ConversationMode,
  type VoiceOptionId,
} from '../shared/myraaConfig';

export type AssistantState = 'disconnected' | 'connecting' | 'listening' | 'speaking';

export interface ToolActionNotice {
  id: string;
  toolName: string;
  title: string;
  subtitle: string;
  url?: string;
  timestamp: number;
}

export interface ActiveTimer {
  id: string;
  label: string;
  totalSeconds: number;
  endsAt: number;
}

export interface AssistantSnapshot {
  state: AssistantState;
  isMuted: boolean;
  isSpeakerMuted: boolean;
  voice: VoiceOptionId;
  conversationMode: ConversationMode;
  ambientMood: AmbientMood;
  quietUntil: number | null;
  quietReason: string | null;
  error: string | null;
  activeToolAction: ToolActionNotice | null;
  recentActions: ToolActionNotice[];
  activeTimer: ActiveTimer | null;
  sessionStartedAt: number | null;
}

const RAW_INSECURE_RE = /operation is insecure|insecure context|secure origin|securityerror/i;

export function sanitizeUiError(error: string | null | undefined): string | null {
  if (error == null) return error ?? null;
  if (RAW_INSECURE_RE.test(error)) {
    return 'macOS WKWebView blocked microphone access on this origin. Enable Myraa in System Settings → Privacy & Security → Microphone (with NSMicrophoneUsageDescription in the app bundle) and relaunch, or run the dev app on http://localhost:3001. Tap Check sidecar to verify 127.0.0.1:8766.';
  }
  return error;
}

type StateListener = (snapshot: AssistantSnapshot) => void;

const ALLOWED_TRANSITIONS: Record<AssistantState, ReadonlyArray<AssistantState>> = {
  disconnected: ['connecting', 'disconnected'],
  connecting: ['listening', 'disconnected'],
  listening: ['speaking', 'disconnected', 'listening'],
  speaking: ['listening', 'disconnected', 'speaking'],
};

export class StateManager {
  private snapshot: AssistantSnapshot;
  private listeners = new Set<StateListener>();

  constructor(initial?: Partial<AssistantSnapshot>) {
    this.snapshot = {
      state: 'disconnected',
      isMuted: false,
      isSpeakerMuted: false,
      voice: DEFAULT_VOICE_ID,
      conversationMode: DEFAULT_CONVERSATION_MODE,
      ambientMood: 'rose',
      quietUntil: null,
      quietReason: null,
      error: null,
      activeToolAction: null,
      recentActions: [],
      activeTimer: null,
      sessionStartedAt: null,
      ...initial,
    };
  }

  getSnapshot(): AssistantSnapshot {
    return this.snapshot;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private commit(patch: Partial<AssistantSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  canTransitionTo(next: AssistantState): boolean {
    return ALLOWED_TRANSITIONS[this.snapshot.state].includes(next);
  }

  setState(next: AssistantState): boolean {
    if (!this.canTransitionTo(next)) {
      return false;
    }

    const patch: Partial<AssistantSnapshot> = { state: next };
    if (next === 'connecting') {
      patch.error = null;
      patch.quietUntil = null;
      patch.quietReason = null;
    } else if (next === 'listening' && this.snapshot.sessionStartedAt === null) {
      patch.sessionStartedAt = Date.now();
    } else if (next === 'speaking') {
      patch.quietUntil = null;
      patch.quietReason = null;
    } else if (next === 'disconnected') {
      patch.sessionStartedAt = null;
      patch.isMuted = false;
      patch.quietUntil = null;
      patch.quietReason = null;
    }

    this.commit(patch);
    return true;
  }

  setMuted(isMuted: boolean) {
    if (this.snapshot.isMuted === isMuted) return;
    this.commit({ isMuted });
  }

  setSpeakerMuted(isSpeakerMuted: boolean) {
    if (this.snapshot.isSpeakerMuted === isSpeakerMuted) return;
    this.commit({ isSpeakerMuted });
  }

  setVoice(voice: VoiceOptionId) {
    if (this.snapshot.voice === voice) return;
    this.commit({ voice });
  }

  setConversationMode(conversationMode: ConversationMode) {
    if (this.snapshot.conversationMode === conversationMode) return;
    this.commit({ conversationMode });
  }

  setQuietHold(quietUntil: number, quietReason: string | null = null) {
    this.commit({ quietUntil, quietReason });
  }

  clearQuietHold() {
    if (this.snapshot.quietUntil === null && this.snapshot.quietReason === null) return;
    this.commit({ quietUntil: null, quietReason: null });
  }

  setAmbientMood(ambientMood: AmbientMood) {
    if (this.snapshot.ambientMood === ambientMood) return;
    this.commit({ ambientMood });
  }

  setError(error: string | null) {
    const safe = sanitizeUiError(error);
    if (this.snapshot.error === safe) return;
    this.commit({ error: safe });
  }

  pushToolAction(notice: Omit<ToolActionNotice, 'id' | 'timestamp'>): ToolActionNotice {
    const created: ToolActionNotice = {
      ...notice,
      id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
    };
    const recentActions = [created, ...this.snapshot.recentActions].slice(0, 6);
    this.commit({
      activeToolAction: created,
      recentActions,
    });
    return created;
  }

  dismissToolAction(id?: string) {
    if (!this.snapshot.activeToolAction) return;
    if (id && this.snapshot.activeToolAction.id !== id) return;
    this.commit({ activeToolAction: null });
  }

  setActiveTimer(timer: ActiveTimer | null) {
    this.commit({ activeTimer: timer });
  }

  resetSession(errorMessage?: string | null) {
    this.commit({
      state: 'disconnected',
      isMuted: false,
      sessionStartedAt: null,
      quietUntil: null,
      quietReason: null,
      ...(errorMessage !== undefined ? { error: sanitizeUiError(errorMessage) } : {}),
    });
  }
}
