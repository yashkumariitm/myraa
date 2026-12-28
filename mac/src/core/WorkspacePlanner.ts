export type FileCategory =
  | 'Documents'
  | 'Spreadsheets & Decks'
  | 'Images'
  | 'Videos'
  | 'Audio'
  | 'Archives'
  | 'Code'
  | 'Other';

export interface WorkspaceFileEntry {
  id: string;
  name: string;
  relativePath: string;
  parentFolder: string;
  sizeBytes: number;
  lastModified: number;
  extension: string;
  category: FileCategory;
  sha256?: string;
}

export interface PlannedFileMove {
  fileId: string;
  fileName: string;
  sourcePath: string;
  targetFolder: string;
  targetPath: string;
  sizeBytes: number;
  category: FileCategory;
}

export interface OrganizationPlan {
  id: string;
  createdAt: number;
  moves: PlannedFileMove[];
  categoryCounts: Record<string, number>;
  skippedCount: number;
}

export interface DuplicateGroup {
  key: string;
  matchType: 'exact-hash' | 'size-and-name';
  sizeBytes: number;
  keep: WorkspaceFileEntry;
  redundant: WorkspaceFileEntry[];
  reclaimableBytes: number;
}

export interface StorageReport {
  totalFiles: number;
  totalBytes: number;
  byCategory: Array<{ category: FileCategory; count: number; bytes: number }>;
  largestFiles: WorkspaceFileEntry[];
  duplicateGroups: DuplicateGroup[];
  staleFiles: WorkspaceFileEntry[];
  reclaimableDuplicateBytes: number;
  reclaimableStaleBytes: number;
}

export interface CleanupPlanItem {
  fileId: string;
  fileName: string;
  sourcePath: string;
  sizeBytes: number;
  reason: 'duplicate' | 'stale-large';
  reasonLabel: string;
}

export interface CleanupPlan {
  id: string;
  createdAt: number;
  stagingFolder: string;
  items: CleanupPlanItem[];
  totalReclaimableBytes: number;
}

export const STAGING_TRASH_FOLDER = '_Myraa_Trash_Review';

const SENSITIVE_NAME_PATTERNS: RegExp[] = [
  /^\.env(\..+)?$/i,
  /^\.ssh$/i,
  /^\.git$/i,
  /^\.ds_store$/i,
  /^id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|kdbx|keychain-db)$/i,
  /^keychain/i,
  /^_myra_?a_trash_review$/i,
];

const EXTENSION_CATEGORY_MAP: Record<string, FileCategory> = {
  // Documents
  pdf: 'Documents',
  doc: 'Documents',
  docx: 'Documents',
  txt: 'Documents',
  md: 'Documents',
  rtf: 'Documents',
  pages: 'Documents',
  epub: 'Documents',
  // Spreadsheets & Decks
  csv: 'Spreadsheets & Decks',
  xls: 'Spreadsheets & Decks',
  xlsx: 'Spreadsheets & Decks',
  numbers: 'Spreadsheets & Decks',
  ppt: 'Spreadsheets & Decks',
  pptx: 'Spreadsheets & Decks',
  key: 'Spreadsheets & Decks',
  // Images
  png: 'Images',
  jpg: 'Images',
  jpeg: 'Images',
  webp: 'Images',
  heic: 'Images',
  gif: 'Images',
  svg: 'Images',
  avif: 'Images',
  tiff: 'Images',
  // Videos
  mp4: 'Videos',
  mov: 'Videos',
  mkv: 'Videos',
  webm: 'Videos',
  avi: 'Videos',
  m4v: 'Videos',
  // Audio
  mp3: 'Audio',
  wav: 'Audio',
  m4a: 'Audio',
  flac: 'Audio',
  aac: 'Audio',
  ogg: 'Audio',
  // Archives
  zip: 'Archives',
  tar: 'Archives',
  gz: 'Archives',
  tgz: 'Archives',
  rar: 'Archives',
  '7z': 'Archives',
  dmg: 'Archives',
  pkg: 'Archives',
  // Code
  ts: 'Code',
  tsx: 'Code',
  js: 'Code',
  jsx: 'Code',
  py: 'Code',
  swift: 'Code',
  go: 'Code',
  rs: 'Code',
  json: 'Code',
  yaml: 'Code',
  yml: 'Code',
  html: 'Code',
  css: 'Code',
  sh: 'Code',
  sql: 'Code',
};

