import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Download,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { resolveBackendUrl } from '../core/apiBase';
import { subscribeSseEvent } from '../core/EventBus';

interface ImageHistoryEntry {
  filename: string;
  url: string;
  file_path: string;
  size_bytes: number;
  created_at: string;
}

interface ImageGenHudState {
  state: 'idle' | 'generating' | 'done' | 'error';
  phase?: string;
  progress?: number;
  prompt?: string;
  size?: string;
  provider?: string;
  model?: string;
  filename?: string;
  url?: string;
  detail?: string;
  error?: string;
  error_code?: string;
  fallback_used?: boolean;
  history?: ImageHistoryEntry[];
}

const PHASE_COPY: Record<string, string> = {
  intent: 'INTENT',
  resolve: 'RESOLVE',
  launch: 'LAUNCH',
  rendering: 'RENDERING',
  done: 'DONE',
  error: 'ERROR',
};

function formatReadableHudError(raw?: string, errorCode?: string): string {
  const fallbackByCode: Record<string, string> = {
    MODEL_NOT_FOUND: 'Configured image model was not found. Set GEMINI_IMAGE_MODEL in .env.local.',
    RATE_LIMITED: 'Image provider rate-limited this request. Try again in a moment.',
    SERVICE_UNAVAILABLE: 'Image service is temporarily unavailable. Please retry shortly.',
    INVALID_IMAGE_RESPONSE: 'Fallback returned invalid image data (blocked raw output).',
    API_KEY_MISSING: 'No image provider key/model is configured in .env.local.',
    NETWORK_ERROR: 'Network error while reaching the image provider.',
  };
  const fallback = (errorCode && fallbackByCode[errorCode]) || 'Image generation failed. Please retry.';
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  // Never dump raw JPEG/JFIF/binary bytes or corrupted control text into the HUD card
  if (
    lower.includes('jfif') ||
    lower.includes('exif') ||
    trimmed.includes('\ufffd') ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed.length > 260 ? `${trimmed.slice(0, 260)}…` : trimmed;
}

export function ImageGenHud() {
  const [data, setData] = useState<ImageGenHudState | null>(null);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);

  const hydrate = useCallback(async () => {
    try {
      const res = await fetch('/image/history');
      const json = (await res.json()) as {
        lastState?: ImageGenHudState | null;
        images?: ImageHistoryEntry[];
      };
      if (json.lastState && json.lastState.state !== 'idle') {
        setData({
          ...json.lastState,
          history: json.images ?? json.lastState.history ?? [],
        });
      }
    } catch {
      // ignore transient network check
    }
  }, []);

  useEffect(() => {
    void hydrate();
    const unsub = subscribeSseEvent('image_gen_update', (raw) => {
      try {
        const parsed = JSON.parse(String(raw.data)) as ImageGenHudState;
        setData(parsed);
        if (parsed.state === 'generating') {
          setSelectedUrl(null);
        } else if (parsed.state === 'done' && parsed.url) {
          setSelectedUrl(parsed.url);
        }
      } catch {
        // ignore malformed event
      }
    });
    return () => {
      unsub();
    };
  }, [hydrate]);

  const handleOpenFolder = useCallback(async () => {
    try {
      await fetch('/image/open-folder', { method: 'POST' });
    } catch {
      // ignore
    }
  }, []);

  if (!data) return null;

  const isGenerating = data.state === 'generating';
  const isError = data.state === 'error';
  const activeUrl = selectedUrl || data.url || null;
  const activeFilename = activeUrl
    ? activeUrl.split('/').pop() || 'myraa_image.png'
    : data.filename || 'myraa_image.png';
  const progress = Math.max(0, Math.min(100, Number(data.progress ?? (data.state === 'done' ? 100 : 0))));
  const history = Array.isArray(data.history) ? data.history.slice(0, 4) : [];

  return (
    <aside
      aria-label="Image generation studio"
      data-testid="myraa-image-gen-hud"
      className="fixed right-4 top-20 z-30 flex max-h-[72dvh] w-[min(92vw,370px)] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0C101B]/95 shadow-[0_20px_64px_rgba(0,0,0,0.78)] backdrop-blur-2xl animate-myraa-enter"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {isGenerating ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-pink-300" aria-hidden="true" />
          ) : (
            <ImageIcon className="h-4 w-4 shrink-0 text-pink-300" aria-hidden="true" />
          )}
          <span className="truncate text-xs font-semibold text-white">
            Image Generator
          </span>
          {data.provider && data.state === 'done' && (
            <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-teal-200">
              {data.provider}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setData(null);
            setSelectedUrl(null);
          }}
          aria-label="Close image generator card"
          className="flex h-7 w-7 items-center justify-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        {data.prompt && (
          <div className="rounded-xl border border-white/10 bg-white/[0.04] p-2.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-white/45">
              <Sparkles className="h-3 w-3 text-pink-300" aria-hidden="true" />
              <span>{PHASE_COPY[data.phase || ''] || (isGenerating ? 'WORKING' : 'PROMPT')}</span>
            </div>
            <p className="mt-1 line-clamp-2 text-xs leading-snug text-white/90">
              {data.prompt}
            </p>
          </div>
        )}

        {/* Progress Bar */}
        {isGenerating && (
          <div className="space-y-1.5">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-pink-400 via-fuchsia-400 to-teal-300 transition-all duration-300"
                style={{ width: `${Math.max(10, progress)}%` }}
              />
            </div>
            <p className="truncate text-[11px] text-white/60">
              {data.detail || 'Generating your image now...'}
            </p>
          </div>
        )}

        {/* Readable Error Box */}
        {isError && (data.error || data.error_code) && (
          <div className="space-y-1 rounded-xl border border-rose-300/25 bg-rose-500/12 p-3 text-[11px] text-rose-100">
            <div className="flex items-center gap-1.5 font-semibold text-rose-200">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{data.error_code || 'GENERATION_FAILED'}</span>
            </div>
            <p className="break-words leading-relaxed text-rose-100/90">
              {formatReadableHudError(data.error, data.error_code)}
            </p>
          </div>
        )}

        {/* Generated Image Preview */}
        {activeUrl && !isGenerating && (
          <a
            href={activeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block overflow-hidden rounded-xl border border-white/12 bg-black/40"
          >
            <img
              src={resolveBackendUrl(activeUrl)}
              alt={data.prompt || 'Generated image'}
              className="max-h-60 w-full object-contain"
            />
          </a>
        )}

        {/* Thumbnail History (Last 4 Images) */}
        {history.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-white/45">
              Recent ({history.length})
            </p>
            <div className="grid grid-cols-4 gap-1.5">
              {history.map((item) => {
                const isActive = activeUrl === item.url;
                return (
                  <button
                    key={item.filename}
                    type="button"
                    onClick={() => setSelectedUrl(item.url)}
                    title={item.filename}
                    className={`overflow-hidden rounded-lg border transition-colors cursor-pointer ${
                      isActive
                        ? 'border-pink-300 ring-1 ring-pink-300/60'
                        : 'border-white/12 hover:border-white/35'
                    }`}
                  >
                    <img
                      src={resolveBackendUrl(item.url)}
                      alt={item.filename}
                      className="h-12 w-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex items-center gap-2 pt-1">
          {activeUrl && (
            <a
              href={activeUrl}
              download={activeFilename}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/12 px-3 py-2 text-[11px] font-medium text-white hover:bg-pink-400/25 transition-colors"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => void handleOpenFolder()}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-[11px] font-medium text-white/80 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Folder</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
