import test from 'node:test';
import assert from 'node:assert/strict';
import { AvatarNarrator } from './AvatarNarrator';
import { StateManager } from './StateManager';
import { normalizeSafeUrl, ToolManager } from './ToolManager';
import { WorkspaceManager } from './WorkspaceManager';

test('normalizeSafeUrl normalizes clean domains and rejects unsafe protocols', () => {
  const clean = normalizeSafeUrl('youtube.com');
  assert.equal(clean.ok, true);
  if (clean.ok) {
    assert.equal(clean.url, 'https://youtube.com/');
    assert.equal(clean.hostname, 'youtube.com');
  }

  const withPath = normalizeSafeUrl('https://www.wikipedia.org/wiki/Sound');
  assert.equal(withPath.ok, true);
  if (withPath.ok) {
    assert.equal(withPath.hostname, 'wikipedia.org');
  }

  assert.equal(normalizeSafeUrl('javascript:alert(1)').ok, false);
  assert.equal(normalizeSafeUrl('data:text/html,hi').ok, false);
  assert.equal(normalizeSafeUrl('').ok, false);
});

test('ToolManager executes openWebsite, openApp, and openFile with concise confirmations', async () => {
  const sm = new StateManager();
  const launchedCalls: Array<{ kind: string; target: string; title?: string }> = [];
  const tm = new ToolManager(sm, {
    launchTarget: async (kind, target, title) => {
      launchedCalls.push({ kind, target, title });
      if (kind === 'url') {
        return {
          ok: true,
          launched: true,
          kind: 'url',
          target: 'https://spotify.com/',
          displayName: title || 'spotify.com',
          confirmation: `Opening ${title || 'spotify.com'}`,
          launchedVia: 'macos_open',
        };
      }
      if (kind === 'app' && target.toLowerCase() === 'chrome') {
        return {
          ok: true,
          launched: true,
          kind: 'app',
          target: 'Google Chrome',
          displayName: 'Google Chrome',
          confirmation: 'Opening Google Chrome',
          launchedVia: 'macos_open',
        };
      }
      if (kind === 'file' && target.includes('report.pdf')) {
        return {
          ok: true,
          launched: true,
          kind: 'file',
          target: '/Users/me/Downloads/report.pdf',
          displayName: 'report.pdf',
          confirmation: 'Opened report.pdf',
          launchedVia: 'macos_open',
        };
      }
      return {
        ok: false,
        launched: false,
        kind,
        target,
        displayName: target,
        error: `${target} was not found.`,
      };
    },
  });

  const webRes = await tm.execute({
    id: 'call-1',
    name: 'openWebsite',
    args: { url: 'spotify.com', title: 'Spotify' },
  });
  assert.equal(webRes.response.status, 'opened');
  assert.equal(webRes.response.confirmation, 'Opening Spotify');
  assert.equal(sm.getSnapshot().activeToolAction?.title, 'Opening Spotify');
  assert.equal(sm.getSnapshot().activeToolAction?.url, undefined);

  const appRes = await tm.execute({
    id: 'call-app',
    name: 'openApp',
    args: { appName: 'chrome' },
  });
  assert.equal(appRes.response.status, 'opened');
  assert.equal(appRes.response.confirmation, 'Opening Google Chrome');
  assert.equal(sm.getSnapshot().activeToolAction?.title, 'Opening Google Chrome');

  const fileRes = await tm.execute({
    id: 'call-file',
    name: 'openFile',
    args: { path: '~/Downloads/report.pdf' },
  });
  assert.equal(fileRes.response.status, 'opened');
  assert.equal(fileRes.response.confirmation, 'Opened report.pdf');
  assert.equal(sm.getSnapshot().activeToolAction?.title, 'Opened report.pdf');

  const missingRes = await tm.execute({
    id: 'call-missing',
    name: 'openApp',
    args: { appName: 'FakeApp' },
  });
  assert.equal(missingRes.response.status, 'error');
  assert.equal(launchedCalls.length, 4);
});

