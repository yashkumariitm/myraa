import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { WebSocket } from 'ws';
import {
  DirectArrangeCoordinator,
  parseFinderBounds,
  parseSystemEventsFrame,
  resolveFolderAlias,
} from './directArrange.ts';

test('resolveFolderAlias handles natural spoken folder names', () => {
  assert.equal(resolveFolderAlias('downloads'), '~/Downloads');
  assert.equal(resolveFolderAlias('my desktop folder'), '~/Desktop');
  assert.equal(resolveFolderAlias('Documents'), '~/Documents');
  assert.equal(resolveFolderAlias('~/Projects/Demo'), '~/Projects/Demo');
});

test('parseFinderBounds and parseSystemEventsFrame parse AppleScript output cleanly', () => {
  assert.deepEqual(parseFinderBounds('120, 80, 1020, 680'), {
    x: 120,
    y: 80,
    width: 900,
    height: 600,
  });
  assert.deepEqual(parseFinderBounds('{40, 60, 960, 700}'), {
    x: 40,
    y: 60,
    width: 920,
    height: 640,
  });
  assert.equal(parseFinderBounds('invalid'), null);
  assert.equal(parseFinderBounds('10, 10, 20, 20'), null);

  assert.deepEqual(parseSystemEventsFrame('100, 90, 880, 560'), {
    x: 100,
    y: 90,
    width: 880,
    height: 560,
  });
});

test('DirectArrangeCoordinator enforces confirm_destructive only for deletes and streams events over WebSocket', async () => {
  const testPort = 18765;
  const coordinator = new DirectArrangeCoordinator(testPort);

  try {
    // 1. Destructive delete requires confirmation even when autoArrange is true
    const blockedDelete = await coordinator.run({
      rootDir: '~/Downloads',
      autoArrange: true,
      destructive: true,
      confirmDestructive: true,
      showOverlay: false,
      pythonBin: 'python3',
      backendScript: path.resolve('scripts/macos_backend.py'),
      overlayBinary: path.resolve('scripts/bin/myraa_scanner_overlay'),
    });
    assert.equal(blockedDelete.ok, false);
    assert.equal(blockedDelete.requiresConfirmation, true);
    assert.equal(blockedDelete.errorCode, 'CONFIRM_DESTRUCTIVE_REQUIRED');

    // 2. Protected system paths are blocked before touching Finder or disk
    const blockedSys = await coordinator.run({
      rootDir: '/System',
      autoArrange: true,
      showOverlay: false,
      pythonBin: path.resolve('.venv/bin/python3'),
      backendScript: path.resolve('scripts/macos_backend.py'),
      overlayBinary: path.resolve('scripts/bin/myraa_scanner_overlay'),
    });
    assert.equal(blockedSys.ok, false);
    assert.equal(blockedSys.errorCode, 'INVALID_ORGANIZE_REQUEST');

    // 3. Verify WebSocket broadcast delivers events to connected clients
    const received: Array<{ event: string }> = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${testPort}`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('Timed out waiting for WS event'));
      }, 3000);

      ws.on('open', () => {
        coordinator.broadcast({ event: 'scan_start', total: 3 });
        coordinator.broadcast({ event: 'moving_file', from: '/a', to: '/b' });
        coordinator.broadcast({ event: 'scan_complete', moveCount: 1 });
      });

      ws.on('message', (data) => {
        const parsed = JSON.parse(data.toString()) as { event: string };
        received.push(parsed);
        if (received.length >= 3) {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    assert.deepEqual(
      received.map((e) => e.event),
      ['scan_start', 'moving_file', 'scan_complete']
    );
  } finally {
    coordinator.close();
  }
});
