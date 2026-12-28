import { useEffect } from 'react';
import {
  ArrowRight,
  Calendar,
  FileText,
  FolderKanban,
  Mail,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { PendingApproval, WorkspaceAccessMode } from '../core/WorkspaceManager';
import { formatBytes } from '../core/WorkspacePlanner';

interface ApprovalGateModalProps {
  approval: PendingApproval | null;
  accessMode: WorkspaceAccessMode;
  isBusy: boolean;
  onApprove: () => void;
  onReject: () => void;
}

export function ApprovalGateModal({
  approval,
  accessMode,
  isBusy,
  onApprove,
  onReject,
}: ApprovalGateModalProps) {
  useEffect(() => {
    if (!approval) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        onReject();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [approval, isBusy, onReject]);

  if (!approval) return null;

  const isReadOnlyFileOp =
    accessMode !== 'readwrite' && (approval.kind === 'organize' || approval.kind === 'cleanup');

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={approval.title}
    >
      <button
        type="button"
        aria-label="Cancel approval gate"
        onClick={() => !isBusy && onReject()}
        className="fixed inset-0 bg-black/70 cursor-default"
      />

      <div className="relative z-10 flex max-h-[86dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/14 bg-[#0D1018]/96 shadow-[0_24px_80px_rgba(0,0,0,0.75)] sm:rounded-3xl animate-myraa-enter">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] px-6 py-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-white/60">
              <ShieldCheck
                className={`h-4 w-4 shrink-0 ${
                  approval.tier === 1 ? 'text-teal-300' : 'text-amber-300'
                }`}
                aria-hidden="true"
              />
              <span>
                {approval.tier === 1
                  ? 'Tier 1 · Reversible with one-tap Undo'
                  : approval.kind === 'agent-confirm'
                    ? 'Tier 2 · Destructive macOS Action Confirmation'
                    : approval.kind === 'cleanup'
                      ? 'Tier 2 · Safe Trash Staging (No Permanent Delete)'
                      : 'Tier 2 · Cross-App Desktop Handoff'}
              </span>
            </div>
            <h2 className="mt-1.5 font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight text-white">
              {approval.title}
            </h2>
            <p className="mt-1 text-sm text-white/65 leading-relaxed">{approval.description}</p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onReject}
            aria-label="Close approval modal"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-white/60 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Preview Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {approval.kind === 'agent-confirm' && (
            <div className="space-y-2.5 rounded-2xl border border-amber-300/20 bg-amber-400/[0.06] p-4 text-xs">
              <div className="flex items-center justify-between gap-2 text-amber-100">
                <span className="font-mono font-semibold">{approval.action.tool}</span>
                {approval.action.category && (
                  <span className="rounded-md bg-amber-300/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                    {approval.action.category.replace('_', '/')}
                  </span>
                )}
              </div>
              <p className="text-white/80 leading-relaxed">{approval.action.goal}</p>
              <pre className="max-h-36 overflow-auto rounded-xl bg-black/35 p-3 font-mono text-[11px] text-white/75">
                {JSON.stringify(approval.action.params, null, 2)}
              </pre>
            </div>
          )}

          {approval.kind === 'macos-organize' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/60">
                {Object.entries(approval.categoryCounts).map(([folder, count], idx) => (
                  <span key={folder} className="inline-flex items-center gap-1.5">
                    {idx > 0 && <span aria-hidden="true">·</span>}
                    <span className="text-white/90 font-medium">{folder}</span>
                    <span className="font-mono tabular-nums">({count})</span>
                  </span>
                ))}
              </div>

              <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08] bg-white/[0.025]">
                {approval.moves.slice(0, 14).map((move) => (
                  <div
                    key={move.source}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2 text-white/85">
                      <FolderKanban className="h-3.5 w-3.5 shrink-0 text-teal-300/80" aria-hidden="true" />
                      <span className="truncate">{move.fileName}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 text-white/55">
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      <span className="font-medium text-white/80">
                        {move.targetFolder}/{move.destinationName !== move.fileName ? move.destinationName : ''}
                      </span>
                    </div>
                  </div>
                ))}
                {approval.moves.length > 14 && (
                  <div className="px-4 py-2.5 text-xs text-white/50">
                    + {approval.moves.length - 14} more planned moves
                  </div>
                )}
              </div>
            </div>
          )}

          {approval.kind === 'organize' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/60">
                {Object.entries(approval.plan.categoryCounts).map(([folder, count], idx) => (
                  <span key={folder} className="inline-flex items-center gap-1.5">
                    {idx > 0 && <span aria-hidden="true">·</span>}
                    <span className="text-white/90 font-medium">{folder}</span>
                    <span className="font-mono tabular-nums">({count})</span>
                  </span>
                ))}
              </div>

              <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08] bg-white/[0.025]">
                {approval.plan.moves.slice(0, 14).map((move) => (
                  <div
                    key={move.fileId}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2 text-white/85">
                      <FolderKanban className="h-3.5 w-3.5 shrink-0 text-teal-300/80" aria-hidden="true" />
                      <span className="truncate">{move.fileName}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 text-white/55">
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      <span className="font-medium text-white/80">{move.targetFolder}/</span>
                    </div>
                  </div>
                ))}
                {approval.plan.moves.length > 14 && (
                  <div className="px-4 py-2.5 text-xs text-white/50">
                    + {approval.plan.moves.length - 14} more files
                  </div>
                )}
              </div>
            </div>
          )}

          {approval.kind === 'cleanup' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-white/65">
                <span>Destination: {approval.plan.stagingFolder}/</span>
                <span className="font-mono tabular-nums text-amber-200">
                  {formatBytes(approval.plan.totalReclaimableBytes)} reclaimable
                </span>
              </div>

              <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08] bg-white/[0.025]">
                {approval.plan.items.slice(0, 14).map((item) => (
                  <div
                    key={item.fileId}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-white/90">
                        <Trash2 className="h-3.5 w-3.5 shrink-0 text-amber-300/85" aria-hidden="true" />
                        <span className="truncate font-medium">{item.fileName}</span>
                      </div>
                      <p className="mt-0.5 truncate pl-5 text-white/55">{item.reasonLabel}</p>
                    </div>
                    <span className="shrink-0 font-mono tabular-nums text-white/65">
                      {formatBytes(item.sizeBytes)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {approval.kind === 'cross-app' && (
            <div className="rounded-2xl border border-white/[0.09] bg-white/[0.03] p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-sm font-medium text-white">
                {approval.proposal.app === 'mail' && <Mail className="h-4 w-4 text-sky-300" aria-hidden="true" />}
                {approval.proposal.app === 'calendar' && <Calendar className="h-4 w-4 text-pink-300" aria-hidden="true" />}
                {approval.proposal.app === 'shortcuts' && <Sparkles className="h-4 w-4 text-amber-300" aria-hidden="true" />}
                {approval.proposal.app === 'notes' && <FileText className="h-4 w-4 text-teal-300" aria-hidden="true" />}
                <span>{approval.proposal.appLabel}</span>
              </div>
              {approval.proposal.recipient && (
                <p className="text-xs text-white/70">To: {approval.proposal.recipient}</p>
              )}
              <p className="text-sm text-white/90">{approval.proposal.title}</p>
              {approval.proposal.body && (
                <p className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-xl bg-black/30 p-3 text-xs leading-relaxed text-white/70">
                  {approval.proposal.body}
                </p>
              )}
            </div>
          )}

          {isReadOnlyFileOp && (
            <p className="mt-3 rounded-xl border border-amber-300/20 bg-amber-400/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100/90">
              Folder is connected in read-only preview mode. To apply moves directly on disk, open Myraa in a top-level Chrome, Arc, or Edge tab and reconnect the folder.
            </p>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] px-6 py-4">
          <button
            type="button"
            disabled={isBusy}
            onClick={onReject}
            className="flex min-h-[44px] items-center justify-center rounded-xl border border-white/12 px-4 text-sm font-medium text-white/80 whitespace-nowrap transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy || isReadOnlyFileOp}
            onClick={onApprove}
            className={`flex min-h-[44px] items-center justify-center rounded-xl px-5 text-sm font-medium whitespace-nowrap transition-colors ${
              isBusy || isReadOnlyFileOp
                ? 'bg-white/10 text-white/35 cursor-not-allowed'
                : approval.tier === 1
                  ? 'bg-teal-400 text-[#06070B] hover:bg-teal-300 cursor-pointer'
                  : 'bg-amber-300 text-[#06070B] hover:bg-amber-200 cursor-pointer'
            }`}
          >
            {isBusy
              ? 'Running…'
              : approval.kind === 'agent-confirm'
                ? 'Approve & Continue'
                : approval.kind === 'cross-app'
                  ? 'Approve & Launch'
                  : approval.kind === 'cleanup'
                    ? 'Move to Review Folder'
                    : 'Approve & Sort'}
          </button>
        </div>
      </div>
    </div>
  );
}