test('ToolManager handles setAmbientMood, setTimer, getCurrentTime, and custom tool registration', async () => {
  const sm = new StateManager();
  const fixedDate = new Date('2026-12-20T15:30:00Z');
  const tm = new ToolManager(sm, {
    now: () => fixedDate,
    copyText: async () => true,
  });

  const moodRes = await tm.execute({
    id: 'call-2',
    name: 'setAmbientMood',
    args: { mood: 'celestial' },
  });
  assert.equal(moodRes.response.status, 'updated');
  assert.equal(sm.getSnapshot().ambientMood, 'celestial');

  const timerRes = await tm.execute({
    id: 'call-3',
    name: 'setTimer',
    args: { seconds: 90, label: 'Tea' },
  });
  assert.equal(timerRes.response.status, 'started');
  assert.equal(sm.getSnapshot().activeTimer?.label, 'Tea');
  assert.equal(sm.getSnapshot().activeTimer?.totalSeconds, 90);

  const timeRes = await tm.execute({
    id: 'call-4',
    name: 'getCurrentTime',
    args: { includeDate: true },
  });
  assert.equal(timeRes.response.status, 'ok');
  assert.equal(timeRes.response.iso, fixedDate.toISOString());

  // Extensibility check
  tm.registerTool('customPing', (args) => ({ pong: args.value ?? true }));
  const customRes = await tm.execute({
    id: 'call-5',
    name: 'customPing',
    args: { value: 'hello' },
  });
  assert.deepEqual(customRes.response, { pong: 'hello' });

  // Unknown tool check
  const unknownRes = await tm.execute({ id: 'call-6', name: 'nonExistent', args: {} });
  assert.equal(unknownRes.response.status, 'error');
});

test('ToolManager executes stayQuiet to hold natural silence and notify listeners', async () => {
  const sm = new StateManager();
  const fixedDate = new Date('2026-12-20T18:00:00Z');
  let capturedQuietSeconds = 0;

  const tm = new ToolManager(sm, {
    now: () => fixedDate,
    onStayQuiet: (seconds) => {
      capturedQuietSeconds = seconds;
    },
  });

  const res = await tm.execute({
    id: 'call-quiet',
    name: 'stayQuiet',
    args: { seconds: 45, reason: 'Giving you space' },
  });

  assert.equal(res.response.status, 'staying_quiet');
  assert.equal(res.response.seconds, 45);
  assert.equal(capturedQuietSeconds, 45);
  assert.equal(sm.getSnapshot().quietReason, 'Giving you space');
  assert.equal(sm.getSnapshot().quietUntil, fixedDate.getTime() + 45_000);
});

