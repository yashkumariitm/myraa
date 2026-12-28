import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Loader2,
  MinusCircle,
  Square,
  X,
  XCircle,
} from 'lucide-react';

import { subscribeSseEvent } from '../core/EventBus';

export interface TelemetryStep {
  event: 'run_step';
  run_id: string;
  tool: string;
  phase: 'intent' | 'resolve' | 'launch' | 'wait_focus' | 'act' | 'rendering' | 'verify' | 'done' | 'error';
  detail: string;
  status: 'running' | 'ok' | 'skipped' | 'error' | 'cancelled';
  ts: string;
}

const PHASE_LABELS: Record<TelemetryStep['phase'], string> = {
  intent: 'Intent',
  resolve: 'Resolve',
  launch: 'Launch',
  wait_focus: 'Focus',
  act: 'Act',
  rendering: 'Rendering',
  verify: 'Verify',
  done: 'Done',
  error: 'Error',
};

function mapPhaseToAvatarState(
  step: TelemetryStep
): 'idle' | 'listening' | 'speaking' {
  if (step.phase === 'done' || step.phase === 'error' || step.status === 'cancelled') {
    return 'idle';
  }
  if (step.phase === 'act' || step.phase === 'launch' || step.phase === 'rendering') {
    return 'speaking';
  }
  return 'listening';
}

