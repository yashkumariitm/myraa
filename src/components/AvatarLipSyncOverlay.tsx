import { useEffect, useRef, useState } from 'react';
import { Square, Volume2 } from 'lucide-react';
import type { AvatarNarrator, NarrationSnapshot } from '../core/AvatarNarrator';
import type { AmbientMood } from '../shared/myraaConfig';
import type { AvatarViseme } from '../shared/narrationUtils';

interface AvatarLipSyncOverlayProps {
  narrator: AvatarNarrator;
  ambientMood: AmbientMood;
  isLiveSpeaking: boolean;
}

interface MouthGeometry {
  widthPx: number;
  heightPx: number;
  borderRadius: string;
  teethOpacity: number;
}

function getVisemeMouthGeometry(viseme: AvatarViseme, mouthOpen: number): MouthGeometry {
  const open = Math.max(0, Math.min(1, mouthOpen));
  switch (viseme) {
    case 'sil':
      return { widthPx: 18, heightPx: 3, borderRadius: '999px', teethOpacity: 0 };
    case 'PP':
      return { widthPx: 20, heightPx: 2.5, borderRadius: '999px', teethOpacity: 0 };
    case 'FF':
      return { widthPx: 21, heightPx: 5 + open * 4, borderRadius: '40% 40% 55% 55%', teethOpacity: 0.75 };
    case 'TH':
    case 'DD':
      return { widthPx: 22, heightPx: 6 + open * 7, borderRadius: '45%', teethOpacity: 0.6 };
    case 'SS':
    case 'CH':
      return { widthPx: 24, heightPx: 5 + open * 5, borderRadius: '38%', teethOpacity: 0.8 };
    case 'O':
      return { widthPx: 15 + open * 4, heightPx: 14 + open * 8, borderRadius: '50%', teethOpacity: 0.25 };
    case 'U':
      return { widthPx: 12 + open * 3, heightPx: 10 + open * 6, borderRadius: '50%', teethOpacity: 0.15 };
    case 'E':
    case 'I':
      return { widthPx: 25 + open * 4, heightPx: 8 + open * 8, borderRadius: '35% 35% 55% 55%', teethOpacity: 0.55 };
    case 'kk':
    case 'nn':
    case 'RR':
      return { widthPx: 19 + open * 4, heightPx: 7 + open * 8, borderRadius: '46%', teethOpacity: 0.35 };
    case 'aa':
    default:
      return { widthPx: 21 + open * 5, heightPx: 11 + open * 12, borderRadius: '42% 42% 58% 58%', teethOpacity: 0.45 };
  }
}

