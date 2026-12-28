import { useCallback, useEffect, useState } from 'react';
import { Coffee, Lock, LockOpen, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { subscribeSseEvent } from '../core/EventBus';

interface PendingWarning {
  kind: 'app' | 'tab';
  target: string;
  app?: string;
  secondsLeft: number;
  warningText?: string;
}

interface YtGateState {
  status: 'REVIEWING' | 'ALLOWED' | 'BLOCKED' | 'HOLD_FOR_REVIEW';
  key?: string;
  videoId?: string | null;
  url?: string;
  title?: string;
  channel?: string;
  reason?: string;
  summary?: string;
  warningText?: string;
}

interface FocusStatus {
  enabled: boolean;
  enforcing: boolean;
  mode: string;
  activeWindow?: string | null;
  breakRemainingSeconds?: number;
  unlockRemainingSeconds?: number;
  unlockCooldownRemainingSeconds?: number;
  pendingWarning?: PendingWarning | null;
  lastYtGate?: YtGateState | null;
  locked?: boolean;
  locked_until?: string | null;
  remaining_seconds?: number;
  remaining_human?: string | null;
}

interface FocusGuardHudProps {
  onSpeakWarning?: (text: string) => void;
  hideTrigger?: boolean;
}

function formatShortTimer(totalSec = 0): string {
  const s = Math.max(0, Math.round(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function FocusGuardHud({ onSpeakWarning, hideTrigger = false }: FocusGuardHudProps) {
  const [status, setStatus] = useState<FocusStatus>({
    enabled: false,
    enforcing: false,
    mode: 'off',
    pendingWarning: null,
  });
  const [panelOpen, setPanelOpen] = useState(false);
  const [unlockReason, setUnlockReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/macos/focus/status');
      const data = (await res.json()) as Partial<FocusStatus>;
      setStatus((prev) => ({ ...prev, ...data }));
    } catch {
      // ignore transient poll
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    const unsubs = [
      subscribeSseEvent('focus_status', (raw) => {
        try {
          const data = JSON.parse(String(raw.data)) as Partial<FocusStatus>;
          setStatus((prev) => ({ ...prev, ...data }));
        } catch {
          // ignore
        }
      }),
      subscribeSseEvent('focus_warning', (raw) => {
        try {
          const w = JSON.parse(String(raw.data)) as PendingWarning;
          setStatus((prev) => ({ ...prev, pendingWarning: w }));
          if (w.warningText) onSpeakWarning?.(w.warningText);
        } catch {
          // ignore
        }
      }),
      subscribeSseEvent('focus_countdown', (raw) => {
        try {
          const w = JSON.parse(String(raw.data)) as PendingWarning;
          setStatus((prev) => ({ ...prev, pendingWarning: w }));
        } catch {
          // ignore
        }
      }),
      subscribeSseEvent('focus_warning_cleared', () => {
        setStatus((prev) => ({ ...prev, pendingWarning: null }));
      }),
      subscribeSseEvent('focus_enforced', (raw) => {
        try {
          const evt = JSON.parse(String(raw.data)) as { kind?: string; warningText?: string };
          if (evt.kind === 'yt_tab' && evt.warningText) {
            onSpeakWarning?.(evt.warningText);
          }
        } catch {
          // ignore
        }
        setStatus((prev) => ({ ...prev, pendingWarning: null }));
      }),
      subscribeSseEvent('yt_gate', (raw) => {
        try {
          const g = JSON.parse(String(raw.data)) as YtGateState;
          setStatus((prev) => ({ ...prev, lastYtGate: g }));
          if (g.status === 'BLOCKED' && g.warningText) {
            onSpeakWarning?.(g.warningText);
          }
        } catch {
          // ignore
        }
      }),
      subscribeSseEvent('focus_lock', (raw) => {
        try {
          const l = JSON.parse(String(raw.data)) as {
            locked?: boolean;
            locked_until?: string | null;
            remaining_seconds?: number;
            remaining_human?: string | null;
            speechText?: string;
            blockedAction?: string;
          };
          setStatus((prev) => ({
            ...prev,
            locked: Boolean(l.locked),
            locked_until: l.locked_until ?? null,
            remaining_seconds: l.remaining_seconds ?? 0,
            remaining_human: l.remaining_human ?? null,
          }));
          if (l.speechText) {
            setFeedback(l.speechText);
            onSpeakWarning?.(l.speechText);
          }
        } catch {
          // ignore
        }
      }),
    ];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [fetchStatus, onSpeakWarning]);

  const toggleFocus = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/macos/focus/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !status.enabled }),
      });
      const data = (await res.json()) as Partial<FocusStatus> & { error?: string; speechText?: string };
      setStatus((prev) => ({ ...prev, ...data }));
      if (res.status === 423) {
        setFeedback(data.speechText || data.error || 'Focus Mode is hard-locked.');
      }
    } finally {
      setBusy(false);
    }
  }, [status.enabled]);

  const startBreak = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/macos/focus/break', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes: 10 }),
      });
      const data = (await res.json()) as Partial<FocusStatus>;
      setStatus((prev) => ({ ...prev, ...data }));
      setFeedback('10 min break started — Focus Guard paused.');
    } finally {
      setBusy(false);
    }
  }, []);

  const triggerEmergencyUnlock = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/macos/focus/emergency-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: unlockReason.trim() || 'urgent work' }),
      });
      const data = (await res.json()) as Partial<FocusStatus> & { ok?: boolean; error?: string };
      if (!data.ok) {
        setFeedback(data.error || 'Emergency Unlock is on cooldown.');
      } else {
        setStatus((prev) => ({ ...prev, ...data }));
        setUnlockReason('');
        setFeedback('Emergency Unlock logged & active.');
      }
    } finally {
      setBusy(false);
    }
  }, [unlockReason]);

  const sendYtDecision = useCallback(async (decision: 'allow' | 'block') => {
    const key = status.lastYtGate?.key || status.lastYtGate?.videoId || status.lastYtGate?.url;
    if (!key) return;
    setBusy(true);
    try {
      await fetch('/api/macos/focus/yt-decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, decision }),
      });
      setStatus((prev) => ({
        ...prev,
        lastYtGate: prev.lastYtGate
          ? { ...prev.lastYtGate, status: decision === 'allow' ? 'ALLOWED' : 'BLOCKED' }
          : null,
      }));
    } finally {
      setBusy(false);
    }
  }, [status.lastYtGate]);

  const pillLabel = status.locked
    ? `LOCKED · ${status.remaining_human || formatShortTimer(status.remaining_seconds)}`
    : status.mode === 'break'
      ? `Break ${formatShortTimer(status.breakRemainingSeconds)}`
      : status.mode === 'emergency_unlock'
        ? `Unlocked ${formatShortTimer(status.unlockRemainingSeconds)}`
        : status.enforcing
          ? 'Focus: ON'
          : 'Focus: OFF';

  const pillTone = status.locked
    ? 'text-rose-100 border-rose-300/40 bg-rose-500/18'
    : status.mode === 'break' || status.mode === 'emergency_unlock'
      ? 'text-amber-100 border-amber-300/30 bg-amber-400/14'
      : status.enforcing
        ? 'text-emerald-100 border-emerald-300/35 bg-emerald-400/14'
        : 'text-white/65 border-white/10';

  const warning = status.pendingWarning;
  const cooldownRem = status.unlockCooldownRemainingSeconds ?? 0;

  return (
    <>
      {/* Top-Bar Focus Guard Pill (hidden when controls live in Settings drawer) */}
      {!hideTrigger && (
        <button
          type="button"
          onClick={() => setPanelOpen((o) => !o)}
          aria-expanded={panelOpen}
          data-testid="myraa-focus-guard-badge"
          className={`glass-surface flex min-h-[44px] items-center justify-center gap-2 rounded-2xl border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:text-white cursor-pointer ${pillTone}`}
        >
          {status.locked ? (
            <Lock className="h-3.5 w-3.5 shrink-0 text-rose-300" aria-hidden="true" />
          ) : status.enforcing ? (
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-300" aria-hidden="true" />
          ) : (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="hidden md:inline">{pillLabel}</span>
          <span className="md:hidden">{status.enforcing ? 'Focus' : 'Guard'}</span>
        </button>
      )}

      {/* Controls Popover */}
      {panelOpen && (
        <aside
          aria-label="Study Focus Guard controls"
          data-testid="myraa-focus-guard-panel"
          className="fixed right-4 top-20 z-40 w-[min(92vw,340px)] rounded-2xl border border-white/15 bg-[#0C101B]/96 p-4 shadow-[0_20px_64px_rgba(0,0,0,0.8)] backdrop-blur-2xl animate-myraa-enter"
        >
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-300" aria-hidden="true" />
              <span className="text-xs font-semibold text-white">Study Focus Guard</span>
            </div>
            <button
              type="button"
              onClick={() => setPanelOpen(false)}
              aria-label="Close Focus Guard panel"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-3 space-y-2.5 text-xs">
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void toggleFocus()}
                className={`flex-1 rounded-xl px-3 py-2 font-semibold cursor-pointer ${
                  status.enabled
                    ? 'bg-emerald-400/22 text-emerald-100 border border-emerald-300/35'
                    : 'bg-white/10 text-white hover:bg-white/16 border border-white/12'
                }`}
              >
                {status.enabled ? 'Turn Focus OFF' : 'Start Focus Mode'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void startBreak()}
                className="flex items-center gap-1.5 rounded-xl border border-amber-300/25 bg-amber-400/12 px-3 py-2 font-medium text-amber-100 hover:bg-amber-400/22 cursor-pointer"
              >
                <Coffee className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Break</span>
              </button>
            </div>

            {status.locked ? (
              <div className="space-y-1.5 rounded-xl border border-rose-300/30 bg-rose-500/12 p-3 text-[11px] text-rose-100">
                <div className="flex items-center gap-1.5 font-semibold">
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>LOCKED · {status.remaining_human || 'active'} remaining</span>
                </div>
                <p className="text-[10.5px] text-rose-100/80 leading-relaxed">
                  Early disable &amp; casual UI unlock are blocked. Emergency escape requires CLI override logged to{' '}
                  <span className="font-mono">~/.mayra/focus_audit.log</span>:
                </p>
                <pre className="overflow-x-auto rounded-lg bg-black/45 p-2 font-mono text-[9.5px] text-white/85">
                  python3 scripts/focus_lock.py unlock --confirm CONFIRM_EMERGENCY_UNLOCK --reason &quot;urgent&quot;
                </pre>
              </div>
            ) : (
              <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-white/45">
                  Emergency Unlock (logged)
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={unlockReason}
                    onChange={(e) => setUnlockReason(e.target.value)}
                    placeholder="Reason (e.g. urgent call)…"
                    className="min-w-0 flex-1 rounded-lg border border-white/12 bg-black/35 px-2.5 py-1.5 text-[11px] text-white outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy || cooldownRem > 0}
                    onClick={() => void triggerEmergencyUnlock()}
                    className="flex shrink-0 items-center gap-1 rounded-lg border border-rose-300/25 bg-rose-500/18 px-2.5 py-1.5 text-[11px] font-medium text-rose-100 hover:bg-rose-500/28 disabled:opacity-45 cursor-pointer"
                  >
                    <LockOpen className="h-3 w-3" aria-hidden="true" />
                    <span>{cooldownRem > 0 ? formatShortTimer(cooldownRem) : 'Unlock'}</span>
                  </button>
                </div>
              </div>
            )}

            {feedback && (
              <p className="rounded-lg bg-white/[0.06] px-2.5 py-1.5 text-[11px] text-white/80">
                {feedback}
              </p>
            )}

            <p className="text-[10.5px] leading-relaxed text-white/45">
              Allows Code, Antigravity, Terminal, IIT Madras, DSA (LeetCode/GFG/Codeforces), and docs.
              Config: <span className="font-mono">~/.mayra/focus_config.json</span>
            </p>
          </div>
        </aside>
      )}

      {/* YouTube Study Gate HOLD_FOR_REVIEW Card (one-word approval) */}
      {status.lastYtGate?.status === 'HOLD_FOR_REVIEW' && (
        <aside
          aria-live="polite"
          data-testid="myraa-yt-review-card"
          className="fixed left-1/2 top-20 z-50 w-[min(92vw,420px)] -translate-x-1/2 rounded-2xl border border-amber-300/35 bg-[#121018]/96 p-4 shadow-[0_24px_70px_rgba(0,0,0,0.85)] backdrop-blur-2xl animate-myraa-enter"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-amber-200">
                YT Gate · HOLD_FOR_REVIEW
              </p>
              <p className="mt-1 truncate text-sm font-semibold text-white">
                {status.lastYtGate.title || 'YouTube Video'}
              </p>
              {status.lastYtGate.channel && (
                <p className="text-[11px] text-white/55">{status.lastYtGate.channel}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setStatus((prev) => ({ ...prev, lastYtGate: null }))}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 cursor-pointer"
              aria-label="Dismiss YouTube review card"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-2 rounded-xl bg-white/[0.04] p-2.5 text-[11px] leading-relaxed text-white/80">
            {status.lastYtGate.summary || status.lastYtGate.reason}
          </p>
          <div className="mt-3 flex gap-2 text-xs">
            <button
              type="button"
              disabled={busy}
              onClick={() => void sendYtDecision('allow')}
              className="flex-1 rounded-xl border border-emerald-300/30 bg-emerald-400/18 py-2 font-semibold text-emerald-100 hover:bg-emerald-400/28 cursor-pointer"
            >
              Allow
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void sendYtDecision('block')}
              className="flex-1 rounded-xl border border-rose-300/30 bg-rose-500/20 py-2 font-semibold text-rose-100 hover:bg-rose-500/30 cursor-pointer"
            >
              Block
            </button>
          </div>
          <p className="mt-2 text-[10px] text-white/45">
            One-word approval required — or use Emergency Unlock for logged overrides.
          </p>
        </aside>
      )}

      {/* 10-Second Countdown Enforcement Warning Overlay */}
      {warning && (
        <aside
          aria-live="assertive"
          data-testid="myraa-focus-warning"
          className="fixed left-1/2 top-20 z-50 w-[min(92vw,420px)] -translate-x-1/2 rounded-2xl border border-rose-300/40 bg-[#180C12]/96 p-4 shadow-[0_24px_70px_rgba(0,0,0,0.85)] backdrop-blur-2xl animate-myraa-enter"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-rose-200">
                Study Focus Guard Alert
              </p>
              <p className="mt-1 text-sm font-semibold text-white">
                {warning.kind === 'app'
                  ? `Quitting ${warning.target} in ${warning.secondsLeft}s`
                  : `Redirecting ${warning.target} in ${warning.secondsLeft}s`}
              </p>
            </div>
            <span className="rounded-lg bg-rose-500/25 px-2.5 py-1 font-mono text-sm font-bold text-rose-100 tabular-nums">
              {warning.secondsLeft}s
            </span>
          </div>

          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-gradient-to-r from-rose-400 to-amber-300 transition-all duration-300"
              style={{ width: `${Math.max(0, Math.min(100, warning.secondsLeft * 10))}%` }}
            />
          </div>

          <div className="mt-3 flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => void startBreak()}
              className="flex-1 rounded-xl border border-amber-300/30 bg-amber-400/16 py-1.5 font-medium text-amber-100 hover:bg-amber-400/26 cursor-pointer"
            >
              10m Break
            </button>
            <button
              type="button"
              disabled={cooldownRem > 0}
              onClick={() => void triggerEmergencyUnlock()}
              className="flex-1 rounded-xl border border-white/15 bg-white/10 py-1.5 font-medium text-white hover:bg-white/18 disabled:opacity-45 cursor-pointer"
            >
              Emergency Unlock
            </button>
          </div>
        </aside>
      )}
    </>
  );
}