test('ToolManager executes list_or_search_files, read_pdf_text, summarize_and_narrate, speak_with_avatar, and stop_narration', async () => {
  const sm = new StateManager();
  const wm = new WorkspaceManager();
  let spokenChunks: string[] = [];

  const narrator = new AvatarNarrator({
    fetchTtsChunk: async () => ({
      ok: true,
      mimeType: 'audio/wav',
      audioBase64: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=',
    }),
    notifyServerStop: async () => {},
    playChunkAudio: async (_b64, _mime, chunkText) => {
      spokenChunks.push(chunkText);
    },
  });

  const tm = new ToolManager(sm, {
    workspaceManager: wm,
    avatarNarrator: narrator,
    isFullDiskAccessApproved: () => true,
    macBackend: {
      searchFiles: async (params) => {
        if (params.root_dir === '~/Protected') {
          return {
            ok: false,
            errorCode: 'PERMISSION_DENIED',
            error: 'Permission denied while accessing "~/Protected".',
            instructions: 'Enable Full Disk Access in System Settings.',
          };
        }
        return {
          ok: true,
          rootDir: '/Users/me',
          totalMatches: 2,
          files: [
            { name: 'invoice.pdf', path: '/Users/me/Downloads/invoice.pdf', extension: 'pdf', sizeBytes: 4096 },
            { name: 'notes.md', path: '/Users/me/Documents/notes.md', extension: 'md', sizeBytes: 512 },
          ],
        };
      },
      readPdfText: async (params) => ({
        ok: true,
        fileName: 'scanned.pdf',
        filePath: params.file_path,
        totalPages: 3,
        pagesRead: 3,
        truncated: false,
        extractor: 'pdfplumber',
        isScanned: true,
        ocrFallbackRecommended: true,
        note: 'Scanned or image-only PDF detected.',
        text: '',
      }),
      summarizeAndNarrate: async (params) => ({
        ok: true,
        mode: params.mode,
        narrationId: 'nar_test_1',
        fileName: 'invoice.pdf',
        filePath: '/Users/me/Downloads/invoice.pdf',
        sizeBytes: 8192,
        totalPages: 2,
        pagesRead: 2,
        headline: 'Q4 Invoice Overview',
        summary: 'इस इनवॉइस में चौथी तिमाही का कुल बिल और भुगतान विवरण दिया गया है।',
        keyPoints: ['कुल राशि ₹45,000', 'भुगतान तिथि 31 दिसंबर'],
        actionItems: ['अकाउंट्स टीम को भेजें'],
        chunks: [
          'इस इनवॉइस में चौथी तिमाही का कुल बिल और भुगतान विवरण दिया गया है। कुल राशि पैंतालीस हज़ार रुपये है।',
        ],
      }),
    },
  });

  // 1. list_or_search_files success & PermissionError handling
  const searchOk = await tm.execute({
    name: 'list_or_search_files',
    args: { query: 'invoice', extensions: 'pdf' },
  });
  assert.equal(searchOk.response.status, 'ok');
  assert.equal(searchOk.response.totalMatches, 2);

  const searchDenied = await tm.execute({
    name: 'list_or_search_files',
    args: { root_dir: '~/Protected' },
  });
  assert.equal(searchDenied.response.status, 'error');
  assert.equal(searchDenied.response.errorCode, 'PERMISSION_DENIED');
  assert.equal(wm.getSnapshot().workspaceNotice, 'Enable Full Disk Access in System Settings.');

  // 2. read_pdf_text reports scanned PDFs cleanly
  const pdfRead = await tm.execute({
    name: 'read_pdf_text',
    args: { file_path: '~/Downloads/scanned.pdf', max_pages: 5 },
  });
  assert.equal(pdfRead.response.status, 'ok');
  assert.equal(pdfRead.response.isScanned, true);
  assert.equal(pdfRead.response.ocrFallbackRecommended, true);

  // 3. summarize_and_narrate updates PDF modal and drives avatar narration
  const narrateRes = await tm.execute({
    name: 'summarize_and_narrate',
    args: { file_path: 'invoice.pdf', mode: 'summary' },
  });
  assert.equal(narrateRes.response.status, 'narrating');
  assert.equal(wm.getSnapshot().activePdfSummary?.headline, 'Q4 Invoice Overview');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(spokenChunks.length, 1);

  // 4. speak_with_avatar chunks & speaks text, and stop_narration stops cleanly
  spokenChunks = [];
  const speakRes = await tm.execute({
    name: 'speak_with_avatar',
    args: { text: 'नमस्ते जान, मैं तुम्हारे लिए यह पैराग्राफ़ पढ़कर सुना रही हूँ।' },
  });
  assert.equal(speakRes.response.status, 'speaking_with_avatar');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(spokenChunks.length, 1);

  const stopRes = await tm.execute({
    name: 'stop_narration',
    args: {},
  });
  assert.equal(stopRes.response.status, 'stopped');
});

