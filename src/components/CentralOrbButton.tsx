import { Loader2, Mic, MicOff, Power } from 'lucide-react';
import type { AssistantState } from '../core/StateManager';
import type { AmbientMood } from '../shared/myraaConfig';

interface CentralOrbButtonProps {
  state: AssistantState;
  isMuted: boolean;
  ambientMood: AmbientMood;
  isCalibrating?: boolean;
  onPress: () => void;
}

const MOOD_ACCENTS: Record<AmbientMood, { ring: string; glow: string; core: string }> = {
  aurora: {
    ring: 'border-teal-300/35',
    glow: 'shadow-[0_0_65px_-8px_rgba(56,226,200,0.45)]',
    core: 'from-teal-300/20 via-sky-400/10 to-transparent',
  },
  rose: {
    ring: 'border-pink-300/35',
    glow: 'shadow-[0_0_65px_-8px_rgba(244,114,182,0.48)]',
    core: 'from-pink-300/22 via-purple-400/12 to-transparent',
  },
  celestial: {
    ring: 'border-sky-300/35',
    glow: 'shadow-[0_0_65px_-8px_rgba(96,165,250,0.48)]',
    core: 'from-sky-300/22 via-indigo-400/12 to-transparent',
  },
  amber: {
    ring: 'border-amber-300/35',
    glow: 'shadow-[0_0_65px_-8px_rgba(245,185,113,0.45)]',
    core: 'from-amber-300/22 via-orange-400/12 to-transparent',
  },
};