export function TelemetryHud({ onCancelAll }: { onCancelAll?: () => void }) {
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [toolName, setToolName] = useState<string>('');
  const [steps, setSteps] = useState<TelemetryStep[]>([]);
  const [visible, setVisible] = useState(false);
  const [ytGate, setYtGate] = useState<{ status: string; title?: string } | null>(null);
  const [lockBadge, setLockBadge] = useState<{ locked: boolean; remaining?: string } | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const scheduleAutoHide = useCallback((ms = 4800) => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      setVisible(false);
      hideTimerRef.current = null;
    }, ms);
  }, []);

  const triggerCancel = useCallback(async () => {
    onCancelAll?.();
    try {
      await fetch('/api/macos/runs/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: activeRunId ?? undefined, source: 'esc_key' }),
      });
    } catch {
      // ignore network race on cancel
    }
    if (typeof window !== 'undefined' && window.avatarAPI) {
      window.avatarAPI.setState({ state: 'idle', text: 'Cancelled.' });
    }
    scheduleAutoHide(1800);
  }, [activeRunId, onCancelAll, scheduleAutoHide]);

  // Global Esc kill switch when a telemetry trace is active
  useEffect(() => {
    if (!visible) return;
    const isRunning = steps.some((s) => s.status === 'running') && !steps.some((s) => s.phase === 'done' || s.phase === 'error');
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isRunning) {
          void triggerCancel();
        } else {
          setVisible(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, steps, triggerCancel]);

  // Subscribe to unified local SSE stream via shared single EventSource multiplexer
  useEffect(() => {
    const handleRunStep = (raw: MessageEvent) => {
      try {
        const evt = JSON.parse(String(raw.data)) as TelemetryStep;
        if (evt.event !== 'run_step' || !evt.run_id) return;

        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }

        setVisible(true);
        setToolName(evt.tool || 'myraa');
        setActiveRunId((prev) => {
          if (prev !== evt.run_id) {
            setSteps([evt]);
            return evt.run_id;
          }
          setSteps((old) => {
            const updated = [...old];
            // Replace trailing running step of same phase so sub-steps transition cleanly
            const matchIdx = updated.findIndex(
              (item) => item.phase === evt.phase && item.status === 'running' && evt.status !== 'running'
            );
            if (matchIdx >= 0) {
              updated[matchIdx] = evt;
            } else {
              updated.push(evt);
            }
            return updated.slice(-8);
          });
          return prev;
        });

        // Bind live step status directly to window.avatarAPI.setState({ state, text })
        if (typeof window !== 'undefined' && window.avatarAPI) {
          window.avatarAPI.setState({
            state: mapPhaseToAvatarState(evt),
            text: `[${PHASE_LABELS[evt.phase] || evt.phase}] ${evt.detail}`,
          });
        }

        if (evt.phase === 'done' || evt.phase === 'error' || evt.status === 'cancelled') {
          scheduleAutoHide(evt.phase === 'error' ? 7000 : 4800);
        }
      } catch {
        // Ignore malformed SSE events
      }
    };

    const unsubStep = subscribeSseEvent('run_step', handleRunStep);
    const unsubYtGate = subscribeSseEvent('yt_gate', (raw) => {
      try {
        const g = JSON.parse(String(raw.data)) as { status?: string; title?: string };
        if (g.status) {
          setYtGate({ status: g.status, title: g.title });
          setVisible(true);
        }
      } catch {
        // ignore
      }
    });
    const unsubLock = subscribeSseEvent('focus_lock', (raw) => {
      try {
        const l = JSON.parse(String(raw.data)) as { locked?: boolean; remaining_human?: string };
        if (l.locked) {
          setLockBadge({ locked: true, remaining: l.remaining_human });
          setVisible(true);
        } else {
          setLockBadge(null);
        }
      } catch {
        // ignore
      }
    });
    const unsubCancel = subscribeSseEvent('run_cancelled', () => {
      if (typeof window !== 'undefined' && window.avatarAPI) {
        window.avatarAPI.setState({ state: 'idle', text: 'Cancelled (Esc)' });
      }
      scheduleAutoHide(2000);
    });

    return () => {
      unsubStep();
      unsubYtGate();
      unsubLock();
      unsubCancel();
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, [scheduleAutoHide]);

  if ((!visible || steps.length === 0) && !ytGate && !lockBadge) return null;

  const isTerminal = steps.some(
    (s) => s.phase === 'done' || s.phase === 'error' || s.status === 'cancelled'
  );
  const hasError = steps.some((s) => s.status === 'error' || s.status === 'cancelled');

  return (
    <aside
      aria-label="Live execution step telemetry"
      data-testid="myraa-telemetry-hud"
      className="fixed left-4 top-20 z-30 w-[min(92vw,320px)] rounded-2xl border border-white/14 bg-[#0B0E17]/92 p-3.5 shadow-[0_18px_56px_rgba(0,0,0,0.72)] backdrop-blur-2xl animate-myraa-enter"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <Activity
            className={`h-3.5 w-3.5 shrink-0 ${
              hasError ? 'text-rose-300' : isTerminal ? 'text-teal-300' : 'text-pink-300'
            }`}
            aria-hidden="true"
          />
          <span className="truncate text-xs font-semibold tracking-tight text-white">
            {toolName || 'ProcessTracer'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!isTerminal && (
            <button
              type="button"
              onClick={() => void triggerCancel()}
              aria-label="Cancel active run (Esc)"
              className="flex min-h-[26px] items-center gap-1 rounded-lg border border-rose-300/30 bg-rose-500/20 px-2 text-[10px] font-semibold text-rose-100 hover:bg-rose-500/32 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              <span>Esc</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setVisible(false)}
            aria-label="Close telemetry HUD"
            className="flex h-6 w-6 items-center justify-center rounded-lg text-white/50 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Run ID */}
      {activeRunId && (
        <p className="mt-1.5 truncate font-mono text-[9.5px] text-white/40">{activeRunId}</p>
      )}

      {/* Hard Focus Lock Badge */}
      {lockBadge?.locked && (
        <div
          data-testid="myraa-tracer-lock-badge"
          className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-rose-300/35 bg-rose-500/18 px-2.5 py-1 text-[10px] font-semibold text-rose-100"
        >
          <span>LOCKED</span>
          {lockBadge.remaining && (
            <span className="font-mono text-[9.5px] opacity-90">{lockBadge.remaining} left</span>
          )}
        </div>
      )}

      {/* YT Study Gate Status Badge */}
      {ytGate && (
        <div
          data-testid="myraa-yt-gate-badge"
          className={`mt-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1 text-[10px] font-semibold ${
            ytGate.status === 'ALLOWED'
              ? 'border-emerald-300/30 bg-emerald-400/12 text-emerald-100'
              : ytGate.status === 'BLOCKED'
                ? 'border-rose-300/30 bg-rose-500/16 text-rose-100'
                : 'border-amber-300/30 bg-amber-400/14 text-amber-100'
          }`}
        >
          <span className="truncate">YT Gate: {ytGate.status}</span>
          {ytGate.title && (
            <span className="max-w-[140px] truncate font-normal opacity-80">{ytGate.title}</span>
          )}
        </div>
      )}

      {/* Active Step List */}
      <ol className="mt-2 space-y-1.5">
        {steps.map((step, idx) => (
          <li
            key={`${step.run_id}_${idx}_${step.phase}`}
            className="flex items-start gap-2 text-[11px] leading-snug"
          >
            <span className="mt-0.5 shrink-0" aria-hidden="true">
              {step.status === 'running' && (
                <Loader2 className="h-3 w-3 animate-spin text-pink-300" />
              )}
              {step.status === 'ok' && (
                <CheckCircle2 className="h-3 w-3 text-teal-300" />
              )}
              {step.status === 'skipped' && (
                <MinusCircle className="h-3 w-3 text-amber-300" />
              )}
              {(step.status === 'error' || step.status === 'cancelled') && (
                <XCircle className="h-3 w-3 text-rose-300" />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <span className="mr-1.5 font-mono text-[10px] uppercase tracking-wider text-white/45">
                {PHASE_LABELS[step.phase] || step.phase}
              </span>
              <span
                className={
                  step.status === 'error' || step.status === 'cancelled'
                    ? 'text-rose-100'
                    : 'text-white/85'
                }
              >
                {step.detail}
              </span>
            </div>
          </li>
        ))}
      </ol>
    </aside>
  );
}