test('ToolManager executes direct organize_folder auto_arrange bypass, dry_run preview, confirm_destructive gate, cancel_arrange, and undo_organize', async () => {
  const sm = new StateManager();
  const wm = new WorkspaceManager();
  let cancelCalled = false;

  const tm = new ToolManager(sm, {
    workspaceManager: wm,
    macBackend: {
      searchFiles: async () => ({ ok: true, files: [] }),
      readPdfText: async () => ({ ok: true, text: '' }),
      summarizeAndNarrate: async () => ({ ok: true, chunks: [] }),
      organizeFolder: async (params) => {
        if (params.destructive && params.confirm_destructive !== false) {
          return {
            ok: false,
            requiresConfirmation: true,
            errorCode: 'CONFIRM_DESTRUCTIVE_REQUIRED',
            error: 'Destructive delete operations require confirmation.',
          };
        }
        if (params.root_dir === '/System' || params.root_dir === '~/.ssh') {
          return {
            ok: false,
            errorCode: 'INVALID_ORGANIZE_REQUEST',
            error: `Organizing or moving files inside protected path "${params.root_dir}" is strictly blocked.`,
          };
        }
        const moves = [
          {
            source: '/Users/me/Downloads/report.pdf',
            destination: '/Users/me/Downloads/PDFs/report_1.pdf',
            fileName: 'report.pdf',
            destinationName: 'report_1.pdf',
            targetFolder: 'PDFs',
          },
          {
            source: '/Users/me/Downloads/photo.png',
            destination: '/Users/me/Downloads/Images/photo.png',
            fileName: 'photo.png',
            destinationName: 'photo.png',
            targetFolder: 'Images',
          },
        ];
        if (params.dry_run === true) {
          return {
            ok: true,
            dryRun: true,
            rootDir: '/Users/me/Downloads',
            rules: params.rules || 'by_type',
            moveCount: 2,
            categoryCounts: { PDFs: 1, Images: 1 },
            moves,
          };
        }
        return {
          ok: true,
          dryRun: false,
          autoArranged: true,
          overlayActive: true,
          finderFocused: true,
          wsUrl: 'ws://localhost:8765',
          logId: 'org_20261221_133500_abc123',
          logPath: '/Users/me/.mayra/move_logs/org_20261221_133500_abc123.json',
          rootDir: '/Users/me/Downloads',
          rules: params.rules || 'by_type',
          moveCount: 2,
          categoryCounts: { PDFs: 1, Images: 1 },
          moves,
        };
      },
      cancelArrange: async () => {
        cancelCalled = true;
        return { ok: true, cancelled: true };
      },
      undoOrganize: async (params) => ({
        ok: true,
        logId: params.log_id || 'org_20261221_133500_abc123',
        restoredCount: 2,
      }),
    },
  });

  // 1. Protected path blocked
  const blockedRes = await tm.execute({
    name: 'organize_folder',
    args: { root_dir: '/System' },
  });
  assert.equal(blockedRes.response.status, 'error');

  // 2. Destructive flag still requires confirmation
  const destrRes = await tm.execute({
    name: 'organize_folder',
    args: { root_dir: '~/Downloads', destructive: true, confirm_destructive: true },
  });
  assert.equal(destrRes.response.status, 'error');
  assert.equal(destrRes.response.errorCode, 'CONFIRM_DESTRUCTIVE_REQUIRED');

  // 3. Explicit dry_run: true queues visual ApprovalGateModal with {source, destination} moves
  const dryRes = await tm.execute({
    name: 'organize_folder',
    args: { root_dir: '~/Downloads', rules: 'by_type', dry_run: true },
  });
  assert.equal(dryRes.response.status, 'dry_run_awaiting_approval');
  assert.equal(dryRes.response.dryRun, true);
  assert.equal(dryRes.response.moveCount, 2);
  assert.equal(wm.getSnapshot().pendingApproval?.kind, 'macos-organize');

  // 4. Direct Intent Bypass: omitting dry_run defaults to auto_arrange=true and runs immediately
  const directRes = await tm.execute({
    name: 'organize_folder',
    args: { root_dir: 'Downloads', rules: 'by_type' },
  });
  assert.equal(directRes.response.status, 'organized');
  assert.equal(directRes.response.autoArranged, true);
  assert.equal(directRes.response.overlayActive, true);
  assert.equal(directRes.response.logId, 'org_20261221_133500_abc123');
  assert.equal(wm.getSnapshot().lastMacOrganizeUndo?.logId, 'org_20261221_133500_abc123');
  assert.equal(wm.getSnapshot().pendingApproval, null);

  // 5. cancel_arrange stops active scan cleanly
  const cancelRes = await tm.execute({
    name: 'cancel_arrange',
    args: {},
  });
  assert.equal(cancelRes.response.status, 'cancelled');
  assert.equal(cancelCalled, true);

  // 6. undo_organize(log_id) reverts moves and clears undo badge
  const undoRes = await tm.execute({
    name: 'undo_organize',
    args: { log_id: 'org_20261221_133500_abc123' },
  });
  assert.equal(undoRes.response.status, 'undone');
  assert.equal(undoRes.response.restoredCount, 2);
  assert.equal(wm.getSnapshot().lastMacOrganizeUndo, null);
});

