import { useCallback, useEffect, useState } from 'react';
import { Eye, Monitor, MonitorOff, Pause } from 'lucide-react';
import { subscribeSseEvent } from '../core/EventBus';

interface ScreenStatusState {
  sharing: boolean;
  paused: boolean;
  sensitivePaused: boolean;
  pauseReason: string | null;
  activeApp: string;
  lastError: string | null;
}

interface ScreenShareBadgeProps {
  onVisionAnswer?: (answer: string) => void;
}

export function ScreenShareBadge({ onVisionAnswer }: ScreenShareBadgeProps) {
  const [status, setStatus] = useState<ScreenStatusState>({
    sharing: false,
    paused: false,
    sensitivePaused: false,
    pauseReason: null,
    activeApp: '',
    lastError: null,
  });
  const [busy, setBusy] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/macos/screen/status');
      const data = (await res.json()) as Partial<ScreenStatusState>;
      setStatus({
        sharing: Boolean(data.sharing),
        paused: Boolean(data.paused),
        sensitivePaused: Boolean(data.sensitivePaused),
        pauseReason: data.pauseReason ?? null,
        activeApp: data.activeApp ?? '',
        lastError: typeof data.lastError === 'string' && data.lastError.trim() ? data.lastError : null,
      });
    } catch {
      // ignore transient network check
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
    const sync = () => void fetchStatus();
    const unsubs = [
      subscribeSseEvent('screen_status', sync),
      subscribeSseEvent('share_paused', sync),
      subscribeSseEvent('share_resumed', sync),
      subscribeSseEvent('share_stopped', sync),
      subscribeSseEvent('capture_error', sync),
      subscribeSseEvent('frame_update', sync),
    ];
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [fetchStatus]);

  const toggleShare = useCallback(async () => {
    setBusy(true);
    try {
      const endpoint = status.sharing ? '/api/macos/screen/stop' : '/api/macos/screen/start';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max_width: 1280, fps: 1.0, pause_on_sensitive_app: true }),
      });
      const data = (await res.json()) as Partial<ScreenStatusState>;
      setStatus({
        sharing: Boolean(data.sharing),
        paused: Boolean(data.paused),
        sensitivePaused: Boolean(data.sensitivePaused),
        pauseReason: data.pauseReason ?? null,
        activeApp: data.activeApp ?? '',
        lastError: typeof data.lastError === 'string' && data.lastError.trim() ? data.lastError : null,
      });
    } finally {
      setBusy(false);
    }
  }, [status.sharing]);

  const openScreenSettings = useCallback(async () => {
    try {
      await fetch('/api/macos/screen/open-settings', { method: 'POST' });
    } catch {
      // ignore network error
    }
  }, []);

  const triggerVisionAsk = useCallback(async () => {
    if (!status.sharing || status.paused) return;
    setBusy(true);
    try {
      const res = await fetch('/api/macos/screen/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Meri screen pe abhi kya dikh raha hai? Short mein batao.' }),
      });
      const data = (await res.json()) as { ok?: boolean; answer?: string; error?: string };
      const message = data.ok ? data.answer || '' : data.error || 'Could not inspect screen.';
      if (message) {
        onVisionAnswer?.(message);
        if (typeof window !== 'undefined' && window.avatarAPI) {
          window.avatarAPI.setState({ state: 'speaking', text: message });
        }
      }
    } finally {
      setBusy(false);
    }
  }, [status.sharing, status.paused, onVisionAnswer]);

  // On-demand Vision Hotkey: Option/Alt + Shift + V
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        void triggerVisionAsk();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [triggerVisionAsk]);

  const badgeLabel = !status.sharing
    ? 'Screen Sharing: OFF'
    : status.paused
      ? status.sensitivePaused
        ? 'Screen Sharing: PAUSED (Privacy)'
        : 'Screen Sharing: PAUSED'
      : 'Screen Sharing: ON';

  const toneClass = !status.sharing
    ? 'text-white/65 border-white/10'
    : status.paused
      ? 'text-amber-200 border-amber-300/30 bg-amber-400/12'
      : 'text-teal-100 border-teal-300/30 bg-teal-400/14';

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={busy}
          onClick={() => void toggleShare()}
          aria-pressed={status.sharing}
          title={
            status.lastError ||
            status.pauseReason ||
            (status.sharing
              ? 'Click to stop live screen sharing (Opt+Shift+V asks about screen)'
              : 'Click to start live screen sharing')
          }
          data-testid="myraa-screen-share-badge"
          className={`glass-surface flex min-h-[44px] items-center justify-center gap-2 rounded-2xl border px-3 text-xs font-medium whitespace-nowrap transition-colors hover:text-white cursor-pointer ${toneClass}`}
        >
          {!status.sharing ? (
            <MonitorOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : status.paused ? (
            <Pause className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          ) : (
            <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-300 opacity-75" />
              <Monitor className="relative h-2.5 w-2.5 text-teal-200" />
            </span>
          )}
          <span className="hidden md:inline">{badgeLabel}</span>
          <span className="md:hidden">{status.sharing ? (status.paused ? 'Paused' : 'Live') : 'Off'}</span>
        </button>

        {status.sharing && !status.paused && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void triggerVisionAsk()}
            aria-label="Ask Myraa what is on my screen (Option+Shift+V)"
            title="Ask Myraa about current screen frame (Option+Shift+V)"
            className="glass-surface flex min-h-[44px] min-w-[44px] items-center justify-center rounded-2xl text-teal-200 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <Eye className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {!status.sharing && status.lastError && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-amber-300/25 bg-amber-400/10 px-3 py-2.5 text-[11px] leading-snug text-amber-100"
        >
          <p>{status.lastError}</p>
          {status.lastError.toLowerCase().includes('screen recording') && (
            <button
              type="button"
              onClick={() => void openScreenSettings()}
              className="rounded-lg border border-amber-200/35 bg-amber-300/18 px-2.5 py-1 text-[10.5px] font-medium text-amber-50 hover:bg-amber-300/28 cursor-pointer"
            >
              Open Screen Recording Settings
            </button>
          )}
        </div>
      )}
    </div>
  );
}
