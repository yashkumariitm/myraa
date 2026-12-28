import {
  analyzeStorage,
  buildCleanupPlan,
  buildOrganizationPlan,
  categorizeFileName,
  extractExtension,
  findMatchingPdf,
  formatBytes,
  isSensitiveOrBlockedName,
  STAGING_TRASH_FOLDER,
  type CleanupPlan,
  type OrganizationPlan,
  type StorageReport,
  type WorkspaceFileEntry,
} from './WorkspacePlanner';

export type WorkspaceAccessMode = 'disconnected' | 'readwrite' | 'readonly';

export interface UndoMoveRecord {
  fileName: string;
  originalParentPath: string;
  currentFolder: string;
}

export interface UndoBatch {
  id: string;
  label: string;
  createdAt: number;
  records: UndoMoveRecord[];
}

export interface PdfSummaryResult {
  fileName: string;
  filePath?: string;
  sizeBytes: number;
  headline: string;
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  previewUrl: string | null;
  narrationChunks?: string[];
  isScanned?: boolean;
  note?: string | null;
}

export type CrossAppTarget = 'mail' | 'shortcuts' | 'calendar' | 'notes';

export interface CrossAppProposal {
  id: string;
  app: CrossAppTarget;
  appLabel: string;
  title: string;
  detail: string;
  recipient?: string;
  subject?: string;
  body?: string;
  shortcutName?: string;
  launchUrl?: string;
  icsContent?: string;
  icsFileName?: string;
}

export interface MacPlannedMove {
  source: string;
  destination: string;
  fileName: string;
  destinationName: string;
  targetFolder: string;
}

export interface MacOrganizeUndoRecord {
  logId: string;
  rootDir: string;
  moveCount: number;
  logPath?: string;
}

export interface AgentConfirmRecord {
  goal: string;
  tool: string;
  params: Record<string, unknown>;
  category: string | null;
  reason: string;
  endpoint?: string;
  resumeState?: Record<string, unknown>;
}

export type PendingApproval =
  | {
      id: string;
      tier: 1;
      kind: 'organize';
      title: string;
      description: string;
      plan: OrganizationPlan;
    }
  | {
      id: string;
      tier: 1;
      kind: 'macos-organize';
      title: string;
      description: string;
      rootDir: string;
      rules: string | Record<string, unknown>;
      moves: MacPlannedMove[];
      categoryCounts: Record<string, number>;
    }
  | {
      id: string;
      tier: 2;
      kind: 'agent-confirm';
      title: string;
      description: string;
      action: AgentConfirmRecord;
    }
  | {
      id: string;
      tier: 2;
      kind: 'cleanup';
      title: string;
      description: string;
      plan: CleanupPlan;
      report: StorageReport;
    }
  | {
      id: string;
      tier: 2;
      kind: 'cross-app';
      title: string;
      description: string;
      proposal: CrossAppProposal;
    };

export interface WorkspaceSnapshot {
  accessMode: WorkspaceAccessMode;
  folderName: string | null;
  files: WorkspaceFileEntry[];
  storageReport: StorageReport | null;
  pendingApproval: PendingApproval | null;
  lastUndoBatch: UndoBatch | null;
  lastMacOrganizeUndo: MacOrganizeUndoRecord | null;
  activePdfSummary: PdfSummaryResult | null;
  isBusy: boolean;
  busyLabel: string | null;
  workspaceNotice: string | null;
}

interface DirectoryHandleLike {
  name: string;
  kind: 'directory';
  entries(): AsyncIterableIterator<[string, FileSystemHandleLike]>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
}

interface FileHandleLike {
  name: string;
  kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: BufferSource | Blob | string): Promise<void>;
    close(): Promise<void>;
  }>;
  move?: (destDir: DirectoryHandleLike, newName?: string) => Promise<void>;
}

type FileSystemHandleLike = DirectoryHandleLike | FileHandleLike;

type WorkspaceListener = (snapshot: WorkspaceSnapshot) => void;

const MAX_PDF_BYTES = 12 * 1024 * 1024; // 12 MB safe upload cap