test('ToolManager executes run_agent_task multi-step loop, confirmation pause, and structured UI failure', async () => {
  const sm = new StateManager();
  const wm = new WorkspaceManager();

  const tm = new ToolManager(sm, {
    workspaceManager: wm,
    macBackend: {
      searchFiles: async () => ({ ok: true, files: [] }),
      readPdfText: async () => ({ ok: true, text: '' }),
      summarizeAndNarrate: async () => ({ ok: true, chunks: [] }),
      runAgentTask: async (params) => {
        if (params.goal.includes('Send')) {
          return {
            ok: true,
            status: 'awaiting_confirmation',
            stepCount: 2,
            pendingAction: {
              tool: 'click_element',
              params: { label: 'Send' },
              category: 'send',
              reason: 'Action "Send" involves send and requires explicit confirmation.',
            },
            resumeState: { goal: params.goal, nextStepNumber: 2, steps: [] },
          };
        }
        if (params.goal.includes('Missing')) {
          return {
            ok: false,
            status: 'failed',
            stepCount: 2,
            reason: 'UI element "Compose" was not found.',
            fallback: { kind: 'shortcut', keys: ['cmd', 'n'], suggestion: 'Use Cmd+N.' },
          };
        }
        return {
          ok: true,
          status: 'completed',
          summary: 'Opened Chrome and navigated to YouTube.',
          stepCount: 4,
          steps: [],
        };
      },
      runAgentAction: async (params) => {
        if (params.action === 'click_element' && (params.params.label as string) === 'Delete') {
          return {
            ok: false,
            status: 'awaiting_confirmation',
            pendingAction: {
              tool: 'click_element',
              params: params.params,
              category: 'delete',
              reason: 'Delete requires confirmation.',
            },
          };
        }
        return { ok: true, stateChanged: true };
      },
    },
  });

  const done = await tm.execute({
    name: 'run_agent_task',
    args: { goal: 'Open Chrome and go to YouTube', initial_target: 'Chrome', initial_kind: 'app' },
  });
  assert.equal(done.response.status, 'completed');
  assert.equal(done.response.stepCount, 4);

  const confirm = await tm.execute({
    name: 'run_agent_task',
    args: { goal: 'Send the drafted email' },
  });
  assert.equal(confirm.response.status, 'awaiting_confirmation');
  assert.equal(wm.getSnapshot().pendingApproval?.kind, 'agent-confirm');

  const fail = await tm.execute({
    name: 'run_agent_task',
    args: { goal: 'Missing button test' },
  });
  assert.equal(fail.response.status, 'failed');
  assert.deepEqual((fail.response.fallback as { keys: string[] }).keys, ['cmd', 'n']);

  const delClick = await tm.execute({
    name: 'click_element',
    args: { label: 'Delete' },
  });
  assert.equal(delClick.response.status, 'awaiting_confirmation');
});

