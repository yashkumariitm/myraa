import { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Download,
  FileText,
  FolderOpen,
  FolderSync,
  HardDrive,
  Loader2,
  Mail,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Unplug,
  Volume2,
  X,
} from 'lucide-react';
import { checkMacBridgeHealth } from '../core/OpenLauncher';
import type { CrossAppTarget, WorkspaceSnapshot } from '../core/WorkspaceManager';
import { formatBytes } from '../core/WorkspacePlanner';

interface MacSetupStatus {
  ok: boolean;
  platform?: string;
  hostApp?: string;
  fullDiskAccess?: boolean;
  folders?: { downloads?: boolean; documents?: boolean; desktop?: boolean };
  pdfEngines?: { pypdf?: boolean; pdfplumber?: boolean; macosVisionOcr?: boolean };
  settingsUrl?: string;
  instructions?: string;
}

interface MacDiscoveredFile {
  name: string;
  path: string;
  relativePath: string;
  extension: string;
  sizeBytes: number;
}

interface WorkspaceDrawerProps {
  open: boolean;
  snapshot: WorkspaceSnapshot;
  onConnectNativeFolder: () => Promise<{ ok: boolean; fallbackNeeded?: boolean; message?: string }>;
  onImportReadOnlyFiles: (files: FileList) => void;
  onDisconnect: () => void;
  onOrganizeFolder: () => void;
  onScanStorage: () => void;
  onSummarizePdfFile: (file: File) => void;
  onSummarizeWorkspacePdf: (query: string) => void;
  onNarrateMacPdf?: (filePath: string, mode: 'summary' | 'full') => void;
  onPreviewMacOrganize?: (rootDir: string, rules: string) => void;
  onDirectMacArrange?: (rootDir: string, rules: string) => void;
  onUndoMacOrganize?: (logId?: string) => void;
  onUndoLastBatch: () => void;
  onPrepareCrossApp: (params: {
    app: CrossAppTarget;
    title: string;
    recipient?: string;
    body?: string;
  }) => void;
  onClearNotice: () => void;
  onClose: () => void;
}