export function AvatarLipSyncOverlay({
  narrator,
  ambientMood,
  isLiveSpeaking,
}: AvatarLipSyncOverlayProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [snap, setSnap] = useState<NarrationSnapshot>(() => narrator.getSnapshot());

  useEffect(() => {
    narrator.attachAudioElement(audioRef.current);
    const unsub = narrator.subscribe((next) => setSnap(next));
    return () => {
      unsub();
      narrator.attachAudioElement(null);
    };
  }, [narrator]);

  const activeSpeaking = snap.isNarrating || (isLiveSpeaking && snap.viseme !== 'sil');
  const mouth = getVisemeMouthGeometry(snap.viseme, snap.mouthOpen);

  const glowColor =
    ambientMood === 'rose'
      ? 'rgba(244, 114, 182, 0.42)'
      : ambientMood === 'celestial'
        ? 'rgba(96, 165, 250, 0.42)'
        : ambientMood === 'amber'
          ? 'rgba(245, 185, 113, 0.42)'
          : 'rgba(56, 226, 200, 0.42)';

  return (
    <>
      {/* Persistent <audio> element bound via attachAudioElement() for streaming TTS lip-sync */}
      <audio ref={audioRef} data-testid="myraa-avatar-audio" className="hidden" />

      {(snap.isNarrating || activeSpeaking) && (
        <aside
          aria-label="Myraa 3D lip-sync avatar narration overlay"
          data-testid="myraa-avatar-overlay"
          data-viseme={snap.viseme}
          className="fixed bottom-24 left-1/2 z-30 flex w-[min(92vw,540px)] -translate-x-1/2 items-center gap-4 rounded-3xl border border-white/15 bg-[#0B0E17]/92 p-3.5 shadow-[0_20px_70px_rgba(0,0,0,0.75)] backdrop-blur-2xl animate-myraa-enter"
        >
          {/* 3D-Shaded Lip-Sync Avatar Head */}
          <div
            className="relative flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border border-white/15 bg-gradient-to-b from-white/12 to-white/[0.03]"
            style={{
              boxShadow: activeSpeaking ? `0 0 28px -4px ${glowColor}` : undefined,
            }}
          >
            {/* 3D Sculpted Face Silhouette */}
            <div className="relative flex h-12 w-10 flex-col items-center justify-between rounded-[46%_46%_50%_50%] bg-gradient-to-b from-[#FFD8CC] via-[#F4B6A8] to-[#D98A82] pt-3.5 pb-2 shadow-[inset_0_2px_6px_rgba(255,255,255,0.65),inset_0_-4px_8px_rgba(110,40,55,0.45)]">
              {/* Hair Crown */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-1.5 -inset-x-1 h-5 rounded-t-full bg-gradient-to-b from-[#1E1424] to-[#2E1C36]"
              />
              {/* Expressive Eyes */}
              <div className="relative z-10 flex w-6 items-center justify-between px-0.5">
                <span className="h-1.5 w-1.5 rounded-full bg-[#1C1222] shadow-[0_0_2px_rgba(255,255,255,0.5)]" />
                <span className="h-1.5 w-1.5 rounded-full bg-[#1C1222] shadow-[0_0_2px_rgba(255,255,255,0.5)]" />
              </div>

              {/* Subtle 3D Nose Highlight */}
              <span
                aria-hidden="true"
                className="h-1.5 w-1 rounded-full bg-white/35"
              />

              {/* Real-Time Viseme-Driven 3D Lips & Inner Mouth */}
              <div className="relative flex h-4 items-center justify-center">
                <div
                  aria-hidden="true"
                  style={{
                    width: `${Math.round(mouth.widthPx * 0.72)}px`,
                    height: `${Math.max(2, Math.round(mouth.heightPx * 0.62))}px`,
                    borderRadius: mouth.borderRadius,
                  }}
                  className="relative overflow-hidden border border-[#B94662] bg-[#521425] transition-all duration-75"
                >
                  {mouth.teethOpacity > 0 && (
                    <span
                      style={{ opacity: mouth.teethOpacity }}
                      className="absolute inset-x-0.5 top-0 h-[2.5px] rounded-b-sm bg-white/90"
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Live Viseme Telemetry Tag */}
            <span className="absolute -bottom-1.5 rounded-md border border-white/15 bg-[#090B12] px-1.5 py-[1px] font-mono text-[9px] uppercase tracking-wider text-pink-200/90">
              {snap.viseme}
            </span>
          </div>

          {/* Narration Caption & Progress */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[11px] font-medium text-pink-200/90">
              <Volume2 className="h-3.5 w-3.5 shrink-0 text-pink-300" aria-hidden="true" />
              <span className="truncate">{snap.title || 'Myraa Speaking'}</span>
              {snap.isNarrating && snap.totalChunks > 0 && (
                <span className="shrink-0 font-mono text-[10px] text-white/50">
                  {snap.chunkIndex + 1}/{snap.totalChunks}
                </span>
              )}
            </div>
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-white/82">
              {snap.currentText || 'Lip-syncing live voice response…'}
            </p>
          </div>

          {/* Instant Mid-Sentence Stop / Cancel Button */}
          {snap.isNarrating && (
            <button
              type="button"
              onClick={() => narrator.stop()}
              aria-label="Stop narration immediately"
              data-testid="myraa-stop-narration-button"
              className="flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-xl border border-rose-300/30 bg-rose-500/20 px-3.5 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/32 cursor-pointer"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
          )}
        </aside>
      )}
    </>
  );
}
