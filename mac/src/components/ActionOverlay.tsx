import { useEffect, useState } from 'react';
import { AlertCircle, Check, ExternalLink, MicOff, RotateCcw, Timer, X } from 'lucide-react';
import type { ActiveTimer, ToolActionNotice } from '../core/StateManager';
import { formatDuration } from '../core/pcmUtils';

interface ActionOverlayProps {
  error: string | null;
  activeToolAction: ToolActionNotice | null;
  activeTimer: ActiveTimer | null;
  onDismissError: () => void;
  onRetryConnect: () => void;
  onRecheckMicSidecar?: () => Promise<void> | void;
  onDismissToolAction: () => void;
  onCancelTimer: () => void;
  onTimerComplete: (label: string) => void;
}

export function ActionOverlay({
  error,
  activeToolAction,
  activeTimer,
  onDismissError,
  onRetryConnect,
  onRecheckMicSidecar,
  onDismissToolAction,
  onCancelTimer,
  onTimerComplete,
}: ActionOverlayProps) {
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const isMicError = Boolean(
    error &&
      /microphone|wkwebview|127\.0\.0\.1:8766|privacy & security|operation is insecure|securityerror/i.test(
        error
      )
  );

  useEffect(() => {
    if (!activeTimer) {
      setRemainingSeconds(0);
      return;
    }

    const update = () => {
      const diff = Math.max(0, Math.ceil((activeTimer.endsAt - Date.now()) / 1000));
      setRemainingSeconds(diff);
      if (diff === 0) {
        onTimerComplete(activeTimer.label);
      }
    };

    update();
    const id = window.setInterval(update, 500);
    return () => window.clearInterval(id);
  }, [activeTimer, onTimerComplete]);

  if (!error && !activeToolAction && !activeTimer) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 sm:bottom-28 z-30 flex flex-col items-center gap-2.5 px-4">
      {activeTimer && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-auto glass-surface animate-myraa-enter flex w-full max-w-sm items-center justify-between gap-3 rounded-2xl px-4 py-3"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Timer className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-white">{activeTimer.label}</p>
              <p className="font-mono text-xs tabular-nums text-white/65">
                {formatDuration(remainingSeconds)} remaining
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancelTimer}
            aria-label={`Cancel ${activeTimer.label} timer`}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-white/65 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {activeToolAction && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-auto glass-surface animate-myraa-enter flex w-full max-w-sm items-center justify-between gap-3 rounded-2xl px-4 py-3"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Check className="h-4 w-4 shrink-0 text-teal-300" aria-hidden="true" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-white">{activeToolAction.title}</p>
              <p className="truncate text-xs text-white/60">{activeToolAction.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {activeToolAction.url && (
              <a
                href={activeToolAction.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${activeToolAction.subtitle} in a new tab`}
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-white/10 px-3 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/18 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <span>Open</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={onDismissToolAction}
              aria-label="Dismiss action notice"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-white/60 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="pointer-events-auto glass-surface animate-myraa-enter flex w-full max-w-xl flex-col gap-3 rounded-2xl border-rose-400/25 px-4 py-3.5"
        >
          <div className="flex min-w-0 items-start gap-3">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
            <p className="min-w-0 flex-1 break-words text-sm leading-relaxed text-white/90">
              {error}
            </p>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss error message"
              className="-mr-1.5 -mt-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white/60 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {isMicError && onRecheckMicSidecar && (
              <button
                type="button"
                onClick={() => void onRecheckMicSidecar()}
                data-testid="myraa-recheck-sidecar-mic"
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-teal-300/30 bg-teal-400/14 px-3.5 text-xs font-medium text-teal-100 whitespace-nowrap transition-colors hover:bg-teal-400/24 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 cursor-pointer"
              >
                <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Check sidecar</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRetryConnect}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/12 px-3.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Try again</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
