import { useEffect } from 'react';
import { ExternalLink, FileText, Mail, Square, Volume2, X } from 'lucide-react';
import type { PdfSummaryResult } from '../core/WorkspaceManager';
import { formatBytes } from '../core/WorkspacePlanner';

interface PdfSummaryModalProps {
  summary: PdfSummaryResult | null;
  isNarrating?: boolean;
  onNarrate?: (summary: PdfSummaryResult, mode: 'summary' | 'full') => void;
  onStopNarration?: () => void;
  onClose: () => void;
  onDraftMail: (summary: PdfSummaryResult) => void;
}

export function PdfSummaryModal({
  summary,
  isNarrating = false,
  onNarrate,
  onStopNarration,
  onClose,
  onDraftMail,
}: PdfSummaryModalProps) {
  useEffect(() => {
    if (!summary) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [summary, onClose]);

  if (!summary) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`PDF Summary for ${summary.fileName}`}
    >
      <button
        type="button"
        aria-label="Close PDF summary backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/70 cursor-default"
      />

      <div className="relative z-10 flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-white/14 bg-[#0D1018]/96 shadow-[0_24px_80px_rgba(0,0,0,0.75)] sm:rounded-3xl animate-myraa-enter">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] px-6 py-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-white/55">
              <FileText className="h-3.5 w-3.5 text-pink-300 shrink-0" aria-hidden="true" />
              <span className="truncate">{summary.fileName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums shrink-0">
                {formatBytes(summary.sizeBytes)}
              </span>
            </div>
            <h2 className="mt-1.5 font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight text-white">
              {summary.headline}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close PDF summary"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-white/60 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {summary.note && (
            <div className="rounded-2xl border border-amber-300/25 bg-amber-400/10 px-4 py-2.5 text-xs leading-relaxed text-amber-100">
              {summary.note}
            </div>
          )}

          <section>
            <h3 className="text-xs font-medium text-white/50">Executive Summary</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-white/90">{summary.summary}</p>
          </section>

          {summary.keyPoints.length > 0 && (
            <section>
              <h3 className="text-xs font-medium text-white/50">Key Takeaways</h3>
              <ul className="mt-2 space-y-2">
                {summary.keyPoints.map((point, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 text-sm text-white/80 leading-relaxed">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-teal-300" aria-hidden="true" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {summary.actionItems.length > 0 && (
            <section>
              <h3 className="text-xs font-medium text-white/50">Action Items</h3>
              <ul className="mt-2 space-y-1.5">
                {summary.actionItems.map((item, idx) => (
                  <li key={idx} className="text-sm text-amber-100/90 leading-relaxed">
                    • {item}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/[0.08] px-6 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {onNarrate && !isNarrating && (
              <button
                type="button"
                onClick={() => onNarrate(summary, 'summary')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-pink-500/22 border border-pink-300/30 px-4 text-xs font-medium text-pink-100 whitespace-nowrap transition-colors hover:bg-pink-500/32 cursor-pointer"
              >
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Read Summary (Lip-Sync)</span>
              </button>
            )}

            {onNarrate && summary.filePath && !isNarrating && (
              <button
                type="button"
                onClick={() => onNarrate(summary, 'full')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/14 bg-white/[0.05] px-3.5 text-xs font-medium text-white/90 whitespace-nowrap transition-colors hover:bg-white/12 cursor-pointer"
              >
                <Volume2 className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                <span>Read Full PDF</span>
              </button>
            )}

            {isNarrating && onStopNarration && (
              <button
                type="button"
                onClick={onStopNarration}
                className="flex min-h-[44px] items-center gap-2 rounded-xl border border-rose-300/35 bg-rose-500/25 px-4 text-xs font-semibold text-rose-100 whitespace-nowrap transition-colors hover:bg-rose-500/35 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>Stop Reading</span>
              </button>
            )}

            {summary.previewUrl && (
              <a
                href={summary.previewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/12 px-3.5 text-xs font-medium text-white/85 whitespace-nowrap transition-colors hover:bg-white/10 hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Open PDF</span>
              </a>
            )}
          </div>

          <button
            type="button"
            onClick={() => onDraftMail(summary)}
            className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/12 px-4 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/20 cursor-pointer"
          >
            <Mail className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Draft in Apple Mail</span>
          </button>
        </div>
      </div>
    </div>
  );
}
