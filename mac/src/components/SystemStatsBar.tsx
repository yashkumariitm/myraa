import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Battery,
  BatteryCharging,
  BatteryLow,
  Cpu,
  MemoryStick,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface SystemStatsPayload {
  ok?: boolean;
  cpuPercent: number;
  ram: {
    usedGb: number;
    totalGb: number;
    percent: number;
  };
  battery: {
    percent: number | null;
    charging: boolean;
    source: 'battery' | 'ac' | 'unknown';
    timeRemaining: string | null;
  };
  volume: {
    level: number | null;
    muted: boolean;
    adjustable: boolean;
  };
}

function barColor(pct: number): string {
  if (pct >= 85) return 'bg-rose-400';
  if (pct >= 65) return 'bg-amber-300';
  return 'bg-teal-300';
}

export function SystemStatsBar() {
  const [stats, setStats] = useState<SystemStatsPayload | null>(null);
  const [draftVolume, setDraftVolume] = useState<number | null>(null);
  const volumeTimerRef = useRef<number | null>(null);

  const fetchStats = useCallback(async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      const res = await fetch('/api/system/stats');
      if (!res.ok) return;
      const data = (await res.json()) as SystemStatsPayload;
      if (data?.ok) {
        setStats(data);
        setDraftVolume((prev) => (prev === null ? data.volume.level : prev));
      }
    } catch {
      // keep last known snapshot silently
    }
  }, []);

  useEffect(() => {
    void fetchStats();
    const id = window.setInterval(() => void fetchStats(), 3000);
    return () => {
      window.clearInterval(id);
      if (volumeTimerRef.current !== null) {
        window.clearTimeout(volumeTimerRef.current);
      }
    };
  }, [fetchStats]);

  const applyVolume = useCallback(async (patch: { level?: number; muted?: boolean }) => {
    try {
      const res = await fetch('/api/system/volume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        volume?: SystemStatsPayload['volume'];
      };
      if (data.ok && data.volume) {
        setStats((prev) => (prev ? { ...prev, volume: data.volume! } : prev));
      }
    } catch {
      // ignore transient errors
    } finally {
      setDraftVolume(null);
    }
  }, []);

  const handleSliderChange = (next: number) => {
    setDraftVolume(next);
    if (volumeTimerRef.current !== null) {
      window.clearTimeout(volumeTimerRef.current);
    }
    volumeTimerRef.current = window.setTimeout(() => {
      void applyVolume({ level: next, muted: next === 0 });
    }, 120);
  };

  if (!stats) return null;

  const volVal = draftVolume ?? stats.volume.level ?? 50;
  const isMuted = stats.volume.muted || volVal === 0;
  const battPct = stats.battery.percent;
  const battLow = battPct !== null && battPct <= 20 && !stats.battery.charging;

  return (
    <div
      aria-label="MacBook system telemetry and volume"
      className="pointer-events-auto mx-auto flex flex-wrap items-center justify-center gap-2 rounded-2xl border border-white/[0.09] bg-[#0B0E17]/75 px-3 py-1.5 text-[11px] text-white/80 backdrop-blur-xl shadow-lg shadow-black/30"
    >
      {/* CPU */}
      <div className="flex items-center gap-1.5 pr-1.5" title="CPU Usage">
        <Cpu className="h-3.5 w-3.5 text-teal-300/90" aria-hidden="true" />
        <span className="font-mono text-[10.5px] tabular-nums text-white/90">
          {stats.cpuPercent}%
        </span>
        <span className="hidden h-1.5 w-10 overflow-hidden rounded-full bg-white/10 sm:inline-flex">
          <span
            className={`h-full rounded-full transition-all duration-500 ${barColor(stats.cpuPercent)}`}
            style={{ width: `${Math.max(4, stats.cpuPercent)}%` }}
          />
        </span>
      </div>

      <span className="h-3 w-px bg-white/10" aria-hidden="true" />

      {/* RAM */}
      <div
        className="flex items-center gap-1.5 pr-1.5"
        title={`Memory: ${stats.ram.usedGb} / ${stats.ram.totalGb} GB`}
      >
        <MemoryStick className="h-3.5 w-3.5 text-sky-300/90" aria-hidden="true" />
        <span className="font-mono text-[10.5px] tabular-nums text-white/90">
          {stats.ram.usedGb}G
          <span className="text-white/45">/{stats.ram.totalGb}G</span>
        </span>
        <span className="hidden h-1.5 w-10 overflow-hidden rounded-full bg-white/10 sm:inline-flex">
          <span
            className={`h-full rounded-full transition-all duration-500 ${barColor(stats.ram.percent)}`}
            style={{ width: `${Math.max(4, stats.ram.percent)}%` }}
          />
        </span>
      </div>

      {/* Battery */}
      {battPct !== null && (
        <>
          <span className="h-3 w-px bg-white/10" aria-hidden="true" />
          <div
            className={`flex items-center gap-1.5 pr-1.5 ${
              battLow ? 'text-rose-300' : stats.battery.charging ? 'text-emerald-300' : 'text-white/85'
            }`}
            title={
              stats.battery.charging
                ? 'Charging on AC Power'
                : stats.battery.timeRemaining
                  ? `${stats.battery.timeRemaining} remaining`
                  : 'On Battery'
            }
          >
            {stats.battery.charging ? (
              <BatteryCharging className="h-3.5 w-3.5" aria-hidden="true" />
            ) : battLow ? (
              <BatteryLow className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Battery className="h-3.5 w-3.5 text-amber-200/90" aria-hidden="true" />
            )}
            <span className="font-mono text-[10.5px] tabular-nums">{battPct}%</span>
          </div>
        </>
      )}

      <span className="h-3 w-px bg-white/10" aria-hidden="true" />

      {/* Volume Control */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void applyVolume({ muted: !stats.volume.muted })}
          disabled={!stats.volume.adjustable}
          aria-label={isMuted ? 'Unmute Mac volume' : 'Mute Mac volume'}
          className="flex h-6 w-6 items-center justify-center rounded-lg text-white/75 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40 cursor-pointer"
        >
          {isMuted ? (
            <VolumeX className="h-3.5 w-3.5 text-rose-300" aria-hidden="true" />
          ) : volVal < 50 ? (
            <Volume1 className="h-3.5 w-3.5 text-pink-200" aria-hidden="true" />
          ) : (
            <Volume2 className="h-3.5 w-3.5 text-pink-200" aria-hidden="true" />
          )}
        </button>

        {stats.volume.adjustable ? (
          <>
            <input
              type="range"
              min={0}
              max={100}
              value={volVal}
              aria-label="MacBook output volume"
              onChange={(e) => handleSliderChange(Number(e.target.value))}
              className="h-1 w-16 cursor-pointer appearance-none rounded-full bg-white/15 accent-pink-400"
            />
            <span className="w-7 font-mono text-[10.5px] tabular-nums text-white/65">
              {volVal}%
            </span>
          </>
        ) : (
          <span className="font-mono text-[10px] text-white/45" title="Bluetooth/HDMI output controls volume externally">
            BT
          </span>
        )}
      </div>
    </div>
  );
}