export function isSensitiveOrBlockedName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (trimmed === STAGING_TRASH_FOLDER) return true;
  if (trimmed.startsWith('.') && trimmed !== '.txt') return true;
  return SENSITIVE_NAME_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function extractExtension(filename: string): string {
  const clean = filename.trim();
  const lastDot = clean.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === clean.length - 1) return '';
  return clean.slice(lastDot + 1).toLowerCase();
}

export function categorizeFileName(filename: string): FileCategory {
  const ext = extractExtension(filename);
  return EXTENSION_CATEGORY_MAP[ext] ?? 'Other';
}

export function formatBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Strips copy suffixes like " (1)", " copy", " copy 2" to spot likely duplicate names.
 */
export function normalizeDuplicateBaseName(filename: string): string {
  const ext = extractExtension(filename);
  const stem = ext ? filename.slice(0, -(ext.length + 1)) : filename;
  const cleanedStem = stem
    .toLowerCase()
    .replace(/\s*\(\d+\)\s*$/g, '')
    .replace(/\s+copy(\s+\d+)?\s*$/g, '')
    .trim();
  return ext ? `${cleanedStem}.${ext}` : cleanedStem;
}

/**
 * Builds a deterministic dry-run organization plan for loose root-level files.
 * Never touches hidden, sensitive, or already-organized subfolder files.
 */
export function buildOrganizationPlan(
  files: WorkspaceFileEntry[],
  nowMs: number = Date.now()
): OrganizationPlan {
  const moves: PlannedFileMove[] = [];
  const categoryCounts: Record<string, number> = {};
  let skippedCount = 0;

  for (const file of files) {
    if (isSensitiveOrBlockedName(file.name)) {
      skippedCount += 1;
      continue;
    }
    // Only organize loose files in the root of the connected folder
    if (file.parentFolder !== '') {
      skippedCount += 1;
      continue;
    }
    const targetFolder = file.category;
    const targetPath = `${targetFolder}/${file.name}`;
    moves.push({
      fileId: file.id,
      fileName: file.name,
      sourcePath: file.relativePath,
      targetFolder,
      targetPath,
      sizeBytes: file.sizeBytes,
      category: file.category,
    });
    categoryCounts[targetFolder] = (categoryCounts[targetFolder] ?? 0) + 1;
  }

  return {
    id: `org_${nowMs}`,
    createdAt: nowMs,
    moves,
    categoryCounts,
    skippedCount,
  };
}

/**
 * Analyzes disk usage, exact SHA-256 (or size+name) duplicates, and stale large files.
 */
export function analyzeStorage(
  files: WorkspaceFileEntry[],
  nowMs: number = Date.now(),
  staleDaysThreshold: number = 90,
  staleMinBytes: number = 512 * 1024
): StorageReport {
  const eligible = files.filter(
    (f) => !isSensitiveOrBlockedName(f.name) && !f.relativePath.startsWith(`${STAGING_TRASH_FOLDER}/`)
  );

  let totalBytes = 0;
  const catMap = new Map<FileCategory, { count: number; bytes: number }>();

  for (const file of eligible) {
    totalBytes += file.sizeBytes;
    const existing = catMap.get(file.category) ?? { count: 0, bytes: 0 };
    existing.count += 1;
    existing.bytes += file.sizeBytes;
    catMap.set(file.category, existing);
  }

  const byCategory = Array.from(catMap.entries())
    .map(([category, stats]) => ({ category, ...stats }))
    .sort((a, b) => b.bytes - a.bytes);

  const largestFiles = [...eligible]
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
    .slice(0, 6);

  // Duplicate detection: prefer exact SHA-256 hash when present, else exact byte size + normalized name
  const groupMap = new Map<string, { matchType: 'exact-hash' | 'size-and-name'; items: WorkspaceFileEntry[] }>();
  for (const file of eligible) {
    if (file.sizeBytes === 0) continue;
    const key = file.sha256
      ? `hash:${file.sha256}`
      : `sig:${file.sizeBytes}:${normalizeDuplicateBaseName(file.name)}`;
    const matchType: 'exact-hash' | 'size-and-name' = file.sha256 ? 'exact-hash' : 'size-and-name';
    const entry = groupMap.get(key) ?? { matchType, items: [] };
    entry.items.push(file);
    groupMap.set(key, entry);
  }

  const duplicateGroups: DuplicateGroup[] = [];
  const redundantIds = new Set<string>();
  let reclaimableDuplicateBytes = 0;

  for (const [key, group] of groupMap.entries()) {
    if (group.items.length < 2) continue;
    // Keep the cleanest/oldest canonical copy (shortest name, then oldest modified)
    const sorted = [...group.items].sort((a, b) => {
      if (a.name.length !== b.name.length) return a.name.length - b.name.length;
      return a.lastModified - b.lastModified;
    });
    const [keep, ...redundant] = sorted;
    const reclaimableBytes = redundant.reduce((sum, item) => sum + item.sizeBytes, 0);
    reclaimableDuplicateBytes += reclaimableBytes;
    for (const item of redundant) {
      redundantIds.add(item.id);
    }
    duplicateGroups.push({
      key,
      matchType: group.matchType,
      sizeBytes: keep.sizeBytes,
      keep,
      redundant,
      reclaimableBytes,
    });
  }

  duplicateGroups.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes);

  const staleCutoff = nowMs - staleDaysThreshold * 24 * 60 * 60 * 1000;
  const staleFiles = eligible
    .filter(
      (file) =>
        !redundantIds.has(file.id) &&
        file.sizeBytes >= staleMinBytes &&
        file.lastModified > 0 &&
        file.lastModified < staleCutoff
    )
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  const reclaimableStaleBytes = staleFiles.reduce((sum, item) => sum + item.sizeBytes, 0);

  return {
    totalFiles: eligible.length,
    totalBytes,
    byCategory,
    largestFiles,
    duplicateGroups,
    staleFiles,
    reclaimableDuplicateBytes,
    reclaimableStaleBytes,
  };
}

