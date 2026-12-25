import { useEffect, useState } from 'react';
import { Brain, Check, Cloud, Code2, Coffee, ExternalLink, FolderOpen, Lock, LogOut, ShieldCheck, Trash2, X } from 'lucide-react';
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
  recentActions: ToolActionNotice[];
  onSelectVoice: (voice: VoiceOptionId) => void;
  onSelectConversationMode: (mode: ConversationMode) => void;
  onSelectMood: (mood: AmbientMood) => void;
  onSelectMode?: (mode: MayraMode) => void;
  onOpenWorkspace?: () => void;
  onVisionAnswer?: (answer: string) => void;
  onRecalibrate?: () => void;
  onClose: () => void;
}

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
  recentActions,
  onSelectVoice,
  onSelectConversationMode,
  onSelectMood,
  onSelectMode,
  onOpenWorkspace,
  onVisionAnswer,
  onRecalibrate,
  onClose,
}: CompanionDrawerProps) {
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
      const [modeRes, focusRes, profRes] = await Promise.all([
        fetch('/api/macos/persona').then((r) => r.json()).catch(() => null),
        fetch('/api/macos/focus/status').then((r) => r.json()).catch(() => null),
        fetch('/api/macos/profile').then((r) => r.json()).catch(() => null),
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
      const ed = String(profRes?.profile?.default_code_editor || '').toLowerCase();
      setEditorPref(ed.includes('anti') ? 'antigravity' : 'vscode');
    } catch {
      // ignore transient load failure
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
          setSupaMsg(`Signed in as ${res.session.user.email || res.session.user.id}`);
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
          if (res.session) setSupaSession(res.session);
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
    setSupaSession(null);
    setSupaMsg('Signed out — local cache fallback active.');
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
      if (event.key === 'Escape') {
        onClose();
      }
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
      aria-label="Myraa voice and capabilities settings"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close voice settings backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity cursor-default"
      />

      {/* Frosted glass drawer (bottom sheet on mobile, right panel on desktop) */}
      <div className="relative z-10 flex max-h-[86dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-white/12 bg-[#0B0D14]/92 backdrop-blur-2xl sm:max-h-full sm:w-[400px] sm:rounded-l-3xl sm:rounded-tr-none sm:border-l sm:border-t-0 animate-myraa-enter">
        {/* Mobile grab affordance */}
        <div className="mx-auto mt-3 h-1 w-10 rounded-full bg-white/20 sm:hidden" aria-hidden="true" />

        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <div>
            <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-white">
              Settings
            </h2>
            <p className="text-xs text-white/55">
              Mode, Focus Lock, YT Gate, Voice &amp; Editor
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close voice and capabilities drawer"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-white/65 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-7 overflow-y-auto px-6 py-5">
          {/* 2-Mode System: Normal / Boss | GF */}
          <section aria-labelledby="mode-heading" className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="mode-heading" className="text-sm font-medium text-white">
                Mode
              </h3>
              <span className="font-mono text-[10.5px] text-white/50">
                {modeState.focus_lock_enforced ? 'Locked → Normal / Boss' : '~/.mayra/persona.json'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'normal' as const, label: 'Normal / Boss', desc: 'Sharp, no pet names' },
                  { id: 'gf' as const, label: 'GF', desc: 'Warm & playful' },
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
                    className={`rounded-2xl border p-3 text-left transition-colors cursor-pointer disabled:opacity-45 ${
                      selected
                        ? m.id === 'gf'
                          ? 'border-pink-300/40 bg-pink-400/16 text-white'
                          : 'border-teal-300/35 bg-teal-400/14 text-white'
                        : 'border-white/[0.08] bg-white/[0.025] text-white/75 hover:bg-white/[0.055]'
                    }`}
                  >
                    <p className="text-xs font-semibold">{m.label}</p>
                    <p className="mt-0.5 text-[10.5px] text-white/55">{m.desc}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Focus Lock & YT Gate */}
          <section aria-labelledby="focus-heading" className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="focus-heading" className="flex items-center gap-1.5 text-sm font-medium text-white">
                {focusState.locked ? (
                  <Lock className="h-4 w-4 text-rose-300" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-4 w-4 text-emerald-300" aria-hidden="true" />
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
            <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5 text-xs">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleFocusAction('toggle')}
                  className={`flex-1 rounded-xl border py-2 font-medium cursor-pointer ${
                    focusState.enforcing
                      ? 'border-emerald-300/35 bg-emerald-400/18 text-emerald-100'
                      : 'border-white/12 bg-white/10 text-white hover:bg-white/16'
                  }`}
                >
                  {focusState.enforcing ? 'Focus OFF' : 'Start Focus'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleFocusAction('break')}
                  disabled={focusState.locked}
                  className="flex items-center gap-1 rounded-xl border border-amber-300/25 bg-amber-400/12 px-3 py-2 text-amber-100 disabled:opacity-45 cursor-pointer"
                >
                  <Coffee className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>10m</span>
                </button>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleFocusAction('lock1h')}
                  className="flex-1 rounded-xl border border-rose-300/25 bg-rose-500/12 py-1.5 text-[11px] font-medium text-rose-100 hover:bg-rose-500/20 cursor-pointer"
                >
                  Lock 1h
                </button>
                <button
                  type="button"
                  onClick={() => void handleFocusAction('lock2h')}
                  className="flex-1 rounded-xl border border-rose-300/25 bg-rose-500/12 py-1.5 text-[11px] font-medium text-rose-100 hover:bg-rose-500/20 cursor-pointer"
                >
                  Lock 2h
                </button>
              </div>
              {focusState.lastYtGate?.status && (
                <p className="rounded-lg bg-black/35 px-2.5 py-1.5 font-mono text-[10.5px] text-white/75">
                  YT Gate: {focusState.lastYtGate.status}
                  {focusState.lastYtGate.title ? ` — ${focusState.lastYtGate.title}` : ''}
                </p>
              )}
              {focusState.locked && (
                <p className="text-[10px] leading-relaxed text-rose-200/80">
                  CLI escape only: <span className="font-mono">focus_lock.py unlock --confirm CONFIRM_EMERGENCY_UNLOCK</span>
                </p>
              )}
            </div>
          </section>

          {/* Workspace & Editor (vscode / antigravity) */}
          <section aria-labelledby="editor-heading" className="space-y-2.5">
            <h3 id="editor-heading" className="flex items-center gap-1.5 text-sm font-medium text-white">
              <Code2 className="h-4 w-4 text-sky-300" aria-hidden="true" />
              <span>Workspace &amp; Editor</span>
            </h3>
            <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5 text-xs">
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
                    className={`rounded-xl border py-2 font-medium cursor-pointer ${
                      editorPref === ed.id
                        ? 'border-sky-300/35 bg-sky-400/16 text-sky-100'
                        : 'border-white/10 bg-white/[0.03] text-white/70 hover:bg-white/[0.07]'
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
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/12 bg-white/[0.05] py-2 font-medium text-white/85 hover:bg-white/12 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{workspaceLabel || 'Open MacBook Workspace'}</span>
                </button>
              )}
              <div className="pt-1">
                <ScreenShareBadge onVisionAnswer={onVisionAnswer} />
              </div>
            </div>
          </section>

          {settingsNote && (
            <p className="rounded-xl border border-white/12 bg-white/[0.06] px-3 py-2 text-[11px] text-white/85">
              {settingsNote}
            </p>
          )}

          {/* Human Conversation Rhythm */}
          <section aria-labelledby="rhythm-heading">
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <h3 id="rhythm-heading" className="text-sm font-medium text-white">
                Human Rhythm
              </h3>
              <span className="text-xs text-white/50">Live behavior</span>
            </div>
            <div className="space-y-2">
              {CONVERSATION_MODES.map((option) => {
                const selected = option.id === conversationMode;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => onSelectConversationMode(option.id)}
                    aria-pressed={selected}
                    className={`flex min-h-[52px] w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 cursor-pointer ${
                      selected
                        ? 'border-white/25 bg-white/[0.09] text-white'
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

          {/* Voice Persona Selection */}
          <section aria-labelledby="voice-heading">
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <h3 id="voice-heading" className="text-sm font-medium text-white">
                Voice Timbre
              </h3>
              {isLive && (
                <span className="text-xs text-white/50">Applies on reconnect</span>
              )}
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
                    className={`flex min-h-[52px] w-full items-center justify-between rounded-2xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 cursor-pointer ${
                      selected
                        ? 'border-white/25 bg-white/[0.09] text-white'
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

          {/* Ambient Aura Selector */}
          <section aria-labelledby="mood-heading">
            <h3 id="mood-heading" className="mb-3 text-sm font-medium text-white">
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
                    className={`flex min-h-[60px] flex-col justify-between rounded-2xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 cursor-pointer ${
                      selected
                        ? 'border-white/28 bg-white/[0.095]'
                        : 'border-white/[0.07] bg-white/[0.025] hover:bg-white/[0.055]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <span
                        aria-hidden="true"
                        className="h-3 w-3 rounded-full"
                        style={{
                          background: `linear-gradient(135deg, ${mood.primaryHex}, ${mood.secondaryHex})`,
                        }}
                      />
                      {selected && <Check className="h-3.5 w-3.5 text-white" aria-hidden="true" />}
                    </div>
                    <div className="mt-2">
                      <p className="text-sm font-medium text-white whitespace-nowrap">{mood.label}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Voice Calibration (One-Time Persistence + On-Demand Re-calibrate) */}
          <section aria-labelledby="calibration-heading" className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="calibration-heading" className="text-sm font-medium text-white">
                Galaxy Calibration
              </h3>
              <span className="font-mono text-[11px] text-white/50">
                {isCalibrating
                  ? 'Calibrating…'
                  : calibrated
                    ? supaSession
                      ? 'Synced (Supabase + local)'
                      : 'Saved (local cache)'
                    : 'Pending'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5">
              <p className="text-[11.5px] leading-snug text-white/65">
                Normal launches skip the slow intro and start listening right away.
              </p>
              <button
                type="button"
                disabled={isCalibrating || !onRecalibrate}
                onClick={() => {
                  onClose();
                  onRecalibrate?.();
                }}
                data-testid="myraa-recalibrate-button"
                className="shrink-0 rounded-xl border border-teal-300/30 bg-teal-400/14 px-3 py-2 text-xs font-medium text-teal-100 hover:bg-teal-400/24 disabled:opacity-45 cursor-pointer"
              >
                {isCalibrating ? 'Running…' : 'Re-calibrate'}
              </button>
            </div>
          </section>

          {/* Supabase Auth & Cloud Settings Sync (RLS user_settings) */}
          <section aria-labelledby="supabase-heading" className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="supabase-heading" className="flex items-center gap-1.5 text-sm font-medium text-white">
                <Cloud className="h-4 w-4 text-teal-300" aria-hidden="true" />
                <span>Supabase Auth</span>
              </h3>
              <span className="font-mono text-[10.5px] text-white/50">
                {supaSession ? 'Signed in' : supaConfigured ? 'RLS ready' : 'Local fallback'}
              </span>
            </div>
            <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3.5 text-xs">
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
                    className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
                  />
                  <input
                    type="password"
                    value={supaPassword}
                    onChange={(e) => setSupaPassword(e.target.value)}
                    placeholder="Password"
                    aria-label="Supabase password"
                    className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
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
                  <span className="font-mono">VITE_SUPABASE_URL</span> and{' '}
                  <span className="font-mono">VITE_SUPABASE_ANON_KEY</span> to enable cloud sync with RLS{' '}
                  <span className="font-mono">user_settings</span>.
                </p>
              )}
              {supaMsg && <p className="text-[11px] text-white/75">{supaMsg}</p>}
            </div>
          </section>

          {/* Permanent Local Memory & Privacy Controls */}
          <section aria-labelledby="memory-heading" className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="memory-heading" className="flex items-center gap-1.5 text-sm font-medium text-white">
                <Brain className="h-4 w-4 text-pink-300" aria-hidden="true" />
                <span>Local Memory &amp; Privacy</span>
              </h3>
              {memoryStatus && (
                <span className="font-mono text-[11px] text-white/50">
                  {memoryStatus.factCount} facts · {memoryStatus.turnCount} turns
                </span>
              )}
            </div>

            <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
              <button
                type="button"
                onClick={() => void handleToggleMemoryPause()}
                disabled={!memoryStatus}
                className={`flex min-h-[42px] w-full items-center justify-between rounded-xl border px-3.5 text-xs font-medium transition-colors cursor-pointer ${
                  memoryStatus?.paused
                    ? 'border-amber-300/30 bg-amber-400/14 text-amber-100'
                    : 'border-teal-300/25 bg-teal-400/10 text-teal-100'
                }`}
              >
                <span>
                  {memoryStatus?.paused
                    ? 'Memory Paused (Not Saving)'
                    : 'Recording Memory (~/.mayra/memory)'}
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
                  className="min-h-[38px] flex-1 rounded-xl border border-white/10 bg-black/30 px-3 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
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

              {memoryMsg && (
                <p className="text-[11px] leading-relaxed text-white/70">{memoryMsg}</p>
              )}
              <p className="text-[10.5px] leading-relaxed text-white/45">
                Secrets, API keys, tokens, OTPs, and passwords are automatically redacted and never written to disk.
              </p>
            </div>
          </section>

          {/* Live Voice Tools */}
          <section aria-labelledby="tools-heading">
            <h3 id="tools-heading" className="mb-3 text-sm font-medium text-white">
              Hands-Free Actions
            </h3>
            <div className="divide-y divide-white/[0.06] border-t border-b border-white/[0.06]">
              {MYRAA_TOOL_DEFINITIONS.map((tool) => (
                <div key={tool.name} className="py-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-sm font-medium text-white/95">{tool.label}</p>
                    <span className="text-xs text-white/45">{tool.examplePhrase}</span>
                  </div>
                  <p className="mt-0.5 text-xs leading-relaxed text-white/55">{tool.summary}</p>
                </div>
              ))}
            </div>
          </section>

          {/* Recent Tool Executions (if any occurred in this session) */}
          {recentActions.length > 0 && (
            <section aria-labelledby="recent-actions-heading">
              <h3 id="recent-actions-heading" className="mb-3 text-sm font-medium text-white">
                Recent Actions
              </h3>
              <div className="space-y-2">
                {recentActions.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-white/90">{item.title}</p>
                      <p className="truncate text-xs text-white/50">{item.subtitle}</p>
                    </div>
                    {item.url && (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open ${item.subtitle}`}
                        className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg text-white/70 transition-colors hover:bg-white/10 hover:text-white"
                      >
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
