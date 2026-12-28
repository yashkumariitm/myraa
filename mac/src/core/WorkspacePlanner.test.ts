import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeStorage,
  buildCleanupPlan,
  buildOrganizationPlan,
  categorizeFileName,
  findMatchingPdf,
  formatBytes,
  isSensitiveOrBlockedName,
  normalizeDuplicateBaseName,
  STAGING_TRASH_FOLDER,
  type WorkspaceFileEntry,
} from './WorkspacePlanner';

function makeEntry(overrides: Partial<WorkspaceFileEntry> & { name: string }): WorkspaceFileEntry {
  const rel = overrides.relativePath ?? overrides.name;
  const parent = overrides.parentFolder ?? (rel.includes('/') ? rel.split('/').slice(0, -1).join('/') : '');
  return {
    id: overrides.id ?? `f:${rel}`,
    name: overrides.name,
    relativePath: rel,
    parentFolder: parent,
    sizeBytes: overrides.sizeBytes ?? 1024,
    lastModified: overrides.lastModified ?? 1_700_000_000_000,
    extension: overrides.extension ?? (overrides.name.split('.').pop()?.toLowerCase() || ''),
    category: overrides.category ?? categorizeFileName(overrides.name),
    sha256: overrides.sha256,
  };
}

test('isSensitiveOrBlockedName blocks dotfiles, keys, credentials, and staging folder', () => {
  assert.equal(isSensitiveOrBlockedName('.env'), true);
  assert.equal(isSensitiveOrBlockedName('.env.local'), true);
  assert.equal(isSensitiveOrBlockedName('.ssh'), true);
  assert.equal(isSensitiveOrBlockedName('.DS_Store'), true);
  assert.equal(isSensitiveOrBlockedName('id_rsa'), true);
  assert.equal(isSensitiveOrBlockedName('server.pem'), true);
  assert.equal(isSensitiveOrBlockedName(STAGING_TRASH_FOLDER), true);

  assert.equal(isSensitiveOrBlockedName('Q4_Report.pdf'), false);
  assert.equal(isSensitiveOrBlockedName('vacation_photo.heic'), false);
});

test('buildOrganizationPlan sorts only loose root files and skips subfolders and sensitive files', () => {
  const files: WorkspaceFileEntry[] = [
    makeEntry({ name: 'Invoice.pdf', sizeBytes: 240_000 }),
    makeEntry({ name: 'Screenshot.png', sizeBytes: 1_200_000 }),
    makeEntry({ name: 'archive.zip', sizeBytes: 5_000_000 }),
    makeEntry({ name: '.env', sizeBytes: 120 }),
    makeEntry({ name: 'already-sorted.pdf', relativePath: 'Documents/already-sorted.pdf' }),
  ];

  const plan = buildOrganizationPlan(files, 1_750_000_000_000);
  assert.equal(plan.moves.length, 3);
  assert.equal(plan.skippedCount, 2);
  assert.deepEqual(plan.categoryCounts, {
    Documents: 1,
    Images: 1,
    Archives: 1,
  });
  assert.equal(plan.moves[0].targetPath, 'Documents/Invoice.pdf');
});

test('analyzeStorage and buildCleanupPlan detect exact hash duplicates and stale large files safely', () => {
  const now = 1_760_000_000_000;
  const oldTimestamp = now - 120 * 24 * 60 * 60 * 1000; // 120 days old

  const files: WorkspaceFileEntry[] = [
    makeEntry({
      name: 'deck.pdf',
      sizeBytes: 2_000_000,
      lastModified: now - 2_000_000,
      sha256: 'abc123',
    }),
    makeEntry({
      name: 'deck (1).pdf',
      sizeBytes: 2_000_000,
      lastModified: now - 1_000_000,
      sha256: 'abc123',
    }),
    makeEntry({
      name: 'old_installer.dmg',
      sizeBytes: 85_000_000,
      lastModified: oldTimestamp,
    }),
    makeEntry({
      name: 'tiny_old_note.txt',
      sizeBytes: 400,
      lastModified: oldTimestamp,
    }),
  ];

  const report = analyzeStorage(files, now);
  assert.equal(report.totalFiles, 4);
  assert.equal(report.duplicateGroups.length, 1);
  assert.equal(report.duplicateGroups[0].keep.name, 'deck.pdf');
  assert.equal(report.duplicateGroups[0].redundant[0].name, 'deck (1).pdf');
  assert.equal(report.staleFiles.length, 1);
  assert.equal(report.staleFiles[0].name, 'old_installer.dmg');

  const cleanup = buildCleanupPlan(report, now);
  assert.equal(cleanup.stagingFolder, STAGING_TRASH_FOLDER);
  assert.equal(cleanup.items.length, 2);
  assert.equal(cleanup.totalReclaimableBytes, 87_000_000);
});

test('findMatchingPdf matches fuzzy queries and normalizes duplicate names cleanly', () => {
  assert.equal(normalizeDuplicateBaseName('Budget (2).pdf'), 'budget.pdf');
  assert.equal(normalizeDuplicateBaseName('Budget copy.pdf'), 'budget.pdf');
  assert.equal(formatBytes(1_536 * 1024), '1.5 MB');

  const files: WorkspaceFileEntry[] = [
    makeEntry({ name: 'Q4_Client_Invoice.pdf', lastModified: 100 }),
    makeEntry({ name: 'Lease_Agreement_2026.pdf', lastModified: 200 }),
  ];

  assert.equal(findMatchingPdf(files, 'invoice')?.name, 'Q4_Client_Invoice.pdf');
  assert.equal(findMatchingPdf(files)?.name, 'Lease_Agreement_2026.pdf');
});