/**
 * Converts a StorageReport into a reversible Tier-2 cleanup plan targeting _Myraa_Trash_Review.
 */
export function buildCleanupPlan(
  report: StorageReport,
  nowMs: number = Date.now()
): CleanupPlan {
  const items: CleanupPlanItem[] = [];

  for (const group of report.duplicateGroups) {
    for (const dup of group.redundant) {
      items.push({
        fileId: dup.id,
        fileName: dup.name,
        sourcePath: dup.relativePath,
        sizeBytes: dup.sizeBytes,
        reason: 'duplicate',
        reasonLabel: `Duplicate of ${group.keep.name}`,
      });
    }
  }

  for (const stale of report.staleFiles) {
    const daysOld = Math.max(1, Math.floor((nowMs - stale.lastModified) / (24 * 60 * 60 * 1000)));
    items.push({
      fileId: stale.id,
      fileName: stale.name,
      sourcePath: stale.relativePath,
      sizeBytes: stale.sizeBytes,
      reason: 'stale-large',
      reasonLabel: `Unused for ${daysOld} days`,
    });
  }

  const totalReclaimableBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0);

  return {
    id: `cln_${nowMs}`,
    createdAt: nowMs,
    stagingFolder: STAGING_TRASH_FOLDER,
    items,
    totalReclaimableBytes,
  };
}

/**
 * Finds the best matching PDF file in the connected workspace by fuzzy query or filename.
 */
export function findMatchingPdf(
  files: WorkspaceFileEntry[],
  query?: string
): WorkspaceFileEntry | null {
  const pdfs = files.filter((f) => f.extension === 'pdf' && !isSensitiveOrBlockedName(f.name));
  if (pdfs.length === 0) return null;
  if (!query || !query.trim()) {
    // Most recently modified PDF
    return [...pdfs].sort((a, b) => b.lastModified - a.lastModified)[0];
  }

  const needle = query.trim().toLowerCase();
  const exact = pdfs.find(
    (p) => p.name.toLowerCase() === needle || p.relativePath.toLowerCase() === needle
  );
  if (exact) return exact;

  const tokens = needle.split(/[\s._-]+/).filter(Boolean);
  let best: WorkspaceFileEntry | null = null;
  let bestScore = 0;

  for (const pdf of pdfs) {
    const hay = pdf.relativePath.toLowerCase();
    let score = 0;
    if (hay.includes(needle)) score += 10;
    for (const token of tokens) {
      if (hay.includes(token)) score += 3;
    }
    if (score > bestScore) {
      bestScore = score;
      best = pdf;
    }
  }

  return bestScore > 0 ? best : pdfs[0];
}
