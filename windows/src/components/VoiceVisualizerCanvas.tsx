import { useEffect, useRef } from 'react';
import type { LiveSession } from '../core/LiveSession';
import type { AssistantState } from '../core/StateManager';
import type { AmbientMood } from '../shared/myraaConfig';

interface VoiceVisualizerCanvasProps {
  session: LiveSession;
  state: AssistantState;
  ambientMood: AmbientMood;
  isMuted: boolean;
  paused?: boolean;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

const MOOD_PALETTES: Record<AmbientMood, { primary: RGB; secondary: RGB }> = {
  aurora: {
    primary: { r: 56, g: 226, b: 200 },
    secondary: { r: 96, g: 165, b: 250 },
  },
  rose: {
    primary: { r: 244, g: 114, b: 182 },
    secondary: { r: 192, g: 132, b: 252 },
  },
  celestial: {
    primary: { r: 96, g: 165, b: 250 },
    secondary: { r: 129, g: 140, b: 248 },
  },
  amber: {
    primary: { r: 245, g: 185, b: 113 },
    secondary: { r: 251, g: 146, b: 60 },
  },
};

function getTargetPalette(state: AssistantState, mood: AmbientMood): { primary: RGB; secondary: RGB } {
  const moodColors = MOOD_PALETTES[mood];
  switch (state) {
    case 'connecting':
      return {
        primary: { r: 245, g: 185, b: 113 },
        secondary: { r: 244, g: 114, b: 182 },
      };
    case 'speaking':
      return {
        primary: { r: 244, g: 114, b: 182 },
        secondary: moodColors.primary,
      };
    case 'listening':
      return {
        primary: moodColors.primary,
        secondary: moodColors.secondary,
      };
    case 'disconnected':
    default:
      return {
        primary: {
          r: Math.round(moodColors.primary.r * 0.72 + 148 * 0.28),
          g: Math.round(moodColors.primary.g * 0.72 + 163 * 0.28),
          b: Math.round(moodColors.primary.b * 0.72 + 184 * 0.28),
        },
        secondary: {
          r: Math.round(moodColors.secondary.r * 0.65 + 100 * 0.35),
          g: Math.round(moodColors.secondary.g * 0.65 + 116 * 0.35),
          b: Math.round(moodColors.secondary.b * 0.65 + 139 * 0.35),
        },
      };
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function rgba(c: RGB, alpha: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha.toFixed(3)})`;
}

/**
 * Compact, high-contrast harmonic waveform canvas scoped strictly to the acoustic strip
 * so surrounding frosted-glass panels never suffer full-screen compositor stalls.
 */
export function VoiceVisualizerCanvas({
  session,
  state,
  ambientMood,
  isMuted,
  paused = false,
}: VoiceVisualizerCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<AssistantState>(state);
  const moodRef = useRef<AmbientMood>(ambientMood);
  const mutedRef = useRef<boolean>(isMuted);
  const pausedRef = useRef<boolean>(paused);
  const sessionRef = useRef<LiveSession>(session);

  stateRef.current = state;
  moodRef.current = ambientMood;
  mutedRef.current = isMuted;
  pausedRef.current = paused;
  sessionRef.current = session;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const freqBins = new Uint8Array(64);

    let width = canvas.clientWidth || 320;
    let height = canvas.clientHeight || 96;
    let rafId = 0;
    let lastDrawTime = 0;
    let phase = 0;
    let smoothEnergy = 0.14;

    const currentPrimary: RGB = { ...getTargetPalette(stateRef.current, moodRef.current).primary };
    const currentSecondary: RGB = { ...getTargetPalette(stateRef.current, moodRef.current).secondary };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const drawWaveform = (timestamp: number) => {
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawWaveform);
      }

      if (pausedRef.current || document.hidden) {
        return;
      }

      const activeState = stateRef.current;
      // Adaptive frame budget: ~24fps calm idle, ~50fps active live voice
      const minInterval = activeState === 'disconnected' ? 40 : 18;
      if (lastDrawTime !== 0 && timestamp - lastDrawTime < minInterval) {
        return;
      }
      lastDrawTime = timestamp;

      const activeMood = moodRef.current;
      const muted = mutedRef.current;

      const target = getTargetPalette(activeState, activeMood);
      currentPrimary.r = lerp(currentPrimary.r, target.primary.r, 0.08);
      currentPrimary.g = lerp(currentPrimary.g, target.primary.g, 0.08);
      currentPrimary.b = lerp(currentPrimary.b, target.primary.b, 0.08);
      currentSecondary.r = lerp(currentSecondary.r, target.secondary.r, 0.08);
      currentSecondary.g = lerp(currentSecondary.g, target.secondary.g, 0.08);
      currentSecondary.b = lerp(currentSecondary.b, target.secondary.b, 0.08);

      const metrics = sessionRef.current.getVisualizerMetrics();
      const hasLiveBins = sessionRef.current.fillFrequencyBins(freqBins);

      let targetEnergy = 0.14;
      if (activeState === 'connecting') {
        targetEnergy = 0.34 + Math.sin(phase * 2.2) * 0.09;
      } else if (activeState === 'listening') {
        targetEnergy = muted ? 0.08 : Math.max(0.22, metrics.inputLevel * 1.25);
      } else if (activeState === 'speaking') {
        targetEnergy = Math.max(0.32, metrics.outputLevel * 1.4);
      }

      smoothEnergy = lerp(smoothEnergy, targetEnergy, 0.16);
      if (!reducedMotion) {
        const speed =
          activeState === 'speaking'
            ? 0.06
            : activeState === 'listening'
              ? 0.038
              : activeState === 'connecting'
                ? 0.05
                : 0.024;
        phase += speed;
      }

      ctx.clearRect(0, 0, width, height);

      const midY = height * 0.5;
      const strands = [
        { ampScale: 1.0, freq: 2.0, phaseShift: 0, lineWidth: 2.2, alpha: 0.85, color: currentPrimary },
        { ampScale: 0.72, freq: 2.9, phaseShift: 1.45, lineWidth: 1.6, alpha: 0.55, color: currentSecondary },
        { ampScale: 0.48, freq: 4.1, phaseShift: 2.8, lineWidth: 1.15, alpha: 0.36, color: currentPrimary },
      ];

      // Subtle central acoustic baseline
      const baselineGrad = ctx.createLinearGradient(0, midY, width, midY);
      baselineGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      baselineGrad.addColorStop(0.5, rgba(currentPrimary, 0.18));
      baselineGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.strokeStyle = baselineGrad;
      ctx.lineWidth = 1;
      ctx.stroke();

      const steps = 76;
      const maxAmplitude =
        activeState === 'disconnected'
          ? 12
          : activeState === 'connecting'
            ? 20
            : Math.min(height * 0.44, 14 + smoothEnergy * 34);

      for (const strand of strands) {
        const gradient = ctx.createLinearGradient(0, midY, width, midY);
        gradient.addColorStop(0, rgba(strand.color, 0));
        gradient.addColorStop(0.16, rgba(strand.color, strand.alpha * 0.65));
        gradient.addColorStop(0.5, rgba(strand.color, Math.min(0.96, strand.alpha + smoothEnergy * 0.18)));
        gradient.addColorStop(0.84, rgba(strand.color, strand.alpha * 0.65));
        gradient.addColorStop(1, rgba(strand.color, 0));

        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const norm = i / steps;
          const x = norm * width;
          const envelope = Math.sin(norm * Math.PI);
          const shapedEnv = envelope * envelope;

          let binBoost = 1;
          if (hasLiveBins && !muted && (activeState === 'listening' || activeState === 'speaking')) {
            const binIndex = Math.min(40, Math.floor(Math.abs(norm - 0.5) * 64));
            binBoost = 0.72 + ((freqBins[binIndex] || 0) / 255) * 1.25;
          }

          const harmonic =
            Math.sin(norm * Math.PI * strand.freq * 2 + phase * 1.7 + strand.phaseShift) * 0.68 +
            Math.sin(norm * Math.PI * strand.freq * 3.5 - phase * 1.2 + strand.phaseShift) * 0.32;

          const y = midY + harmonic * maxAmplitude * strand.ampScale * shapedEnv * binBoost;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        ctx.strokeStyle = gradient;
        ctx.lineWidth = strand.lineWidth;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    };

    drawWaveform(0);

    return () => {
      observer.disconnect();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      data-testid="myraa-visualizer-canvas"
      aria-hidden="true"
      className="pointer-events-none block h-24 w-full max-w-[640px] sm:h-28"
    />
  );
}