export function CentralOrbButton({
  state,
  isMuted,
  ambientMood,
  isCalibrating = false,
  onPress,
}: CentralOrbButtonProps) {
  const moodStyle = MOOD_ACCENTS[ambientMood];

  const isLive = state === 'listening' || state === 'speaking';
  const isConnecting = state === 'connecting';

  const ariaLabel =
    state === 'disconnected'
      ? 'Start voice session with Myraa'
      : state === 'connecting'
        ? 'Cancel connecting to Myraa'
        : 'End voice session with Myraa';

  const dynamicRingClass =
    state === 'speaking'
      ? 'border-pink-300/45 shadow-[0_0_75px_-6px_rgba(244,114,182,0.55)]'
      : state === 'connecting'
        ? 'border-amber-300/40 shadow-[0_0_60px_-8px_rgba(245,185,113,0.42)]'
        : state === 'listening'
          ? `${moodStyle.ring} ${moodStyle.glow}`
          : 'border-white/15 shadow-[0_18px_50px_rgba(0,0,0,0.65)] hover:border-white/28';

  const innerGradientClass =
    state === 'speaking'
      ? 'from-pink-400/28 via-fuchsia-400/12 to-transparent'
      : state === 'connecting'
        ? 'from-amber-300/24 via-rose-400/10 to-transparent'
        : state === 'listening'
          ? moodStyle.core
          : 'from-white/10 via-white/[0.03] to-transparent';

  return (
    <div
      className="relative flex items-center justify-center"
      data-galaxy-core="permanent"
      data-calibration-active={isCalibrating ? 'true' : 'false'}
    >
      {/* Permanent Spiral Galaxy Core (gentle pulse during calibration, steady rotation otherwise) */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute h-[288px] w-[288px] sm:h-[340px] sm:w-[340px] rounded-full opacity-55 ${
          isCalibrating ? 'animate-myraa-galaxy-spin-slow' : 'animate-myraa-galaxy-spin'
        }`}
        style={{
          background:
            ambientMood === 'aurora'
              ? 'conic-gradient(from 0deg, transparent 0deg, rgba(56,226,200,0.22) 55deg, transparent 110deg, rgba(96,165,250,0.22) 190deg, transparent 250deg, rgba(244,114,182,0.16) 315deg, transparent 360deg)'
              : ambientMood === 'celestial'
                ? 'conic-gradient(from 0deg, transparent 0deg, rgba(96,165,250,0.24) 55deg, transparent 115deg, rgba(129,140,248,0.22) 200deg, transparent 255deg, rgba(56,189,248,0.18) 320deg, transparent 360deg)'
                : ambientMood === 'amber'
                  ? 'conic-gradient(from 0deg, transparent 0deg, rgba(245,185,113,0.24) 60deg, transparent 120deg, rgba(251,146,60,0.2) 195deg, transparent 255deg, rgba(244,114,182,0.15) 315deg, transparent 360deg)'
                  : 'conic-gradient(from 0deg, transparent 0deg, rgba(244,114,182,0.24) 55deg, transparent 115deg, rgba(192,132,252,0.22) 195deg, transparent 255deg, rgba(56,226,200,0.14) 320deg, transparent 360deg)',
          WebkitMaskImage:
            'radial-gradient(circle, transparent 18%, rgba(0,0,0,0.85) 42%, rgba(0,0,0,0.28) 68%, transparent 74%)',
          maskImage:
            'radial-gradient(circle, transparent 18%, rgba(0,0,0,0.85) 42%, rgba(0,0,0,0.28) 68%, transparent 74%)',
        }}
      />

      {/* Concentric translucent resonance rings */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute h-[252px] w-[252px] sm:h-[292px] sm:w-[292px] rounded-full border transition-colors duration-500 ${
          state === 'speaking'
            ? 'border-pink-300/15'
            : state === 'connecting'
              ? 'border-amber-300/15'
              : state === 'listening'
                ? 'border-teal-300/16'
                : 'border-white/[0.06]'
        }`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute h-[194px] w-[194px] sm:h-[224px] sm:w-[224px] rounded-full border transition-colors duration-500 ${
          state === 'speaking'
            ? 'border-pink-300/24'
            : state === 'connecting'
              ? 'border-amber-300/24'
              : state === 'listening'
                ? 'border-teal-300/24'
                : 'border-white/[0.095]'
        }`}
      />

      {/* Breathing halo behind the central glass orb (gentle pulse during calibration) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute h-64 w-64 sm:h-72 sm:w-72 rounded-full transition-opacity duration-500 ${
          isCalibrating ? 'animate-myraa-calibration-pulse' : 'animate-myraa-breathe'
        } ${
          state === 'speaking'
            ? 'bg-[radial-gradient(circle,rgba(244,114,182,0.34)_0%,rgba(244,114,182,0.08)_48%,transparent_72%)] opacity-95'
            : state === 'connecting'
              ? 'bg-[radial-gradient(circle,rgba(245,185,113,0.28)_0%,rgba(245,185,113,0.06)_48%,transparent_72%)] opacity-90'
              : state === 'listening'
                ? 'bg-[radial-gradient(circle,rgba(56,226,200,0.28)_0%,rgba(56,226,200,0.06)_48%,transparent_72%)] opacity-90'
                : ambientMood === 'rose'
                  ? 'bg-[radial-gradient(circle,rgba(244,114,182,0.22)_0%,rgba(192,132,252,0.05)_48%,transparent_72%)] opacity-80'
                  : ambientMood === 'celestial'
                    ? 'bg-[radial-gradient(circle,rgba(96,165,250,0.22)_0%,rgba(129,140,248,0.05)_48%,transparent_72%)] opacity-80'
                    : ambientMood === 'amber'
                      ? 'bg-[radial-gradient(circle,rgba(245,185,113,0.22)_0%,rgba(251,146,60,0.05)_48%,transparent_72%)] opacity-80'
                      : 'bg-[radial-gradient(circle,rgba(56,226,200,0.20)_0%,rgba(96,165,250,0.05)_48%,transparent_72%)] opacity-80'
        }`}
      />

      {/* Acoustic pulse ripple when live */}
      {isLive && !isMuted && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute h-32 w-32 sm:h-36 sm:w-36 rounded-full border animate-myraa-ripple ${
            state === 'speaking' ? 'border-pink-300/35' : 'border-teal-300/30'
          }`}
        />
      )}

      {/* Connecting orbital arc */}
      {isConnecting && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute h-[142px] w-[142px] sm:h-[162px] sm:w-[162px] rounded-full border border-transparent border-t-amber-300/80 border-r-pink-300/40 animate-myraa-orbit"
        />
      )}

      {/* Primary Interactive Orb Button */}
      <button
        type="button"
        onClick={onPress}
        aria-label={ariaLabel}
        aria-pressed={isLive}
        data-testid="myraa-orb-button"
        className={`group relative flex h-32 w-32 sm:h-36 sm:w-36 items-center justify-center rounded-full border bg-white/[0.055] backdrop-blur-2xl transition-all duration-200 ease-out active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:ring-offset-4 focus-visible:ring-offset-[#06070B] cursor-pointer ${dynamicRingClass}`}
      >
        {/* Specular glass rim highlight */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-[1px] rounded-full bg-gradient-to-b from-white/18 via-transparent to-transparent opacity-70"
        />

        {/* Core luminescent tint */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-2 rounded-full bg-gradient-to-br transition-all duration-500 ${innerGradientClass}`}
        />

        {/* Inner state glyph */}
        <span className="relative z-10 flex items-center justify-center text-white">
          {state === 'disconnected' && (
            <Power
              className="h-9 w-9 sm:h-10 sm:w-10 text-white/90 transition-transform duration-200 group-hover:scale-105"
              strokeWidth={1.65}
            />
          )}

          {state === 'connecting' && (
            <Loader2
              className="h-9 w-9 sm:h-10 sm:w-10 text-amber-200 animate-spin"
              strokeWidth={1.75}
            />
          )}

          {state === 'listening' &&
            (isMuted ? (
              <MicOff className="h-9 w-9 sm:h-10 sm:w-10 text-slate-300" strokeWidth={1.7} />
            ) : (
              <Mic
                className="h-9 w-9 sm:h-10 sm:w-10 text-white transition-transform duration-200 group-hover:scale-105"
                strokeWidth={1.7}
              />
            ))}

          {state === 'speaking' && (
            <span className="flex items-center gap-1.5 h-10" aria-hidden="true">
              <span className="w-1 h-6 rounded-full bg-pink-200/90 myraa-eq-bar-1" />
              <span className="w-1 h-9 rounded-full bg-white myraa-eq-bar-2" />
              <span className="w-1 h-10 rounded-full bg-pink-100 myraa-eq-bar-3" />
              <span className="w-1 h-8 rounded-full bg-white myraa-eq-bar-4" />
              <span className="w-1 h-5 rounded-full bg-pink-200/90 myraa-eq-bar-5" />
            </span>
          )}
        </span>
      </button>
    </div>
  );
}
