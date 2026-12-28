import { useEffect, useState } from 'react';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Code2,
  Coffee,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Lock,
  LogOut,
  Mic,
  Palette,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { subscribeSseEvent } from '../core/EventBus';
import { supabaseSettingsClient, type SupabaseSession } from '../core/supabaseClient';
import { ScreenShareBadge } from './ScreenShareBadge';
import type { ToolActionNotice } from '../core/StateManager';
import {
  AMBIENT_MOODS,
  CONVERSATION_MODES,
  MYRAA_TOOL_DEFINITIONS,
  MYRAA_VOICES,
  type AmbientMood,
  type ConversationMode,
  type VoiceOptionId,
} from '../shared/myraaConfig';

export type MayraMode = 'normal' | 'gf';
type SettingsTab = 'general' | 'voice' | 'keys' | 'privacy';

export interface ApiKeyInfo {
  configured: boolean;
  source: 'secrets' | 'env' | 'none';
  masked: string | null;
}

interface CompanionDrawerProps {
  open: boolean;
  voice: VoiceOptionId;
  conversationMode: ConversationMode;
  ambientMood: AmbientMood;
  activeMode?: MayraMode;
  calibrated?: boolean;
  isCalibrating?: boolean;
  isLive: boolean;
  workspaceLabel?: string;
  apiKeyInfo?: ApiKeyInfo;
  recentActions: ToolActionNotice[];
  onSelectVoice: (voice: VoiceOptionId) => void;
  onSelectConversationMode: (mode: ConversationMode) => void;
  onSelectMood: (mood: AmbientMood) => void;
  onSelectMode?: (mode: MayraMode) => void;
  onOpenWorkspace?: () => void;
  onVisionAnswer?: (answer: string) => void;
  onRecalibrate?: () => void;
  onApiKeyChange?: (info: ApiKeyInfo) => void;
  onClose: () => void;
}

const TABS: Array<{ id: SettingsTab; label: string; icon: typeof Sliders }> = [
  { id: 'general', label: 'General', icon: Sliders },
  { id: 'voice', label: 'Voice', icon: Mic },
  { id: 'keys', label: 'Keys', icon: KeyRound },
  { id: 'privacy', label: 'Look', icon: Palette },
];