export function WorkspaceDrawer({
  open,
  snapshot,
  onConnectNativeFolder,
  onImportReadOnlyFiles,
  onDisconnect,
  onOrganizeFolder,
  onScanStorage,
  onSummarizePdfFile,
  onSummarizeWorkspacePdf,
  onNarrateMacPdf,
  onPreviewMacOrganize,
  onDirectMacArrange,
  onUndoMacOrganize,
  onUndoLastBatch,
  onPrepareCrossApp,
  onClearNotice,
  onClose,
}: WorkspaceDrawerProps) {
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const [connectMessage, setConnectMessage] = useState<string | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<'idle' | 'checking' | 'connected' | 'offline'>(
    'idle'
  );
  const [macSetup, setMacSetup] = useState<MacSetupStatus | null>(null);
  const [fdaHomeApproved, setFdaHomeApproved] = useState<boolean>(() => {
    try {
      return localStorage.getItem('myraa_fda_home_approved') === 'true';
    } catch {
      return false;
    }
  });
  const [macSearchQuery, setMacSearchQuery] = useState('');
  const [macSearchResults, setMacSearchResults] = useState<MacDiscoveredFile[]>([]);
  const [macSearchError, setMacSearchError] = useState<string | null>(null);
  const [isMacSearching, setIsMacSearching] = useState(false);
  const [macOrganizeRoot, setMacOrganizeRoot] = useState('~/Downloads');
  const [macOrganizeRule, setMacOrganizeRule] = useState<'by_type' | 'by_date'>('by_type');
  const [crossAppTarget, setCrossAppTarget] = useState<CrossAppTarget>('mail');
  const [crossAppTitle, setCrossAppTitle] = useState('');
  const [crossAppBody, setCrossAppBody] = useState('');

  const handleCheckMacSetup = async () => {
    try {
      const res = await fetch('/api/macos/setup-check');
      const data = (await res.json()) as MacSetupStatus;
      setMacSetup(data);
    } catch {
      setMacSetup(null);
    }
  };

  const handleToggleFdaHomeApproved = () => {
    const next = !fdaHomeApproved;
    setFdaHomeApproved(next);
    try {
      localStorage.setItem('myraa_fda_home_approved', next ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
  };

  const handleRunMacSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setIsMacSearching(true);
    setMacSearchError(null);
    try {
      const res = await fetch('/api/macos/files/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: macSearchQuery.trim() || undefined,
          extensions: 'pdf',
          full_disk_access_granted: fdaHomeApproved,
          max_results: 8,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        files?: MacDiscoveredFile[];
        error?: string;
        instructions?: string;
      };
      if (!data.ok) {
        setMacSearchError(data.instructions || data.error || 'Could not search Mac folders.');
        setMacSearchResults([]);
      } else {
        setMacSearchResults(Array.isArray(data.files) ? data.files : []);
      }
    } catch {
      setMacSearchError('Could not connect to Myraa macOS backend.');
    } finally {
      setIsMacSearching(false);
    }
  };

  const handleCheckBridge = async () => {
    setBridgeStatus('checking');
    const health = await checkMacBridgeHealth();
    setBridgeStatus(health.available ? 'connected' : 'offline');
  };

  useEffect(() => {
    if (!open) return;
    void handleCheckBridge();
    void handleCheckMacSetup();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const isConnected = snapshot.accessMode !== 'disconnected';
  const pdfFiles = snapshot.files.filter((f) => f.extension === 'pdf');

  const handlePrimaryConnect = async () => {
    setConnectMessage(null);
    const res = await onConnectNativeFolder();
    if (!res.ok) {
      if (res.message) setConnectMessage(res.message);
      if (res.fallbackNeeded) {
        folderInputRef.current?.click();
      }
    }
  };

  const handleCrossAppSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = crossAppTitle.trim();
    if (!trimmedTitle) return;
    onPrepareCrossApp({
      app: crossAppTarget,
      title: trimmedTitle,
      body: crossAppBody.trim() || undefined,
    });
    setCrossAppTitle('');
    setCrossAppBody('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-end sm:items-stretch"
      role="dialog"
      aria-modal="true"
      aria-label="MacBook local workspace and safety controls"
    >
      <button
        type="button"
        aria-label="Close workspace drawer backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/60 cursor-default"
      />

      <div className="relative z-10 flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-white/12 bg-[#0B0D14]/96 sm:max-h-full sm:w-[440px] sm:rounded-l-3xl sm:rounded-tr-none sm:border-l sm:border-t-0 animate-myraa-enter">
        <div className="mx-auto mt-3 h-1 w-10 rounded-full bg-white/20 sm:hidden" aria-hidden="true" />

        {/* Hidden standard file inputs for iframe/Safari fallback & direct PDF summary */}
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onImportReadOnlyFiles(e.target.files);
              setConnectMessage(null);
            }
            e.target.value = '';
          }}
        />
        <input
          ref={pdfInputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onSummarizePdfFile(file);
              onClose();
            }
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <div>
            <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-white">
              MacBook Workspace
            </h2>
            <p className="text-xs text-white/55">
              Sandboxed folder access with explicit approval gates
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close workspace drawer"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-white/65 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Busy Indicator */}
          {snapshot.isBusy && (
            <div className="flex items-center gap-2.5 rounded-2xl border border-teal-300/20 bg-teal-400/10 px-4 py-3 text-xs text-teal-100">
              <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
              <span>{snapshot.busyLabel || 'Working on workspace…'}</span>
            </div>
          )}

          {/* Notice Banner */}
          {(snapshot.workspaceNotice || connectMessage) && (
            <div className="flex items-start justify-between gap-3 rounded-2xl border border-white/12 bg-white/[0.045] px-4 py-3 text-xs leading-relaxed text-white/80">
              <p>{snapshot.workspaceNotice || connectMessage}</p>
              <button
                type="button"
                onClick={() => {
                  setConnectMessage(null);
                  onClearNotice();
                }}
                aria-label="Dismiss workspace notice"
                className="flex min-h-[32px] min-w-[32px] shrink-0 items-center justify-center rounded-lg text-white/50 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Folder Connection Section */}
          <section aria-labelledby="folder-connection-heading" className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="folder-connection-heading" className="text-sm font-medium text-white">
                Connected Folder
              </h3>
              <span className="text-xs text-white/50">
                {snapshot.accessMode === 'readwrite'
                  ? 'Read & Write'
                  : snapshot.accessMode === 'readonly'
                    ? 'Read-only preview'
                    : 'Not connected'}
              </span>
            </div>

            {!isConnected ? (
              <div className="space-y-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
                <p className="text-xs leading-relaxed text-white/65">
                  Pick a single folder (such as Downloads or Documents). System and credential files are always blocked, and every move or cleanup requires your approval.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handlePrimaryConnect()}
                    className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-white text-[#06070B] px-4 text-xs font-semibold whitespace-nowrap transition-colors hover:bg-white/90 cursor-pointer"
                  >
                    <FolderOpen className="h-4 w-4" aria-hidden="true" />
                    <span>Connect Folder</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => pdfInputRef.current?.click()}
                    className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/14 bg-white/[0.04] px-4 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/10 cursor-pointer"
                  >
                    <FileText className="h-4 w-4" aria-hidden="true" />
                    <span>Summarize PDF</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 rounded-2xl border border-white/[0.1] bg-white/[0.035] p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">{snapshot.folderName}</p>
                    <p className="mt-0.5 font-mono text-xs tabular-nums text-white/55">
                      {snapshot.files.length} files ·{' '}
                      {formatBytes(snapshot.storageReport?.totalBytes ?? 0)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onDisconnect}
                    aria-label="Disconnect MacBook folder"
                    className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-white/60 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
                  >
                    <Unplug className="h-4 w-4" />
                  </button>
                </div>

                {/* Primary Safe Actions */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={snapshot.isBusy}
                    onClick={() => {
                      onOrganizeFolder();
                      onClose();
                    }}
                    className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/12 bg-white/[0.05] px-3 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/12 cursor-pointer"
                  >
                    <FolderSync className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                    <span>Organize Folder</span>
                  </button>
                  <button
                    type="button"
                    disabled={snapshot.isBusy}
                    onClick={() => {
                      onScanStorage();
                      onClose();
                    }}
                    className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/12 bg-white/[0.05] px-3 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/12 cursor-pointer"
                  >
                    <HardDrive className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                    <span>Scan Cleanup</span>
                  </button>
                </div>

                {/* Undo Bar */}
                {snapshot.lastUndoBatch && (
                  <button
                    type="button"
                    disabled={snapshot.isBusy}
                    onClick={onUndoLastBatch}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-teal-300/25 bg-teal-400/10 px-3 text-xs font-medium text-teal-100 transition-colors hover:bg-teal-400/18 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Undo: {snapshot.lastUndoBatch.label}</span>
                  </button>
                )}
              </div>
            )}
          </section>

          {/* PDF Summaries */}
          <section aria-labelledby="pdf-section-heading" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 id="pdf-section-heading" className="text-sm font-medium text-white">
                PDF Summaries
              </h3>
              <button
                type="button"
                onClick={() => pdfInputRef.current?.click()}
                className="min-h-[36px] text-xs font-medium text-teal-300 transition-colors hover:text-teal-200 cursor-pointer"
              >
                Choose PDF…
              </button>
            </div>
            {pdfFiles.length > 0 ? (
              <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08] bg-white/[0.02]">
                {pdfFiles.slice(0, 5).map((pdf) => (
                  <button
                    key={pdf.id}
                    type="button"
                    onClick={() => {
                      onSummarizeWorkspacePdf(pdf.name);
                      onClose();
                    }}
                    className="flex min-h-[48px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.05] cursor-pointer"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileText className="h-4 w-4 shrink-0 text-pink-300/85" aria-hidden="true" />
                      <span className="truncate text-xs font-medium text-white/90">{pdf.name}</span>
                    </div>
                    <span className="shrink-0 font-mono text-xs tabular-nums text-white/50">
                      {formatBytes(pdf.sizeBytes)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-white/50">
                Pick any PDF or ask Myraa &ldquo;Summarize my latest PDF&rdquo; once a folder is connected.
              </p>
            )}
          </section>

          {/* Cross-App Handoff Composer (Tier 2) */}
          <section aria-labelledby="cross-app-heading" className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="cross-app-heading" className="text-sm font-medium text-white">
                Cross-App Handoff
              </h3>
              <span className="text-xs text-white/50">Tier 2 approval</span>
            </div>

            <form
              onSubmit={handleCrossAppSubmit}
              className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4"
            >
              <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Target desktop app">
                {(
                  [
                    { id: 'mail', label: 'Mail', Icon: Mail },
                    { id: 'shortcuts', label: 'Shortcuts', Icon: Sparkles },
                    { id: 'calendar', label: 'Calendar', Icon: Calendar },
                    { id: 'notes', label: 'Notes', Icon: FileText },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const active = crossAppTarget === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setCrossAppTarget(id)}
                      aria-pressed={active}
                      className={`flex min-h-[44px] flex-col items-center justify-center gap-1 rounded-xl border text-[11px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-white/25 bg-white/12 text-white'
                          : 'border-white/[0.06] bg-white/[0.02] text-white/60 hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              <div>
                <label htmlFor="cross-app-title" className="sr-only">
                  Action title or shortcut name
                </label>
                <input
                  id="cross-app-title"
                  type="text"
                  value={crossAppTitle}
                  onChange={(e) => setCrossAppTitle(e.target.value)}
                  placeholder={
                    crossAppTarget === 'shortcuts'
                      ? 'Shortcut name (e.g. Morning Brief)'
                      : crossAppTarget === 'calendar'
                        ? 'Event title'
                        : 'Subject or note title'
                  }
                  className="w-full min-h-[44px] rounded-xl border border-white/10 bg-black/30 px-3.5 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="cross-app-body" className="sr-only">
                  Details or message body
                </label>
                <textarea
                  id="cross-app-body"
                  rows={2}
                  value={crossAppBody}
                  onChange={(e) => setCrossAppBody(e.target.value)}
                  placeholder="Optional details or notes…"
                  className="w-full rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none resize-none"
                />
              </div>

              <button
                type="submit"
                disabled={!crossAppTitle.trim()}
                className={`flex min-h-[44px] w-full items-center justify-center rounded-xl text-xs font-medium transition-colors ${
                  crossAppTitle.trim()
                    ? 'bg-white/14 text-white hover:bg-white/22 cursor-pointer'
                    : 'bg-white/[0.05] text-white/35 cursor-not-allowed'
                }`}
              >
                Review & Approve Handoff
              </button>
            </form>
          </section>

          {/* macOS Full Disk Access, PDF Engine & Lip-Sync Narration Search */}
          <section aria-labelledby="macos-fda-heading" className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="macos-fda-heading" className="text-sm font-medium text-white">
                macOS PDF & Full Disk Access
              </h3>
              <span
                className={`text-xs ${
                  macSetup?.fullDiskAccess ? 'text-teal-300' : 'text-amber-300'
                }`}
              >
                {macSetup?.fullDiskAccess
                  ? `FDA Active (${macSetup.hostApp || 'Mac'})`
                  : macSetup
                    ? `Host: ${macSetup.hostApp || 'Mac'}`
                    : 'Checking…'}
              </span>
            </div>

            <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
              {macSetup && !macSetup.fullDiskAccess ? (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-300/20 bg-amber-400/10 p-3 text-xs leading-relaxed text-amber-100/90">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                  <div className="space-y-1.5">
                    <p>{macSetup.instructions}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {macSetup.settingsUrl && (
                        <a
                          href={macSetup.settingsUrl}
                          className="inline-flex min-h-[30px] items-center rounded-lg bg-amber-300/20 px-2.5 text-[11px] font-medium text-amber-100 hover:bg-amber-300/30"
                        >
                          Open Full Disk Access
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCheckMacSetup()}
                        className="inline-flex min-h-[30px] items-center rounded-lg border border-white/15 px-2.5 text-[11px] font-medium text-white/85 hover:bg-white/10 cursor-pointer"
                      >
                        Re-check
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs leading-relaxed text-white/65">
                  Search &amp; extract PDFs across folders via <span className="font-mono text-white/85">pdfplumber/pypdf</span> (with Vision OCR fallback). Credential &amp; system paths (<span className="font-mono text-white/80">~/.ssh</span>, keychains, <span className="font-mono text-white/80">/System</span>) remain blocked.
                </p>
              )}

              {/* Explicit opt-in for defaulting list_or_search_files root_dir to ~ */}
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-black/25 px-3.5 py-2.5 text-xs text-white/85">
                <span>Default search root to Home (<code className="font-mono">~</code>)</span>
                <input
                  type="checkbox"
                  checked={fdaHomeApproved}
                  onChange={handleToggleFdaHomeApproved}
                  className="h-4 w-4 accent-pink-400 cursor-pointer"
                />
              </label>

              {/* Quick Mac PDF Search & Lip-Sync Read */}
              <form onSubmit={(e) => void handleRunMacSearch(e)} className="flex gap-2">
                <input
                  type="text"
                  value={macSearchQuery}
                  onChange={(e) => setMacSearchQuery(e.target.value)}
                  placeholder={
                    fdaHomeApproved
                      ? 'Search PDFs across ~ (e.g. invoice)…'
                      : 'Search PDFs in ~/Downloads…'
                  }
                  className="min-h-[40px] flex-1 rounded-xl border border-white/10 bg-black/30 px-3 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={isMacSearching}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/14 px-3.5 text-xs font-medium text-white hover:bg-white/22 cursor-pointer"
                >
                  {isMacSearching ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Find</span>
                </button>
              </form>

              {macSearchError && (
                <p className="text-xs leading-relaxed text-rose-200/90">{macSearchError}</p>
              )}

              {macSearchResults.length > 0 && (
                <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-black/25">
                  {macSearchResults.map((item) => (
                    <div
                      key={item.path}
                      className="flex items-center justify-between gap-2 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-white/90">{item.name}</p>
                        <p className="truncate font-mono text-[10px] text-white/45">
                          {item.relativePath} · {formatBytes(item.sizeBytes)}
                        </p>
                      </div>
                      {onNarrateMacPdf && (
                        <button
                          type="button"
                          onClick={() => {
                            onNarrateMacPdf(item.path, 'summary');
                            onClose();
                          }}
                          className="flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg bg-pink-500/22 border border-pink-300/25 px-2.5 text-[11px] font-medium text-pink-100 hover:bg-pink-500/32 cursor-pointer"
                        >
                          <Volume2 className="h-3 w-3" aria-hidden="true" />
                          <span>Narrate</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {/* Safe Mac Folder Organizer (Dry-Run Preview + ~/.mayra/move_logs Undo) */}
              {onPreviewMacOrganize && (
                <div className="space-y-2 border-t border-white/[0.07] pt-3">
                  <p className="text-[11px] font-medium text-white/75">
                    Safe Folder Organizer (Live Overlay + Undo)
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={macOrganizeRoot}
                      onChange={(e) => setMacOrganizeRoot(e.target.value)}
                      placeholder="~/Downloads"
                      aria-label="Mac folder to organize"
                      className="min-h-[38px] flex-1 rounded-xl border border-white/10 bg-black/30 px-3 font-mono text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
                    />
                    <select
                      value={macOrganizeRule}
                      onChange={(e) =>
                        setMacOrganizeRule(e.target.value === 'by_date' ? 'by_date' : 'by_type')
                      }
                      aria-label="Organization rule"
                      className="min-h-[38px] rounded-xl border border-white/10 bg-black/40 px-2.5 text-xs text-white focus:border-white/30 focus:outline-none"
                    >
                      <option value="by_type">By Type</option>
                      <option value="by_date">By Date</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {onDirectMacArrange && (
                      <button
                        type="button"
                        disabled={!macOrganizeRoot.trim()}
                        onClick={() => {
                          onDirectMacArrange(macOrganizeRoot.trim(), macOrganizeRule);
                          onClose();
                        }}
                        className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-pink-300/30 bg-pink-500/22 px-3 text-xs font-medium text-pink-100 transition-colors hover:bg-pink-500/32 cursor-pointer"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-pink-200" aria-hidden="true" />
                        <span>Arrange Now</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!macOrganizeRoot.trim()}
                      onClick={() => {
                        onPreviewMacOrganize(macOrganizeRoot.trim(), macOrganizeRule);
                        onClose();
                      }}
                      className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-teal-300/25 bg-teal-400/14 px-3 text-xs font-medium text-teal-100 transition-colors hover:bg-teal-400/24 cursor-pointer ${
                        onDirectMacArrange ? '' : 'col-span-2'
                      }`}
                    >
                      <FolderSync className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                      <span>Dry-Run Preview</span>
                    </button>
                  </div>

                  {snapshot.lastMacOrganizeUndo && onUndoMacOrganize && (
                    <button
                      type="button"
                      disabled={snapshot.isBusy}
                      onClick={() => onUndoMacOrganize(snapshot.lastMacOrganizeUndo?.logId)}
                      className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-amber-300/25 bg-amber-400/12 px-3 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-400/20 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="truncate">
                        Undo Sort ({snapshot.lastMacOrganizeUndo.moveCount} files ·{' '}
                        {snapshot.lastMacOrganizeUndo.logId})
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Native MacBook Launcher Bridge */}
          <section aria-labelledby="mac-bridge-heading" className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="mac-bridge-heading" className="text-sm font-medium text-white">
                MacBook App & File Launcher
              </h3>
              <span
                className={`text-xs ${
                  bridgeStatus === 'connected' ? 'text-teal-300' : 'text-white/50'
                }`}
              >
                {bridgeStatus === 'connected'
                  ? 'Bridge connected'
                  : bridgeStatus === 'checking'
                    ? 'Checking…'
                    : 'Optional helper'}
              </span>
            </div>

            <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
              <p className="text-xs leading-relaxed text-white/65">
                Lets Myraa run macOS <span className="font-mono text-white/80">open</span> and{' '}
                <span className="font-mono text-white/80">open -a</span> directly on your MacBook
                for apps (Chrome, Spotify, Finder), URLs, and local files — with strict input validation and no shell execution.
              </p>

              <div className="flex items-center gap-2 rounded-xl border border-white/[0.07] bg-black/35 px-3 py-2 font-mono text-[11px] text-white/80">
                <Terminal className="h-3.5 w-3.5 shrink-0 text-teal-300" aria-hidden="true" />
                <code className="truncate">python3 myraa_mac_bridge.py --serve</code>
              </div>

              <div className="flex flex-wrap gap-2">
                <a
                  href="/api/system/mac-bridge"
                  download="myraa_mac_bridge.py"
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-white/14 px-3.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/22"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Download Bridge</span>
                </a>
                <button
                  type="button"
                  onClick={() => void handleCheckBridge()}
                  className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/14 bg-white/[0.04] px-3.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-white/10 cursor-pointer"
                >
                  {bridgeStatus === 'connected' ? (
                    <Check className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{bridgeStatus === 'connected' ? 'Connected' : 'Check Bridge'}</span>
                </button>
              </div>
            </div>
          </section>

          {/* Safety Architecture Summary */}
          <section className="border-t border-white/[0.06] pt-4 text-xs leading-relaxed text-white/50">
            <div className="flex items-center gap-2 text-white/75 font-medium">
              <ShieldCheck className="h-4 w-4 text-teal-300" aria-hidden="true" />
              <span>Safety Guardrails Active</span>
            </div>
            <p className="mt-1.5">
              Hidden dotfiles, keys, and system folders are blocked. Storage cleanup stages files in{' '}
              <span className="font-mono text-white/70">_Myraa_Trash_Review</span> instead of deleting permanently.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