async function sha256Hex(file: File): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  try {
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function triggerSafeDownload(content: string, fileName: string, mimeType: string) {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function triggerSafeSchemeLaunch(url: string) {
  if (typeof document === 'undefined') return;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export class WorkspaceManager {
  private snapshot: WorkspaceSnapshot = {
    accessMode: 'disconnected',
    folderName: null,
    files: [],
    storageReport: null,
    pendingApproval: null,
    lastUndoBatch: null,
    lastMacOrganizeUndo: null,
    activePdfSummary: null,
    isBusy: false,
    busyLabel: null,
    workspaceNotice: null,
  };

  private listeners = new Set<WorkspaceListener>();
  private rootHandle: DirectoryHandleLike | null = null;
  private fileHandleMap = new Map<string, FileHandleLike>();
  private rawFileMap = new Map<string, File>();

  getSnapshot(): WorkspaceSnapshot {
    return this.snapshot;
  }

  subscribe(listener: WorkspaceListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private commit(patch: Partial<WorkspaceSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  supportsNativeDirectoryPicker(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
        'function'
    );
  }

  /**
   * Attempts Chromium's native read/write directory picker.
   * Returns { ok: true } or { ok: false, fallbackNeeded: true } if blocked by iframe/browser.
   */
  async connectNativeFolder(): Promise<{ ok: boolean; fallbackNeeded?: boolean; message?: string }> {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;

    if (!picker) {
      return {
        ok: false,
        fallbackNeeded: true,
        message: 'Native folder writes require Chrome, Arc, Edge, or Brave. Use Browse Folder for read-only scan & PDF summaries.',
      };
    }

    try {
      const handle = await picker({ mode: 'readwrite' });
      this.rootHandle = handle;
      this.rawFileMap.clear();
      this.commit({
        accessMode: 'readwrite',
        folderName: handle.name,
        pendingApproval: null,
        lastUndoBatch: null,
        workspaceNotice: null,
      });
      await this.refreshNativeFolder();
      return { ok: true };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { ok: false, message: 'Folder selection cancelled.' };
      }
      if (err instanceof DOMException && err.name === 'SecurityError') {
        return {
          ok: false,
          fallbackNeeded: true,
          message:
            'Embedded preview frames restrict direct folder writes. Switching to Browse Folder for safe scanning and PDF summaries.',
        };
      }
      return {
        ok: false,
        fallbackNeeded: true,
        message: err instanceof Error ? err.message : 'Unable to open folder picker.',
      };
    }
  }

  /**
   * Loads a read-only folder snapshot from standard <input webkitdirectory> FileList.
   */
  async importReadOnlyFileList(fileList: FileList | File[]): Promise<void> {
    const items = Array.from(fileList);
    if (items.length === 0) return;

    this.rootHandle = null;
    this.fileHandleMap.clear();
    this.rawFileMap.clear();

    const firstPath = (items[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    const folderName = firstPath.includes('/') ? firstPath.split('/')[0] : 'Selected Files';

    const entries: WorkspaceFileEntry[] = [];
    for (const file of items) {
      if (isSensitiveOrBlockedName(file.name)) continue;
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const stripped = rel.startsWith(`${folderName}/`) ? rel.slice(folderName.length + 1) : rel;
      const parts = stripped.split('/');
      if (parts.length > 3) continue; // Safe depth limit
      const parentFolder = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
      const id = `ro:${stripped}`;
      this.rawFileMap.set(id, file);
      entries.push({
        id,
        name: file.name,
        relativePath: stripped,
        parentFolder,
        sizeBytes: file.size,
        lastModified: file.lastModified,
        extension: extractExtension(file.name),
        category: categorizeFileName(file.name),
      });
    }

    this.commit({
      accessMode: 'readonly',
      folderName,
      files: entries,
      storageReport: analyzeStorage(entries),
      pendingApproval: null,
      lastUndoBatch: null,
      workspaceNotice:
        'Connected in read-only mode (full read & write folder organization unlocks when opened in a top-level Chrome/Arc/Edge tab).',
    });
  }

  disconnectWorkspace() {
    if (this.snapshot.activePdfSummary?.previewUrl) {
      URL.revokeObjectURL(this.snapshot.activePdfSummary.previewUrl);
    }
    this.rootHandle = null;
    this.fileHandleMap.clear();
    this.rawFileMap.clear();
    this.commit({
      accessMode: 'disconnected',
      folderName: null,
      files: [],
      storageReport: null,
      pendingApproval: null,
      lastUndoBatch: null,
      activePdfSummary: null,
      isBusy: false,
      busyLabel: null,
      workspaceNotice: null,
    });
  }

  async refreshNativeFolder(): Promise<WorkspaceFileEntry[]> {
    if (!this.rootHandle) return this.snapshot.files;

    this.commit({ isBusy: true, busyLabel: 'Scanning folder…' });
    const entries: WorkspaceFileEntry[] = [];
    this.fileHandleMap.clear();

    const walk = async (dir: DirectoryHandleLike, prefix: string, depth: number) => {
      if (depth > 2) return;
      for await (const [name, handle] of dir.entries()) {
        if (isSensitiveOrBlockedName(name)) continue;
        const relPath = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'file') {
          try {
            const file = await handle.getFile();
            const id = `rw:${relPath}`;
            this.fileHandleMap.set(id, handle);
            entries.push({
              id,
              name,
              relativePath: relPath,
              parentFolder: prefix,
              sizeBytes: file.size,
              lastModified: file.lastModified,
              extension: extractExtension(name),
              category: categorizeFileName(name),
            });
          } catch {
            // Skip unreadable entries safely
          }
        } else if (handle.kind === 'directory' && depth < 2) {
          await walk(handle, relPath, depth + 1);
        }
      }
    };

    try {
      await walk(this.rootHandle, '', 0);
      const storageReport = analyzeStorage(entries);
      this.commit({
        files: entries,
        storageReport,
        isBusy: false,
        busyLabel: null,
      });
      return entries;
    } catch (err) {
      this.commit({
        isBusy: false,
        busyLabel: null,
        workspaceNotice:
          err instanceof Error ? err.message : 'Unable to scan connected folder.',
      });
      return this.snapshot.files;
    }
  }

  /**
   * Tier 1: Builds a dry-run organization plan and queues it for explicit user approval.
   */
  proposeFolderOrganization(): { ok: boolean; summary: string; moveCount: number } {
    if (this.snapshot.accessMode === 'disconnected') {
      return {
        ok: false,
        summary: 'No MacBook folder is connected yet. Open Workspace to select a folder first.',
        moveCount: 0,
      };
    }

    const plan = buildOrganizationPlan(this.snapshot.files);
    if (plan.moves.length === 0) {
      this.commit({
        workspaceNotice: 'This folder is already neatly organized—no loose top-level files to sort.',
      });
      return {
        ok: true,
        summary: 'No loose top-level files need organizing right now.',
        moveCount: 0,
      };
    }

    const folderCount = Object.keys(plan.categoryCounts).length;
    const description = `Sort ${plan.moves.length} loose ${plan.moves.length === 1 ? 'file' : 'files'} into ${folderCount} ${folderCount === 1 ? 'subfolder' : 'subfolders'} inside ${this.snapshot.folderName}.`;

    this.commit({
      pendingApproval: {
        id: plan.id,
        tier: 1,
        kind: 'organize',
        title: 'Approve Folder Organization',
        description,
        plan,
      },
      workspaceNotice: null,
    });

    return {
      ok: true,
      summary: `${description} Waiting for your approval on screen before moving anything.`,
      moveCount: plan.moves.length,
    };
  }

  /**
   * Tier 0 + Tier 2: Computes SHA-256 hashes on same-size files, analyzes storage,
   * and opens a safe _Myraa_Trash_Review cleanup approval gate if reclaimable items exist.
   */
  async scanStorageAndProposeCleanup(): Promise<{
    ok: boolean;
    summary: string;
    report: StorageReport | null;
  }> {
    if (this.snapshot.accessMode === 'disconnected') {
      return {
        ok: false,
        summary: 'No MacBook folder is connected yet. Open Workspace to select a folder first.',
        report: null,
      };
    }

    this.commit({ isBusy: true, busyLabel: 'Checking duplicates & storage…' });

    // Compute exact SHA-256 hashes for any files sharing the same non-zero byte size
    const sizeBuckets = new Map<number, WorkspaceFileEntry[]>();
    for (const file of this.snapshot.files) {
      if (file.sizeBytes === 0) continue;
      const list = sizeBuckets.get(file.sizeBytes) ?? [];
      list.push(file);
      sizeBuckets.set(file.sizeBytes, list);
    }

    const enriched: WorkspaceFileEntry[] = [...this.snapshot.files];
    for (const bucket of sizeBuckets.values()) {
      if (bucket.length < 2) continue;
      for (const candidate of bucket) {
        if (candidate.sha256 || candidate.sizeBytes > 25 * 1024 * 1024) continue;
        const fileObj = await this.getFileObject(candidate.id);
        if (!fileObj) continue;
        const hash = await sha256Hex(fileObj);
        if (hash) {
          const idx = enriched.findIndex((f) => f.id === candidate.id);
          if (idx !== -1) {
            enriched[idx] = { ...enriched[idx], sha256: hash };
          }
        }
      }
    }

    const report = analyzeStorage(enriched);
    const cleanupPlan = buildCleanupPlan(report);

    if (cleanupPlan.items.length > 0) {
      const desc = `Move ${cleanupPlan.items.length} flagged ${cleanupPlan.items.length === 1 ? 'item' : 'items'} (${formatBytes(cleanupPlan.totalReclaimableBytes)}) into ${STAGING_TRASH_FOLDER} for safe review.`;
      this.commit({
        files: enriched,
        storageReport: report,
        isBusy: false,
        busyLabel: null,
        pendingApproval: {
          id: cleanupPlan.id,
          tier: 2,
          kind: 'cleanup',
          title: 'Approve Safe Storage Cleanup',
          description: desc,
          plan: cleanupPlan,
          report,
        },
      });
      return {
        ok: true,
        summary: `Scanned ${report.totalFiles} files totaling ${formatBytes(report.totalBytes)}. Found ${report.duplicateGroups.length} duplicate groups and ${report.staleFiles.length} unused large files (${formatBytes(cleanupPlan.totalReclaimableBytes)} reclaimable). Waiting for your approval to move them to ${STAGING_TRASH_FOLDER}.`,
        report,
      };
    }

    this.commit({
      files: enriched,
      storageReport: report,
      isBusy: false,
      busyLabel: null,
      workspaceNotice: `Scanned ${report.totalFiles} files (${formatBytes(report.totalBytes)}). No duplicates or stale large files found.`,
    });

    return {
      ok: true,
      summary: `Scanned ${report.totalFiles} files totaling ${formatBytes(report.totalBytes)}. Everything looks clean with zero duplicates or stale large files.`,
      report,
    };
  }

  /**
   * Opens a PDF from the connected workspace (or a direct File object) and summarizes it via Gemini server route.
   */
  async summarizePdf(queryOrFile?: string | File): Promise<{
    ok: boolean;
    result?: PdfSummaryResult;
    error?: string;
  }> {
    let targetFile: File | null = null;
    let displayName = '';

    if (queryOrFile instanceof File) {
      targetFile = queryOrFile;
      displayName = queryOrFile.name;
    } else {
      const match = findMatchingPdf(this.snapshot.files, queryOrFile);
      if (!match) {
        return {
          ok: false,
          error:
            this.snapshot.accessMode === 'disconnected'
              ? 'No folder is connected yet. Connect a folder or choose a PDF in Workspace.'
              : 'No PDF files were found in the connected folder.',
        };
      }
      displayName = match.name;
      targetFile = await this.getFileObject(match.id);
    }

    if (!targetFile) {
      return { ok: false, error: `Could not read ${displayName}.` };
    }
    if (targetFile.size > MAX_PDF_BYTES) {
      return {
        ok: false,
        error: `${displayName} is ${formatBytes(targetFile.size)}, which exceeds the 12 MB live summary limit.`,
      };
    }

    this.commit({ isBusy: true, busyLabel: `Reading ${displayName}…` });

    try {
      const pdfBase64 = await fileToBase64(targetFile);
      const response = await fetch('/api/workspace/summarize-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: displayName, pdfBase64 }),
      });

      const payload = (await response.json()) as {
        error?: string;
        headline?: string;
        summary?: string;
        keyPoints?: string[];
        actionItems?: string[];
      };

      if (!response.ok || payload.error) {
        throw new Error(payload.error || 'Failed to summarize PDF.');
      }

      if (this.snapshot.activePdfSummary?.previewUrl) {
        URL.revokeObjectURL(this.snapshot.activePdfSummary.previewUrl);
      }

      const previewUrl = URL.createObjectURL(targetFile);
      const result: PdfSummaryResult = {
        fileName: displayName,
        sizeBytes: targetFile.size,
        headline: payload.headline || displayName,
        summary: payload.summary || 'Summary generated.',
        keyPoints: Array.isArray(payload.keyPoints) ? payload.keyPoints : [],
        actionItems: Array.isArray(payload.actionItems) ? payload.actionItems : [],
        previewUrl,
      };

      this.commit({
        activePdfSummary: result,
        isBusy: false,
        busyLabel: null,
      });

      return { ok: true, result };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Unable to summarize this PDF.';
      this.commit({
        isBusy: false,
        busyLabel: null,
        workspaceNotice: errorMsg,
      });
      return { ok: false, error: errorMsg };
    }
  }

  closePdfSummary() {
    if (this.snapshot.activePdfSummary?.previewUrl) {
      URL.revokeObjectURL(this.snapshot.activePdfSummary.previewUrl);
    }
    this.commit({ activePdfSummary: null });
  }

  setExternalPdfSummary(summary: PdfSummaryResult) {
    if (this.snapshot.activePdfSummary?.previewUrl) {
      URL.revokeObjectURL(this.snapshot.activePdfSummary.previewUrl);
    }
    this.commit({ activePdfSummary: summary });
  }

  setNotice(notice: string | null) {
    this.commit({ workspaceNotice: notice });
  }

  queueAgentActionConfirmation(record: AgentConfirmRecord) {
    const label = record.category
      ? record.category.replace('_', ' / ').toUpperCase()
      : 'CONFIRM ACTION';
    this.commit({
      pendingApproval: {
        id: `agent_cfm_${Date.now()}`,
        tier: 2,
        kind: 'agent-confirm',
        title: `Confirm ${label}: ${record.tool}`,
        description: record.reason,
        action: record,
      },
    });
  }

  queueMacOrganizeApproval(params: {
    rootDir: string;
    rules: string | Record<string, unknown>;
    moves: MacPlannedMove[];
    categoryCounts: Record<string, number>;
  }) {
    const folderLabel = params.rootDir.split('/').filter(Boolean).pop() || params.rootDir;
    const ruleSummary =
      typeof params.rules === 'string' ? params.rules : 'custom mapping';
    this.commit({
      pendingApproval: {
        id: `mac_org_${Date.now()}`,
        tier: 1,
        kind: 'macos-organize',
        title: `Organize ${folderLabel} (${params.moves.length} files)`,
        description: `Dry-run preview (${ruleSummary}) inside ${params.rootDir}. Collision-safe (_1, _2) with undo saved to ~/.mayra/move_logs.`,
        rootDir: params.rootDir,
        rules: params.rules,
        moves: params.moves,
        categoryCounts: params.categoryCounts,
      },
    });
  }

  recordMacOrganizeExecution(record: MacOrganizeUndoRecord | null) {
    const pending = this.snapshot.pendingApproval;
    const shouldClearModal =
      pending?.kind === 'macos-organize' &&
      record &&
      pending.rootDir === record.rootDir;
    this.commit({
      lastMacOrganizeUndo: record,
      ...(shouldClearModal ? { pendingApproval: null } : {}),
    });
  }

  async undoMacOrganize(logId?: string): Promise<{
    ok: boolean;
    logId?: string;
    restoredCount?: number;
    message: string;
  }> {
    const targetId = logId || this.snapshot.lastMacOrganizeUndo?.logId || 'latest';
    this.commit({ isBusy: true, busyLabel: 'Reverting macOS folder moves…' });
    try {
      const res = await fetch('/api/macos/files/undo-organize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ log_id: targetId }),
      });
      const payload = (await res.json()) as {
        ok?: boolean;
        logId?: string;
        restoredCount?: number;
        error?: string;
      };
      if (!payload.ok) {
        const errMsg = payload.error || 'Could not undo folder organization.';
        this.commit({ isBusy: false, busyLabel: null, workspaceNotice: errMsg });
        return { ok: false, message: errMsg };
      }

      const clearedUndo =
        this.snapshot.lastMacOrganizeUndo?.logId === payload.logId
          ? null
          : this.snapshot.lastMacOrganizeUndo;
      const msg = `Restored ${payload.restoredCount ?? 0} files (log ${payload.logId}).`;
      this.commit({
        isBusy: false,
        busyLabel: null,
        lastMacOrganizeUndo: clearedUndo,
        workspaceNotice: msg,
      });
      return {
        ok: true,
        logId: payload.logId,
        restoredCount: payload.restoredCount ?? 0,
        message: msg,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reach macOS undo endpoint.';
      this.commit({ isBusy: false, busyLabel: null, workspaceNotice: msg });
      return { ok: false, message: msg };
    }
  }

  /**
   * Opens a matching file directly from the currently connected Workspace folder.
   */
  async openConnectedFile(query: string): Promise<{
    ok: boolean;
    fileName?: string;
    previewUrl?: string;
    error?: string;
  }> {
    if (this.snapshot.accessMode === 'disconnected' || this.snapshot.files.length === 0) {
      return { ok: false, error: 'No workspace folder is connected.' };
    }

    const q = query.trim().toLowerCase().replace(/^~\/(downloads|desktop|documents)\//i, '');
    const baseName = q.split('/').pop() || q;
    const match =
      this.snapshot.files.find(
        (f) => f.relativePath.toLowerCase() === q || f.name.toLowerCase() === baseName
      ) ??
      this.snapshot.files.find(
        (f) => f.name.toLowerCase().includes(baseName) || f.relativePath.toLowerCase().includes(q)
      );

    if (!match) {
      return { ok: false, error: `File "${query}" was not found in ${this.snapshot.folderName}.` };
    }

    const fileObj = await this.getFileObject(match.id);
    if (!fileObj) {
      return { ok: false, error: `Could not read ${match.name}.` };
    }

    const previewUrl = URL.createObjectURL(fileObj);
    if (typeof document !== 'undefined') {
      const anchor = document.createElement('a');
      anchor.href = previewUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(previewUrl), 60_000);
    }

    return { ok: true, fileName: match.name, previewUrl };
  }

  /**
   * Tier 2: Queues a cross-app desktop handoff (Apple Mail draft, Apple Shortcuts, or Calendar .ics)
   * behind an explicit visual approval gate.
   */
  proposeCrossAppAction(params: {
    app: CrossAppTarget;
    title: string;
    recipient?: string;
    subject?: string;
    body?: string;
    shortcutName?: string;
  }): CrossAppProposal {
    const id = `xapp_${Date.now()}`;
    let appLabel = 'Desktop App';
    let detail = params.title;
    let launchUrl: string | undefined;
    let icsContent: string | undefined;
    let icsFileName: string | undefined;

    if (params.app === 'mail') {
      appLabel = 'Apple Mail Draft';
      const to = encodeURIComponent(params.recipient ?? '');
      const subject = encodeURIComponent(params.subject || params.title);
      const body = encodeURIComponent(params.body || '');
      launchUrl = `mailto:${to}?subject=${subject}&body=${body}`;
      detail = params.recipient
        ? `Draft email to ${params.recipient}: "${params.subject || params.title}"`
        : `Open Mail draft: "${params.subject || params.title}"`;
    } else if (params.app === 'shortcuts') {
      appLabel = 'Apple Shortcuts';
      const shortcut = params.shortcutName || params.title;
      const inputText = params.body ? `&input=text&text=${encodeURIComponent(params.body)}` : '';
      launchUrl = `shortcuts://run-shortcut?name=${encodeURIComponent(shortcut)}${inputText}`;
      detail = `Trigger macOS Shortcut "${shortcut}"`;
    } else if (params.app === 'calendar') {
      appLabel = 'Apple Calendar (.ics)';
      const now = new Date();
      const start = new Date(now.getTime() + 30 * 60 * 1000);
      const end = new Date(start.getTime() + 30 * 60 * 1000);
      const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
      icsFileName = `${params.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'myraa-event'}.ics`;
      icsContent = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Myraa//Voice Companion//EN',
        'BEGIN:VEVENT',
        `UID:${id}@myraa.local`,
        `DTSTAMP:${fmt(now)}`,
        `DTSTART:${fmt(start)}`,
        `DTEND:${fmt(end)}`,
        `SUMMARY:${params.title.replace(/\r?\n/g, ' ')}`,
        `DESCRIPTION:${(params.body || 'Created with Myraa').replace(/\r?\n/g, '\\n')}`,
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
      detail = `Export "${params.title}" calendar invite to open in Apple Calendar`;
    } else {
      appLabel = 'Apple Notes (Quick Export)';
      icsFileName = `${params.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'myraa-note'}.md`;
      icsContent = `# ${params.title}\n\n${params.body || ''}\n`;
      detail = `Save "${params.title}" Markdown note for Apple Notes / Bear / Obsidian`;
    }

    const proposal: CrossAppProposal = {
      id,
      app: params.app,
      appLabel,
      title: params.title,
      detail,
      recipient: params.recipient,
      subject: params.subject,
      body: params.body,
      shortcutName: params.shortcutName,
      launchUrl,
      icsContent,
      icsFileName,
    };

    this.commit({
      pendingApproval: {
        id,
        tier: 2,
        kind: 'cross-app',
        title: `Approve ${appLabel}`,
        description: detail,
        proposal,
      },
    });

    return proposal;
  }

  rejectPendingApproval() {
    this.commit({ pendingApproval: null });
  }

  /**
   * Executes the currently approved Tier 1 or Tier 2 plan.
   */
  async approvePendingAction(): Promise<{ ok: boolean; message: string }> {
    const pending = this.snapshot.pendingApproval;
    if (!pending) return { ok: false, message: 'No pending approval to execute.' };

    if (pending.kind === 'agent-confirm') {
      this.commit({ isBusy: true, busyLabel: `Running confirmed action ${pending.action.tool}…` });
      try {
        const endpoint =
          pending.action.endpoint ||
          (pending.action.resumeState ? '/api/macos/agent/run' : '/api/macos/agent/action');
        const body = pending.action.resumeState
          ? {
              goal: pending.action.goal,
              name: pending.action.goal.replace(/^Workflow:\s*/i, ''),
              resume_state: pending.action.resumeState,
              confirmed: true,
            }
          : {
              action: pending.action.tool,
              params: pending.action.params,
              confirmed: true,
            };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const payload = (await res.json()) as {
          ok?: boolean;
          status?: string;
          summary?: string;
          reason?: string;
          pendingAction?: {
            tool: string;
            params: Record<string, unknown>;
            category: string | null;
            reason: string;
          };
          resumeState?: Record<string, unknown>;
        };
        if (payload.status === 'awaiting_confirmation' && payload.pendingAction) {
          this.commit({ isBusy: false, busyLabel: null });
          this.queueAgentActionConfirmation({
            goal: pending.action.goal,
            tool: payload.pendingAction.tool,
            params: payload.pendingAction.params,
            category: payload.pendingAction.category,
            reason: payload.pendingAction.reason,
            resumeState: payload.resumeState,
          });
          return { ok: true, message: 'Additional confirmation required.' };
        }
        const notice = payload.summary || payload.reason || (payload.ok ? 'Action completed.' : 'Action failed.');
        this.commit({
          pendingApproval: null,
          isBusy: false,
          busyLabel: null,
          workspaceNotice: notice,
        });
        return { ok: Boolean(payload.ok), message: notice };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to execute confirmed agent step.';
        this.commit({
          pendingApproval: null,
          isBusy: false,
          busyLabel: null,
          workspaceNotice: msg,
        });
        return { ok: false, message: msg };
      }
    }

    if (pending.kind === 'macos-organize') {
      this.commit({ isBusy: true, busyLabel: `Organizing ${pending.rootDir}…` });
      try {
        const res = await fetch('/api/macos/files/organize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            root_dir: pending.rootDir,
            rules: pending.rules,
            dry_run: false,
          }),
        });
        const payload = (await res.json()) as {
          ok?: boolean;
          logId?: string;
          logPath?: string;
          rootDir?: string;
          moveCount?: number;
          error?: string;
        };
        if (!payload.ok) {
          const errMsg = payload.error || 'Could not execute folder organization.';
          this.commit({
            pendingApproval: null,
            isBusy: false,
            busyLabel: null,
            workspaceNotice: errMsg,
          });
          return { ok: false, message: errMsg };
        }

        const count = payload.moveCount ?? 0;
        const undoRec: MacOrganizeUndoRecord | null = payload.logId
          ? {
              logId: payload.logId,
              rootDir: payload.rootDir || pending.rootDir,
              moveCount: count,
              logPath: payload.logPath,
            }
          : null;
        const msg = `Organized ${count} ${count === 1 ? 'file' : 'files'} safely. Undo saved (${payload.logId || 'ready'}).`;
        this.commit({
          pendingApproval: null,
          isBusy: false,
          busyLabel: null,
          lastMacOrganizeUndo: undoRec,
          workspaceNotice: msg,
        });
        return { ok: true, message: msg };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to execute macOS folder sort.';
        this.commit({
          pendingApproval: null,
          isBusy: false,
          busyLabel: null,
          workspaceNotice: msg,
        });
        return { ok: false, message: msg };
      }
    }

    if (pending.kind === 'cross-app') {
      const { proposal } = pending;
      if (proposal.launchUrl) {
        triggerSafeSchemeLaunch(proposal.launchUrl);
      } else if (proposal.icsContent && proposal.icsFileName) {
        const mime = proposal.app === 'calendar' ? 'text/calendar;charset=utf-8' : 'text/markdown;charset=utf-8';
        triggerSafeDownload(proposal.icsContent, proposal.icsFileName, mime);
      }
      this.commit({
        pendingApproval: null,
        workspaceNotice: `Dispatched to ${proposal.appLabel}.`,
      });
      return { ok: true, message: `Dispatched to ${proposal.appLabel}.` };
    }

    if (this.snapshot.accessMode !== 'readwrite' || !this.rootHandle) {
      this.commit({
        pendingApproval: null,
        workspaceNotice:
          'Direct file moves require a read/write folder connection in a top-level Chrome, Arc, or Edge tab.',
      });
      return {
        ok: false,
        message: 'Read-only preview mode cannot modify files on disk.',
      };
    }

    this.commit({ isBusy: true, busyLabel: 'Applying approved file changes…' });

    const undoRecords: UndoMoveRecord[] = [];
    let movedCount = 0;

    try {
      if (pending.kind === 'organize') {
        for (const move of pending.plan.moves) {
          const moved = await this.moveFileBetweenFolders(
            move.fileName,
            '',
            move.targetFolder
          );
          if (moved) {
            movedCount += 1;
            undoRecords.push({
              fileName: move.fileName,
              originalParentPath: '',
              currentFolder: move.targetFolder,
            });
          }
        }
      } else if (pending.kind === 'cleanup') {
        for (const item of pending.plan.items) {
          const parts = item.sourcePath.split('/');
          const parentPath = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
          const moved = await this.moveFileBetweenFolders(
            item.fileName,
            parentPath,
            pending.plan.stagingFolder
          );
          if (moved) {
            movedCount += 1;
            undoRecords.push({
              fileName: item.fileName,
              originalParentPath: parentPath,
              currentFolder: pending.plan.stagingFolder,
            });
          }
        }
      }

      const undoBatch: UndoBatch | null =
        undoRecords.length > 0
          ? {
              id: `undo_${Date.now()}`,
              label:
                pending.kind === 'organize'
                  ? `Organized ${movedCount} files`
                  : `Moved ${movedCount} items to ${STAGING_TRASH_FOLDER}`,
              createdAt: Date.now(),
              records: undoRecords,
            }
          : this.snapshot.lastUndoBatch;

      this.commit({
        pendingApproval: null,
        lastUndoBatch: undoBatch,
        workspaceNotice:
          pending.kind === 'organize'
            ? `Organized ${movedCount} ${movedCount === 1 ? 'file' : 'files'}. You can undo anytime.`
            : `Moved ${movedCount} ${movedCount === 1 ? 'item' : 'items'} to ${STAGING_TRASH_FOLDER} for safe review.`,
      });

      await this.refreshNativeFolder();
      return {
        ok: true,
        message: `Completed ${movedCount} file moves safely.`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed while moving files.';
      this.commit({
        pendingApproval: null,
        isBusy: false,
        busyLabel: null,
        workspaceNotice: msg,
      });
      return { ok: false, message: msg };
    }
  }

  /**
   * Reverts the last approved folder sort or staging cleanup batch.
   */
  async undoLastBatch(): Promise<{ ok: boolean; message: string }> {
    const batch = this.snapshot.lastUndoBatch;
    if (!batch || !this.rootHandle || this.snapshot.accessMode !== 'readwrite') {
      return { ok: false, message: 'Nothing to undo right now.' };
    }

    this.commit({ isBusy: true, busyLabel: 'Restoring original file locations…' });
    let restored = 0;

    try {
      for (const rec of batch.records) {
        const ok = await this.moveFileBetweenFolders(
          rec.fileName,
          rec.currentFolder,
          rec.originalParentPath
        );
        if (ok) restored += 1;
      }

      this.commit({
        lastUndoBatch: null,
        workspaceNotice: `Restored ${restored} ${restored === 1 ? 'file' : 'files'} to their original locations.`,
      });
      await this.refreshNativeFolder();
      return { ok: true, message: `Restored ${restored} files.` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not complete undo.';
      this.commit({ isBusy: false, busyLabel: null, workspaceNotice: msg });
      return { ok: false, message: msg };
    }
  }

  clearNotice() {
    this.commit({ workspaceNotice: null });
  }

  private async getFileObject(fileId: string): Promise<File | null> {
    const raw = this.rawFileMap.get(fileId);
    if (raw) return raw;
    const handle = this.fileHandleMap.get(fileId);
    if (handle) {
      try {
        return await handle.getFile();
      } catch {
        return null;
      }
    }
    return null;
  }

  private async resolveDir(relativeFolder: string, create: boolean): Promise<DirectoryHandleLike | null> {
    if (!this.rootHandle) return null;
    if (!relativeFolder) return this.rootHandle;
    let current = this.rootHandle;
    for (const part of relativeFolder.split('/').filter(Boolean)) {
      current = await current.getDirectoryHandle(part, { create });
    }
    return current;
  }

  private async moveFileBetweenFolders(
    fileName: string,
    sourceFolder: string,
    targetFolder: string
  ): Promise<boolean> {
    if (sourceFolder === targetFolder) return false;
    const srcDir = await this.resolveDir(sourceFolder, false);
    const dstDir = await this.resolveDir(targetFolder, true);
    if (!srcDir || !dstDir) return false;

    const srcFileHandle = await srcDir.getFileHandle(fileName);
    if (typeof srcFileHandle.move === 'function') {
      await srcFileHandle.move(dstDir, fileName);
      return true;
    }

    // Portable fallback: copy -> verify write -> remove source
    const fileData = await srcFileHandle.getFile();
    const dstFileHandle = await dstDir.getFileHandle(fileName, { create: true });
    const writable = await dstFileHandle.createWritable();
    await writable.write(fileData);
    await writable.close();
    await srcDir.removeEntry(fileName);
    return true;
  }
}