export function CompanionDrawer({
  open,
  voice,
  conversationMode,
  ambientMood,
  activeMode = 'normal',
  calibrated = true,
  isCalibrating = false,
  isLive,
  workspaceLabel,
  apiKeyInfo,
  recentActions,
  onSelectVoice,
  onSelectConversationMode,
  onSelectMood,
  onSelectMode,
  onOpenWorkspace,
  onVisionAnswer,
  onRecalibrate,
  onApiKeyChange,
  onClose,
}: CompanionDrawerProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [showToolsList, setShowToolsList] = useState(false);

  const [memoryStatus, setMemoryStatus] = useState<{
    paused: boolean;
    factCount: number;
    turnCount: number;
  } | null>(null);
  const [forgetInput, setForgetInput] = useState('');
  const [memoryMsg, setMemoryMsg] = useState<string | null>(null);

  const [modeState, setModeState] = useState<{ active_mode: MayraMode; focus_lock_enforced: boolean }>({
    active_mode: activeMode,
    focus_lock_enforced: false,
  });
  const [focusState, setFocusState] = useState<{
    enabled: boolean;
    enforcing: boolean;
    locked: boolean;
    remaining_human: string | null;
    mode: string;
    lastYtGate?: { status?: string; title?: string } | null;
  }>({
    enabled: false,
    enforcing: false,
    locked: false,
    remaining_human: null,
    mode: 'off',
    lastYtGate: null,
  });
  const [editorPref, setEditorPref] = useState<'vscode' | 'antigravity'>('vscode');
  const [settingsNote, setSettingsNote] = useState<string | null>(null);

  // API key state
  const [keyStatus, setKeyStatus] = useState<ApiKeyInfo>(
    apiKeyInfo ?? { configured: false, source: 'none', masked: null }
  );
  const [keyInput, setKeyInput] = useState('');
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMsg, setKeyMsg] = useState<string | null>(null);

  // Groq API key & models state (text: openai/gpt-oss-120b, vision: qwen/qwen3.8-27b)
  const [groqStatus, setGroqStatus] = useState<
    ApiKeyInfo & {
      model: string;
      defaultModel: string;
      visionModel: string;
      defaultVisionModel: string;
    }
  >({
    configured: false,
    source: 'none',
    masked: null,
    model: 'openai/gpt-oss-120b',
    defaultModel: 'openai/gpt-oss-120b',
    visionModel: 'qwen/qwen3.8-27b',
    defaultVisionModel: 'qwen/qwen3.8-27b',
  });
  const [groqKeyInput, setGroqKeyInput] = useState('');
  const [groqModelInput, setGroqModelInput] = useState('openai/gpt-oss-120b');
  const [groqVisionModelInput, setGroqVisionModelInput] = useState('qwen/qwen3.8-27b');
  const [showGroqKeyInput, setShowGroqKeyInput] = useState(false);
  const [groqBusy, setGroqBusy] = useState(false);
  const [groqMsg, setGroqMsg] = useState<string | null>(null);

  // Supabase auth state
  const [supaSession, setSupaSession] = useState<SupabaseSession | null>(() =>
    supabaseSettingsClient.getSession()
  );
  const [supaEmail, setSupaEmail] = useState('');
  const [supaPassword, setSupaPassword] = useState('');
  const [supaBusy, setSupaBusy] = useState(false);
  const [supaMsg, setSupaMsg] = useState<string | null>(null);
  const supaConfigured = supabaseSettingsClient.isConfigured();

  const loadSettingsState = async () => {
    try {
      const [modeRes, focusRes, profRes, keyRes, groqRes] = await Promise.all([
        fetch('/api/macos/persona').then((r) => r.json()).catch(() => null),
        fetch('/api/macos/focus/status').then((r) => r.json()).catch(() => null),
        fetch('/api/macos/profile').then((r) => r.json()).catch(() => null),
        fetch('/api/config/api-key').then((r) => r.json()).catch(() => null),
        fetch('/api/config/groq').then((r) => r.json()).catch(() => null),
      ]);
      if (modeRes?.ok) {
        setModeState({
          active_mode: modeRes.active_mode === 'gf' ? 'gf' : 'normal',
          focus_lock_enforced: Boolean(modeRes.focus_lock_enforced),
        });
      }
      if (focusRes?.ok) {
        setFocusState({
          enabled: Boolean(focusRes.enabled),
          enforcing: Boolean(focusRes.enforcing),
          locked: Boolean(focusRes.locked),
          remaining_human: focusRes.remaining_human ?? null,
          mode: String(focusRes.mode || 'off'),
          lastYtGate: focusRes.lastYtGate ?? null,
        });
      }
      if (keyRes?.ok) {
        const nextInfo: ApiKeyInfo = {
          configured: Boolean(keyRes.configured),
          source: keyRes.source || 'none',
          masked: keyRes.masked ?? null,
        };
        setKeyStatus(nextInfo);
        onApiKeyChange?.(nextInfo);
      }
      if (groqRes?.ok) {
        const nextModel = String(groqRes.model || 'openai/gpt-oss-120b');
        const nextVisionModel = String(groqRes.visionModel || 'qwen/qwen3.8-27b');
        setGroqStatus({
          configured: Boolean(groqRes.configured),
          source: groqRes.source || 'none',
          masked: groqRes.masked ?? null,
          model: nextModel,
          defaultModel: String(groqRes.defaultModel || 'openai/gpt-oss-120b'),
          visionModel: nextVisionModel,
          defaultVisionModel: String(groqRes.defaultVisionModel || 'qwen/qwen3.8-27b'),
        });
        setGroqModelInput(nextModel);
        setGroqVisionModelInput(nextVisionModel);
      }
      const ed = String(profRes?.profile?.default_code_editor || '').toLowerCase();
      setEditorPref(ed.includes('anti') ? 'antigravity' : 'vscode');
    } catch {
      // ignore transient load failure
    }
  };

  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = keyInput.trim();
    if (trimmed.length < 10) {
      setKeyMsg('Enter a valid Gemini API key (at least 10 characters).');
      return;
    }
    setKeyBusy(true);
    setKeyMsg(null);
    try {
      const res = await fetch('/api/config/api-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: trimmed }),
      });
      const data = (await res.json()) as Partial<ApiKeyInfo> & { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setKeyMsg(data.error || 'Could not save API key.');
        return;
      }
      const nextInfo: ApiKeyInfo = {
        configured: true,
        source: data.source || 'secrets',
        masked: data.masked ?? null,
      };
      setKeyStatus(nextInfo);
      onApiKeyChange?.(nextInfo);
      setKeyInput('');
      setKeyMsg('API key saved locally (~/.mayra/secrets.json, 0600).');
    } catch {
      setKeyMsg('Network error saving API key.');
    } finally {
      setKeyBusy(false);
    }
  };

  const handleClearApiKey = async () => {
    setKeyBusy(true);
    setKeyMsg(null);
    try {
      const res = await fetch('/api/config/api-key', { method: 'DELETE' });
      const data = (await res.json()) as Partial<ApiKeyInfo> & { ok?: boolean };
      if (data.ok) {
        const nextInfo: ApiKeyInfo = {
          configured: Boolean(data.configured),
          source: data.source || 'none',
          masked: data.masked ?? null,
        };
        setKeyStatus(nextInfo);
        onApiKeyChange?.(nextInfo);
        setKeyMsg(
          nextInfo.configured
            ? 'Local override cleared (falling back to .env.local key).'
            : 'Saved API key removed — prompt will appear on next view.'
        );
      }
    } finally {
      setKeyBusy(false);
    }
  };

  const handleSaveGroqConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedKey = groqKeyInput.trim();
    const trimmedModel = groqModelInput.trim() || 'openai/gpt-oss-120b';
    const trimmedVisionModel = groqVisionModelInput.trim() || 'qwen/qwen3.8-27b';
    if (!trimmedKey && !groqStatus.configured) {
      setGroqMsg('Enter your Groq API key (starts with gsk_…).');
      return;
    }
    setGroqBusy(true);
    setGroqMsg(null);
    try {
      const payload: { apiKey?: string; model: string; visionModel: string } = {
        model: trimmedModel,
        visionModel: trimmedVisionModel,
      };
      if (trimmedKey) payload.apiKey = trimmedKey;
      const res = await fetch('/api/config/groq', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as Partial<ApiKeyInfo> & {
        ok?: boolean;
        model?: string;
        defaultModel?: string;
        visionModel?: string;
        defaultVisionModel?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setGroqMsg(data.error || 'Could not save Groq configuration.');
        return;
      }
      const nextModel = String(data.model || trimmedModel);
      const nextVisionModel = String(data.visionModel || trimmedVisionModel);
      setGroqStatus({
        configured: Boolean(data.configured),
        source: data.source || 'secrets',
        masked: data.masked ?? null,
        model: nextModel,
        defaultModel: String(data.defaultModel || 'openai/gpt-oss-120b'),
        visionModel: nextVisionModel,
        defaultVisionModel: String(data.defaultVisionModel || 'qwen/qwen3.8-27b'),
      });
      setGroqModelInput(nextModel);
      setGroqVisionModelInput(nextVisionModel);
      setGroqKeyInput('');
      setGroqMsg(`Groq saved (${nextModel} + ${nextVisionModel}) — text & screen vision active.`);
    } catch {
      setGroqMsg('Network error saving Groq configuration.');
    } finally {
      setGroqBusy(false);
    }
  };

  const handleClearGroqKey = async () => {
    setGroqBusy(true);
    setGroqMsg(null);
    try {
      const res = await fetch('/api/config/groq', { method: 'DELETE' });
      const data = (await res.json()) as Partial<ApiKeyInfo> & {
        ok?: boolean;
        model?: string;
        defaultModel?: string;
        visionModel?: string;
        defaultVisionModel?: string;
      };
      if (data.ok) {
        setGroqStatus({
          configured: Boolean(data.configured),
          source: data.source || 'none',
          masked: data.masked ?? null,
          model: String(data.model || 'openai/gpt-oss-120b'),
          defaultModel: String(data.defaultModel || 'openai/gpt-oss-120b'),
          visionModel: String(data.visionModel || 'qwen/qwen3.8-27b'),
          defaultVisionModel: String(data.defaultVisionModel || 'qwen/qwen3.8-27b'),
        });
        setGroqMsg(
          data.configured
            ? 'Local override cleared (falling back to GROQ_API_KEY env).'
            : 'Groq API key removed — text & vision tasks will use Gemini fallback.'
        );
      }
    } finally {
      setGroqBusy(false);
    }
  };

  const handleModeSelect = async (next: MayraMode) => {
    setSettingsNote(null);
    const res = await fetch('/api/macos/persona', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: next, source: 'settings' }),
    });
    const data = (await res.json()) as { ok?: boolean; active_mode?: MayraMode; focus_lock_enforced?: boolean };
    if (data.ok && data.active_mode) {
      setModeState({ active_mode: data.active_mode, focus_lock_enforced: Boolean(data.focus_lock_enforced) });
      onSelectMode?.(data.active_mode);
      if (data.focus_lock_enforced && next === 'gf') {
        setSettingsNote('focus_lock active — staying in Normal / Boss mode until lock expires.');
      }
    }
  };

  const handleFocusAction = async (kind: 'toggle' | 'lock1h' | 'lock2h' | 'break') => {
    setSettingsNote(null);
    let res: Response;
    if (kind === 'toggle') {
      res = await fetch('/api/macos/focus/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !focusState.enabled, source: 'hud' }),
      });
    } else if (kind === 'break') {
      res = await fetch('/api/macos/focus/break', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes: 10, source: 'hud' }),
      });
    } else {
      res = await fetch('/api/macos/focus/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ until: kind === 'lock1h' ? '1 hour' : '2 hours', source: 'hud' }),
      });
    }
    const data = (await res.json()) as { error?: string; speechText?: string };
    if (res.status === 423) {
      setSettingsNote(data.speechText || data.error || 'Focus Mode is hard-locked.');
    }
    await loadSettingsState();
  };

  const handleEditorSwitch = async (next: 'vscode' | 'antigravity') => {
    setEditorPref(next);
    const label = next === 'antigravity' ? 'Antigravity IDE' : 'Visual Studio Code';
    await fetch('/api/macos/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ default_code_editor: label }),
    }).catch(() => {});
    void supabaseSettingsClient.upsertUserSettings({ default_editor: next });
    setSettingsNote(`Default editor set to ${label}.`);
  };

  const handleSupabaseAuth = async (action: 'signin' | 'signup') => {
    setSupaBusy(true);
    setSupaMsg(null);
    try {
      if (action === 'signin') {
        const res = await supabaseSettingsClient.signInWithPassword(supaEmail, supaPassword);
        if (res.ok && res.session) {
          setSupaSession(res.session);
          setSupaPassword('');
          setSupaMsg(`Signed in as ${res.session.user.email || res.session.user.id} — private memory synced`);
          void fetch('/api/macos/memory/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              userId: res.session.user.id,
              accessToken: res.session.access_token,
            }),
          }).then(() => loadMemoryStatus()).catch(() => {});
          void supabaseSettingsClient.upsertUserSettings({
            calibrated,
            active_mode: modeState.active_mode,
            default_editor: editorPref,
          });
        } else {
          setSupaMsg(res.error || 'Sign-in failed.');
        }
      } else {
        const res = await supabaseSettingsClient.signUp(supaEmail, supaPassword);
        if (res.ok) {
          if (res.session) {
            setSupaSession(res.session);
            void fetch('/api/macos/memory/session', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                userId: res.session.user.id,
                accessToken: res.session.access_token,
              }),
            }).then(() => loadMemoryStatus()).catch(() => {});
          }
          setSupaPassword('');
          setSupaMsg(res.message || 'Account created and signed in.');
        } else {
          setSupaMsg(res.error || 'Sign-up failed.');
        }
      }
    } finally {
      setSupaBusy(false);
    }
  };

  const handleSupabaseSignOut = async () => {
    setSupaBusy(true);
    await supabaseSettingsClient.signOut();
    await fetch('/api/macos/memory/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: null, accessToken: null }),
    }).catch(() => {});
    setSupaSession(null);
    void loadMemoryStatus();
    setSupaMsg('Signed out — switched back to isolated guest memory.');
    setSupaBusy(false);
  };

  const loadMemoryStatus = async () => {
    try {
      const res = await fetch('/api/macos/memory/status');
      const data = (await res.json()) as {
        ok?: boolean;
        paused?: boolean;
        factCount?: number;
        turnCount?: number;
      };
      if (data.ok) {
        setMemoryStatus({
          paused: Boolean(data.paused),
          factCount: data.factCount ?? 0,
          turnCount: data.turnCount ?? 0,
        });
      }
    } catch {
      setMemoryStatus(null);
    }
  };

  const handleToggleMemoryPause = async () => {
    if (!memoryStatus) return;
    const nextPaused = !memoryStatus.paused;
    try {
      const res = await fetch('/api/macos/memory/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: nextPaused }),
      });
      const data = (await res.json()) as { ok?: boolean; paused?: boolean };
      if (data.ok) {
        setMemoryStatus((prev) => (prev ? { ...prev, paused: Boolean(data.paused) } : prev));
        setMemoryMsg(nextPaused ? 'Memory paused — nothing saved to disk.' : 'Memory resumed.');
      }
    } catch {
      setMemoryMsg('Could not update memory setting.');
    }
  };

  const handleForgetTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = forgetInput.trim().replace(/^\/forget\s+/i, '');
    if (!cleaned) return;
    try {
      const res = await fetch('/api/macos/memory/forget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: cleaned }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        removedFacts?: number;
        removedTurns?: number;
        remainingFacts?: number;
        remainingTurns?: number;
      };
      if (data.ok) {
        setForgetInput('');
        setMemoryMsg(
          `Forgot "${cleaned}" (${data.removedFacts ?? 0} facts, ${data.removedTurns ?? 0} turns).`
        );
        setMemoryStatus((prev) =>
          prev
            ? {
                ...prev,
                factCount: data.remainingFacts ?? prev.factCount,
                turnCount: data.remainingTurns ?? prev.turnCount,
              }
            : prev
        );
      }
    } catch {
      setMemoryMsg('Failed to forget topic.');
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadMemoryStatus();
    void loadSettingsState();
    const unsubs = [
      subscribeSseEvent('persona_update', (raw) => {
        try {
          const d = JSON.parse(String(raw.data)) as { active_mode?: MayraMode; focus_lock_enforced?: boolean };
          if (d.active_mode) {
            setModeState({ active_mode: d.active_mode, focus_lock_enforced: Boolean(d.focus_lock_enforced) });
          }
        } catch {
          // ignore
        }
      }),
      subscribeSseEvent('focus_status', (raw) => {
        try {
          const d = JSON.parse(String(raw.data)) as Partial<typeof focusState>;
          setFocusState((prev) => ({ ...prev, ...d }));
        } catch {
          // ignore
        }
      }),
      subscribeSseEvent('yt_gate', (raw) => {
        try {
          const d = JSON.parse(String(raw.data)) as { status?: string; title?: string };
          setFocusState((prev) => ({ ...prev, lastYtGate: d }));
        } catch {
          // ignore
        }
      }),
    ];
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      for (const unsub of unsubs) unsub();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-end sm:items-stretch"
      role="dialog"
      aria-modal="true"
      aria-label="Myraa Settings"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close settings backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/65 backdrop-blur-md transition-opacity cursor-default"
      />

      {/* Sleek macOS Glassmorphic Drawer */}
      <div className="relative z-10 flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-white/12 bg-[#090C14]/95 shadow-2xl shadow-black/70 backdrop-blur-2xl sm:max-h-full sm:w-[460px] sm:rounded-l-3xl sm:rounded-tr-none sm:border-l sm:border-t-0 animate-myraa-enter">
        <div className="mx-auto mt-3 h-1 w-10 rounded-full bg-white/20 sm:hidden" aria-hidden="true" />

        {/* Header with live status badges */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-6 py-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-white">
                Settings
              </h2>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  modeState.active_mode === 'gf'
                    ? 'border-pink-300/35 bg-pink-400/15 text-pink-200'
                    : 'border-teal-300/30 bg-teal-400/12 text-teal-200'
                }`}
              >
                {modeState.active_mode === 'gf' ? 'GF' : 'Normal / Boss'}
              </span>
              {focusState.locked && (
                <span className="flex items-center gap-1 rounded-full border border-rose-300/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-200">
                  <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                  LOCKED
                </span>
              )}
            </div>
            <p className="text-[11.5px] text-white/50">
              Customize mode, voice, API keys, and MacBook controls
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-white/60 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Segmented Tab Bar */}
        <div className="border-b border-white/[0.07] px-5 py-3">
          <div className="grid grid-cols-4 gap-1 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-1">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-[11.5px] font-medium transition-all cursor-pointer ${
                    active
                      ? 'bg-white/[0.12] text-white shadow-sm ring-1 ring-white/12'
                      : 'text-white/55 hover:bg-white/[0.05] hover:text-white/85'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Tab Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {settingsNote && (
            <p className="rounded-xl border border-teal-300/20 bg-teal-400/10 px-3.5 py-2 text-[11.5px] text-teal-100">
              {settingsNote}
            </p>
          )}

          {/* TAB: GENERAL */}
          {activeTab === 'general' && (
            <>
              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white/55">
                    Persona Mode
                  </h3>
                  <span className="font-mono text-[10px] text-white/40">
                    {modeState.focus_lock_enforced ? 'Locked → Normal / Boss' : '~/.mayra/persona.json'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {(
                    [
                      { id: 'normal' as const, label: 'Normal / Boss', desc: 'Sharp, focused, no pet names' },
                      { id: 'gf' as const, label: 'GF', desc: 'Warm, playful & affectionate' },
                    ] as const
                  ).map((m) => {
                    const selected = modeState.active_mode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        aria-pressed={selected}
                        disabled={modeState.focus_lock_enforced && m.id === 'gf'}
                        onClick={() => void handleModeSelect(m.id)}
                        className={`rounded-2xl border p-3.5 text-left transition-all cursor-pointer disabled:opacity-45 ${
                          selected
                            ? m.id === 'gf'
                              ? 'border-pink-300/45 bg-gradient-to-br from-pink-500/20 to-fuchsia-500/10 text-white ring-1 ring-pink-300/20'
                              : 'border-teal-300/40 bg-gradient-to-br from-teal-500/18 to-sky-500/10 text-white ring-1 ring-teal-300/20'
                            : 'border-white/[0.08] bg-white/[0.025] text-white/75 hover:bg-white/[0.055]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-semibold">{m.label}</p>
                          {selected && <Check className="h-3.5 w-3.5 text-white" aria-hidden="true" />}
                        </div>
                        <p className="mt-1 text-[10.5px] leading-snug text-white/55">{m.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/55">
                    {focusState.locked ? (
                      <Lock className="h-3.5 w-3.5 text-rose-300" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
                    )}
                    <span>Focus Lock &amp; YT Gate</span>
                  </h3>
                  <span className="font-mono text-[10.5px] text-white/55">
                    {focusState.locked
                      ? `LOCKED · ${focusState.remaining_human || ''}`
                      : focusState.enforcing
                        ? 'ON'
                        : 'OFF'}
                  </span>
                </div>
                <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 text-xs">
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handleFocusAction('toggle')}
                      className={`flex-1 rounded-xl border py-2.5 font-medium transition-colors cursor-pointer ${
                        focusState.enforcing
                          ? 'border-emerald-300/35 bg-emerald-400/18 text-emerald-100 hover:bg-emerald-400/24'
                          : 'border-white/12 bg-white/10 text-white hover:bg-white/16'
                      }`}
                    >
                      {focusState.enforcing ? 'Stop Focus' : 'Start Focus'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleFocusAction('break')}
                      disabled={focusState.locked}
                      className="flex items-center gap-1.5 rounded-xl border border-amber-300/25 bg-amber-400/12 px-3.5 py-2.5 text-amber-100 hover:bg-amber-400/20 disabled:opacity-45 cursor-pointer"
                    >
                      <Coffee className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>10m</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => void handleFocusAction('lock1h')}
                      className="rounded-xl border border-rose-300/25 bg-rose-500/12 py-2 text-[11px] font-medium text-rose-100 hover:bg-rose-500/22 cursor-pointer"
                    >
                      Lock 1 hour
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleFocusAction('lock2h')}
                      className="rounded-xl border border-rose-300/25 bg-rose-500/12 py-2 text-[11px] font-medium text-rose-100 hover:bg-rose-500/22 cursor-pointer"
                    >
                      Lock 2 hours
                    </button>
                  </div>
                  {focusState.lastYtGate?.status && (
                    <p className="rounded-xl border border-white/[0.06] bg-black/35 px-3 py-2 font-mono text-[10.5px] text-white/75">
                      YT Gate: {focusState.lastYtGate.status}
                      {focusState.lastYtGate.title ? ` — ${focusState.lastYtGate.title}` : ''}
                    </p>
                  )}
                  {focusState.locked && (
                    <p className="text-[10px] leading-relaxed text-rose-200/80">
                      Emergency CLI override only:{' '}
                      <span className="font-mono">focus_lock.py unlock --confirm CONFIRM_EMERGENCY_UNLOCK</span>
                    </p>
                  )}
                </div>
              </section>

              <section className="space-y-2.5">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/55">
                  <Code2 className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                  <span>Workspace &amp; Editor</span>
                </h3>
                <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 text-xs">
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'vscode' as const, label: 'VS Code' },
                        { id: 'antigravity' as const, label: 'Antigravity' },
                      ] as const
                    ).map((ed) => (
                      <button
                        key={ed.id}
                        type="button"
                        aria-pressed={editorPref === ed.id}
                        onClick={() => void handleEditorSwitch(ed.id)}
                        className={`rounded-xl border py-2 font-medium transition-colors cursor-pointer ${
                          editorPref === ed.id
                            ? 'border-sky-300/35 bg-sky-400/18 text-sky-100'
                            : 'border-white/10 bg-white/[0.03] text-white/70 hover:bg-white/[0.08]'
                        }`}
                      >
                        {ed.label}
                      </button>
                    ))}
                  </div>
                  {onOpenWorkspace && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenWorkspace();
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/12 bg-white/[0.05] py-2.5 font-medium text-white/85 hover:bg-white/12 cursor-pointer"
                    >
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{workspaceLabel || 'Open MacBook Workspace'}</span>
                    </button>
                  )}
                  <ScreenShareBadge onVisionAnswer={onVisionAnswer} />
                </div>
              </section>
            </>
          )}

          {/* TAB: VOICE */}
          {activeTab === 'voice' && (
            <>
              <div className="flex items-center justify-between rounded-2xl border border-teal-300/20 bg-teal-400/10 px-4 py-3 text-xs">
                <div className="flex items-center gap-2.5">
                  <Sparkles className="h-4 w-4 text-teal-200" aria-hidden="true" />
                  <div>
                    <p className="font-medium text-teal-50">Single Voice Channel</p>
                    <p className="text-[10.5px] text-teal-200/70">MayraVoiceBus active — zero overlap</p>
                  </div>
                </div>
                <span className="rounded-full bg-teal-300/20 px-2 py-0.5 font-mono text-[10px] text-teal-100">
                  {isLive ? 'LIVE' : 'READY'}
                </span>
              </div>

              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-white/55">
                  Human Rhythm
                </h3>
                <div className="space-y-2">
                  {CONVERSATION_MODES.map((option) => {
                    const selected = option.id === conversationMode;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => onSelectConversationMode(option.id)}
                        aria-pressed={selected}
                        className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer ${
                          selected
                            ? 'border-white/25 bg-white/[0.10] text-white'
                            : 'border-white/[0.07] bg-white/[0.025] text-white/80 hover:bg-white/[0.055]'
                        }`}
                      >
                        <div className="min-w-0 pr-3">
                          <p className="text-sm font-medium text-white">{option.label}</p>
                          <p className="text-xs text-white/55">{option.description}</p>
                        </div>
                        {selected && <Check className="h-4 w-4 shrink-0 text-teal-300" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white/55">
                    Voice Timbre
                  </h3>
                  {isLive && <span className="text-[10.5px] text-white/45">Applies on reconnect</span>}
                </div>
                <div className="space-y-2">
                  {MYRAA_VOICES.map((option) => {
                    const selected = option.id === voice;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => onSelectVoice(option.id)}
                        aria-pressed={selected}
                        className={`flex w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer ${
                          selected
                            ? 'border-white/25 bg-white/[0.10] text-white'
                            : 'border-white/[0.07] bg-white/[0.025] text-white/80 hover:bg-white/[0.055]'
                        }`}
                      >
                        <div className="min-w-0 pr-3">
                          <p className="text-sm font-medium text-white">{option.name}</p>
                          <p className="text-xs text-white/55">{option.tone}</p>
                        </div>
                        {selected && <Check className="h-4 w-4 shrink-0 text-teal-300" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white/55">
                    Galaxy Calibration
                  </h3>
                  <span className="font-mono text-[10.5px] text-white/50">
                    {isCalibrating
                      ? 'Calibrating…'
                      : calibrated
                        ? supaSession
                          ? 'Supabase + local'
                          : 'Saved locally'
                        : 'Pending'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
                  <p className="text-[11.5px] leading-snug text-white/60">
                    Slow calibration voice runs only once on first launch or when triggered here.
                  </p>
                  <button
                    type="button"
                    disabled={isCalibrating || !onRecalibrate}
                    onClick={() => {
                      onClose();
                      onRecalibrate?.();
                    }}
                    data-testid="myraa-recalibrate-button"
                    className="shrink-0 rounded-xl border border-teal-300/35 bg-teal-400/14 px-3.5 py-2 text-xs font-medium text-teal-100 hover:bg-teal-400/24 disabled:opacity-45 cursor-pointer"
                  >
                    {isCalibrating ? 'Running…' : 'Re-calibrate'}
                  </button>
                </div>
              </section>
            </>
          )}

          {/* TAB: KEYS & CLOUD */}
          {activeTab === 'keys' && (
            <>
              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/55">
                    <KeyRound className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                    <span>Gemini API Key</span>
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                      keyStatus.configured
                        ? 'bg-emerald-400/15 text-emerald-200'
                        : 'bg-rose-400/15 text-rose-200'
                    }`}
                  >
                    {keyStatus.configured ? `Active (${keyStatus.source})` : 'Missing'}
                  </span>
                </div>
                <form
                  onSubmit={(e) => void handleSaveApiKey(e)}
                  className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 text-xs"
                >
                  {keyStatus.masked && (
                    <p className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-black/35 px-3 py-2 font-mono text-[11px] text-white/80">
                      <span>Current: {keyStatus.masked}</span>
                      <span className="text-[10px] text-white/45">0600 local</span>
                    </p>
                  )}
                  <div className="relative">
                    <input
                      type={showKeyInput ? 'text' : 'password'}
                      value={keyInput}
                      onChange={(e) => setKeyInput(e.target.value)}
                      placeholder="Paste new Gemini API key (AIzaSy…)"
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="Gemini API Key"
                      className="min-h-[42px] w-full rounded-xl border border-white/10 bg-black/35 pl-3.5 pr-10 font-mono text-xs text-white placeholder:text-white/35 focus:border-teal-300/45 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKeyInput((v) => !v)}
                      aria-label={showKeyInput ? 'Hide API key' : 'Show API key'}
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white cursor-pointer"
                    >
                      {showKeyInput ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={keyBusy || !keyInput.trim()}
                      className="flex-1 rounded-xl border border-teal-300/35 bg-teal-400/18 py-2 font-medium text-teal-100 hover:bg-teal-400/28 disabled:opacity-45 cursor-pointer"
                    >
                      {keyBusy ? 'Saving…' : 'Save Key'}
                    </button>
                    {keyStatus.source === 'secrets' && (
                      <button
                        type="button"
                        disabled={keyBusy}
                        onClick={() => void handleClearApiKey()}
                        className="rounded-xl border border-rose-300/25 bg-rose-500/14 px-3.5 py-2 font-medium text-rose-100 hover:bg-rose-500/24 disabled:opacity-45 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {keyMsg && <p className="text-[11px] leading-snug text-white/75">{keyMsg}</p>}
                  <p className="text-[10.5px] leading-relaxed text-white/45">
                    Saved strictly in <span className="font-mono">~/.mayra/secrets.json</span> on your Mac — never uploaded to GitHub or written to memory logs.
                  </p>
                </form>
              </section>

              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/55">
                    <Sparkles className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                    <span>Groq API (GPT-OSS 120B)</span>
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                      groqStatus.configured
                        ? 'bg-emerald-400/15 text-emerald-200'
                        : 'bg-white/10 text-white/55'
                    }`}
                  >
                    {groqStatus.configured ? `Active (${groqStatus.source})` : 'Optional'}
                  </span>
                </div>
                <form
                  onSubmit={(e) => void handleSaveGroqConfig(e)}
                  className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 text-xs"
                >
                  {groqStatus.masked && (
                    <p className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-black/35 px-3 py-2 font-mono text-[11px] text-white/80">
                      <span>Current: {groqStatus.masked}</span>
                      <span className="truncate pl-2 text-[10px] text-amber-200/80">{groqStatus.model}</span>
                    </p>
                  )}
                  <div className="relative">
                    <input
                      type={showGroqKeyInput ? 'text' : 'password'}
                      value={groqKeyInput}
                      onChange={(e) => setGroqKeyInput(e.target.value)}
                      placeholder={groqStatus.configured ? 'Paste new Groq key (optional)' : 'Paste Groq API key (gsk_…)'}
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="Groq API Key"
                      className="min-h-[42px] w-full rounded-xl border border-white/10 bg-black/35 pl-3.5 pr-10 font-mono text-xs text-white placeholder:text-white/35 focus:border-amber-300/45 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowGroqKeyInput((v) => !v)}
                      aria-label={showGroqKeyInput ? 'Hide Groq API key' : 'Show Groq API key'}
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white cursor-pointer"
                    >
                      {showGroqKeyInput ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-[10px] font-medium uppercase tracking-wider text-white/45">
                      Text / Reasoning Model
                    </label>
                    <input
                      type="text"
                      value={groqModelInput}
                      onChange={(e) => setGroqModelInput(e.target.value)}
                      placeholder="openai/gpt-oss-120b"
                      spellCheck={false}
                      aria-label="Groq Model"
                      className="min-h-[38px] w-full rounded-xl border border-white/10 bg-black/35 px-3 font-mono text-[11.5px] text-white placeholder:text-white/35 focus:border-amber-300/45 focus:outline-none"
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setGroqModelInput(preset)}
                          className={`rounded-lg border px-2 py-1 font-mono text-[10px] transition-colors cursor-pointer ${
                            groqModelInput === preset
                              ? 'border-amber-300/45 bg-amber-400/18 text-amber-100'
                              : 'border-white/10 bg-white/[0.04] text-white/60 hover:bg-white/[0.09] hover:text-white'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-[10px] font-medium uppercase tracking-wider text-white/45">
                      Vision / Screen Share Model
                    </label>
                    <input
                      type="text"
                      value={groqVisionModelInput}
                      onChange={(e) => setGroqVisionModelInput(e.target.value)}
                      placeholder="qwen/qwen3.8-27b"
                      spellCheck={false}
                      aria-label="Groq Vision Model"
                      className="min-h-[38px] w-full rounded-xl border border-white/10 bg-black/35 px-3 font-mono text-[11.5px] text-white placeholder:text-white/35 focus:border-amber-300/45 focus:outline-none"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={groqBusy || (!groqKeyInput.trim() && !groqStatus.configured)}
                      className="flex-1 rounded-xl border border-amber-300/35 bg-amber-400/18 py-2 font-medium text-amber-100 hover:bg-amber-400/28 disabled:opacity-45 cursor-pointer"
                    >
                      {groqBusy ? 'Saving…' : 'Save Groq'}
                    </button>
                    {groqStatus.source === 'secrets' && (
                      <button
                        type="button"
                        disabled={groqBusy}
                        onClick={() => void handleClearGroqKey()}
                        className="rounded-xl border border-rose-300/25 bg-rose-500/14 px-3.5 py-2 font-medium text-rose-100 hover:bg-rose-500/24 disabled:opacity-45 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {groqMsg && <p className="text-[11px] leading-snug text-white/75">{groqMsg}</p>}
                  <p className="text-[10.5px] leading-relaxed text-white/45">
                    Handles memory, PDF summaries (both endpoints), text &amp; screenshot agent planning, and Screen Share Q&amp;A (<span className="font-mono">/api/macos/screen/ask</span>). Live bidirectional voice audio stays on Gemini Live.
                  </p>
                </form>
              </section>

              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/55">
                    <Cloud className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                    <span>Supabase Auth</span>
                  </h3>
                  <span className="font-mono text-[10px] text-white/45">
                    {supaSession ? 'Signed in' : supaConfigured ? 'RLS ready' : 'Local fallback'}
                  </span>
                </div>
                <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 text-xs">
                  {supaSession ? (
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-white/90">
                          {supaSession.user.email || supaSession.user.id}
                        </p>
                        <p className="text-[10.5px] text-white/50">
                          Syncing <span className="font-mono">user_settings</span> (calibrated, mode, editor)
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={supaBusy}
                        onClick={() => void handleSupabaseSignOut()}
                        className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/[0.06] px-2.5 py-1.5 text-[11px] font-medium text-white/85 hover:bg-white/12 cursor-pointer"
                      >
                        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Sign out</span>
                      </button>
                    </div>
                  ) : supaConfigured ? (
                    <div className="space-y-2">
                      <input
                        type="email"
                        value={supaEmail}
                        onChange={(e) => setSupaEmail(e.target.value)}
                        placeholder="Email address"
                        aria-label="Supabase email"
                        className="w-full rounded-xl border border-white/10 bg-black/35 px-3 py-2 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
                      />
                      <input
                        type="password"
                        value={supaPassword}
                        onChange={(e) => setSupaPassword(e.target.value)}
                        placeholder="Password"
                        aria-label="Supabase password"
                        className="w-full rounded-xl border border-white/10 bg-black/35 px-3 py-2 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={supaBusy || !supaEmail.trim() || !supaPassword}
                          onClick={() => void handleSupabaseAuth('signin')}
                          className="flex-1 rounded-xl border border-teal-300/30 bg-teal-400/16 py-2 font-medium text-teal-100 hover:bg-teal-400/24 disabled:opacity-45 cursor-pointer"
                        >
                          Sign in
                        </button>
                        <button
                          type="button"
                          disabled={supaBusy || !supaEmail.trim() || !supaPassword}
                          onClick={() => void handleSupabaseAuth('signup')}
                          className="flex-1 rounded-xl border border-white/12 bg-white/[0.06] py-2 font-medium text-white/85 hover:bg-white/12 disabled:opacity-45 cursor-pointer"
                        >
                          Sign up
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] leading-relaxed text-white/55">
                      Local cache fallback active (<span className="font-mono">~/.mayra/config.json</span> +{' '}
                      <span className="font-mono">localStorage</span>). Set{' '}
                      <span className="font-mono">VITE_SUPABASE_URL</span> &amp;{' '}
                      <span className="font-mono">VITE_SUPABASE_ANON_KEY</span> to sync via RLS.
                    </p>
                  )}
                  {supaMsg && <p className="text-[11px] text-white/75">{supaMsg}</p>}
                </div>
              </section>
            </>
          )}

          {/* TAB: LOOK & PRIVACY */}
          {activeTab === 'privacy' && (
            <>
              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-white/55">
                  Ambient Aura
                </h3>
                <div className="grid grid-cols-2 gap-2.5">
                  {AMBIENT_MOODS.map((mood) => {
                    const selected = mood.id === ambientMood;
                    return (
                      <button
                        key={mood.id}
                        type="button"
                        onClick={() => onSelectMood(mood.id)}
                        aria-pressed={selected}
                        className={`flex min-h-[68px] flex-col justify-between rounded-2xl border p-3.5 text-left transition-all cursor-pointer ${
                          selected
                            ? 'border-white/30 bg-white/[0.11] ring-1 ring-white/15'
                            : 'border-white/[0.07] bg-white/[0.025] hover:bg-white/[0.055]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <span
                            aria-hidden="true"
                            className="h-4 w-4 rounded-full shadow-md"
                            style={{
                              background: `linear-gradient(135deg, ${mood.primaryHex}, ${mood.secondaryHex})`,
                            }}
                          />
                          {selected && <Check className="h-3.5 w-3.5 text-white" aria-hidden="true" />}
                        </div>
                        <p className="mt-2 text-sm font-medium text-white">{mood.label}</p>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/55">
                    <Brain className="h-3.5 w-3.5 text-pink-300" aria-hidden="true" />
                    <span>Local Memory &amp; Privacy</span>
                  </h3>
                  {memoryStatus && (
                    <span className="font-mono text-[10.5px] text-white/50">
                      {memoryStatus.factCount} facts · {memoryStatus.turnCount} turns
                    </span>
                  )}
                </div>
                <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
                  <button
                    type="button"
                    onClick={() => void handleToggleMemoryPause()}
                    disabled={!memoryStatus}
                    className={`flex min-h-[40px] w-full items-center justify-between rounded-xl border px-3.5 text-xs font-medium cursor-pointer ${
                      memoryStatus?.paused
                        ? 'border-amber-300/30 bg-amber-400/14 text-amber-100'
                        : 'border-teal-300/25 bg-teal-400/10 text-teal-100'
                    }`}
                  >
                    <span>
                      {memoryStatus?.paused ? 'Memory Paused' : 'Recording (~/.mayra/memory)'}
                    </span>
                    <span className="text-[11px] underline opacity-85">
                      {memoryStatus?.paused ? 'Resume' : 'Pause'}
                    </span>
                  </button>
                  <form onSubmit={(e) => void handleForgetTopic(e)} className="flex gap-2">
                    <input
                      type="text"
                      value={forgetInput}
                      onChange={(e) => setForgetInput(e.target.value)}
                      placeholder="/forget topic…"
                      aria-label="Forget topic from local memory"
                      className="min-h-[38px] flex-1 rounded-xl border border-white/10 bg-black/35 px-3 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!forgetInput.trim()}
                      className="flex min-h-[38px] items-center gap-1 rounded-xl border border-rose-300/25 bg-rose-500/18 px-3 text-xs font-medium text-rose-100 hover:bg-rose-500/28 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Forget</span>
                    </button>
                  </form>
                  {memoryMsg && <p className="text-[11px] text-white/70">{memoryMsg}</p>}
                  <p className="text-[10.5px] leading-relaxed text-white/45">
                    API keys, tokens, OTPs, and passwords are never written to memory logs.
                  </p>
                </div>
              </section>

              <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025]">
                <button
                  type="button"
                  onClick={() => setShowToolsList((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-3 text-xs font-semibold text-white/80 hover:text-white cursor-pointer"
                >
                  <span>Hands-Free Actions ({MYRAA_TOOL_DEFINITIONS.length})</span>
                  {showToolsList ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </button>
                {showToolsList && (
                  <div className="divide-y divide-white/[0.06] border-t border-white/[0.06] px-4">
                    {MYRAA_TOOL_DEFINITIONS.map((tool) => (
                      <div key={tool.name} className="py-2.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-xs font-medium text-white/95">{tool.label}</p>
                          <span className="text-[10.5px] text-white/40">{tool.examplePhrase}</span>
                        </div>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-white/55">{tool.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {recentActions.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-white/55">
                    Recent Actions
                  </h3>
                  <div className="space-y-1.5">
                    {recentActions.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-white/90">{item.title}</p>
                          <p className="truncate text-[11px] text-white/50">{item.subtitle}</p>
                        </div>
                        {item.url && (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open ${item.subtitle}`}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