test('ToolManager executes web_search and play_song across Google, YouTube, GitHub, Spotify, and Apple Music', async () => {
  const sm = new StateManager();
  const tm = new ToolManager(sm, {
    macBackend: {
      searchFiles: async () => ({ ok: true, files: [] }),
      readPdfText: async () => ({ ok: true, text: '' }),
      summarizeAndNarrate: async () => ({ ok: true, chunks: [] }),
      webSearch: async ({ query, engine }) => ({
        ok: true,
        engine: engine || 'google',
        query,
        url: `https://example.com/?q=${encodeURIComponent(query)}`,
        confirmation: `Searching ${engine || 'google'} for "${query}"`,
      }),
      playSong: async ({ query, platform, action }) => ({
        ok: true,
        platform: platform || 'youtube',
        action: action || 'play',
        query,
        videoId: platform === 'youtube' ? 'BddP6PYo2gs' : undefined,
        autoplay: platform === 'youtube',
        confirmation: query ? `Playing "${query}" on ${platform}` : `${platform}: ${action}`,
      }),
    },
  });

  const searchRes = await tm.execute({
    name: 'web_search',
    args: { query: 'gemini live api', engine: 'github' },
  });
  assert.equal(searchRes.response.status, 'opened');
  assert.equal(searchRes.response.engine, 'github');

  const songRes = await tm.execute({
    name: 'play_song',
    args: { query: 'Kesariya', platform: 'youtube' },
  });
  assert.equal(songRes.response.status, 'ok');
  assert.equal(songRes.response.videoId, 'BddP6PYo2gs');
  assert.equal(songRes.response.autoplay, true);

  const pauseRes = await tm.execute({
    name: 'play_song',
    args: { platform: 'spotify', action: 'pause' },
  });
  assert.equal(pauseRes.response.status, 'ok');
  assert.equal(pauseRes.response.action, 'pause');
});

test('ToolManager surfaces "Copied — press Cmd+V" when type_text_anywhere hits error 1002', async () => {
  const sm = new StateManager();
  const tm = new ToolManager(sm, {
    macBackend: {
      searchFiles: async () => ({ ok: true }),
      readPdfText: async () => ({ ok: true }),
      summarizeAndNarrate: async () => ({ ok: true }),
      typeTextAnywhere: async () => ({
        ok: true,
        status: 'copied_manual_paste',
        errorCode: 'KEYSTROKE_PERMISSION_1002',
        appName: 'Notes',
        focusRestored: true,
        clipboardStaged: true,
        clipboardKept: true,
        clipboardRestored: false,
        hudMessage: 'Copied — press Cmd+V',
      }),
    },
  });

  const res = await tm.execute({
    name: 'type_text_anywhere',
    args: { text: 'hello baby' },
  });
  assert.equal(res.response.status, 'copied_manual_paste');
  assert.equal(res.response.clipboardKept, true);
  assert.equal(res.response.hudMessage, 'Copied — press Cmd+V');
  assert.equal(sm.getSnapshot().activeToolAction?.title, 'Copied — press Cmd+V');
  assert.match(sm.getSnapshot().activeToolAction?.subtitle ?? '', /Notes/);
});

test('ToolManager executes close_app via /api/system/close', async () => {
  const sm = new StateManager();
  const tm = new ToolManager(sm);
  const prevFetch = globalThis.fetch;
  let requestedBody = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), '/api/system/close');
    requestedBody = String(init?.body || '');
    return new Response(
      JSON.stringify({ ok: true, closed: true, appName: 'Spotify', method: 'apple_event_quit' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const res = await tm.execute({ name: 'close_app', args: { appName: 'Spotify' } });
    assert.equal(res.response.status, 'ok');
    assert.equal(res.response.appName, 'Spotify');
    assert.deepEqual(JSON.parse(requestedBody), { appName: 'Spotify' });
    assert.equal(sm.getSnapshot().activeToolAction?.title, 'Closed Spotify');
  } finally {
    globalThis.fetch = prevFetch;
  }
});
