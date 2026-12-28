import assert from 'node:assert/strict';
import test from 'node:test';
import { isTauriAppOrigin, resolveBackendUrl } from './apiBase.ts';

test('resolveBackendUrl leaves relative paths untouched on http://localhost:3001', () => {
  const webLoc = { protocol: 'http:', hostname: 'localhost', host: 'localhost:3001' };
  assert.equal(isTauriAppOrigin(webLoc), false);
  assert.equal(resolveBackendUrl('/api/macos/persona', undefined, webLoc), '/api/macos/persona');
  assert.equal(resolveBackendUrl('/images/out.png', undefined, webLoc), '/images/out.png');
});

test('resolveBackendUrl rewrites backend paths to http://127.0.0.1:3001 on tauri://localhost', () => {
  const tauriLoc = { protocol: 'tauri:', hostname: 'localhost', host: 'localhost' };
  assert.equal(isTauriAppOrigin(tauriLoc), true);
  assert.equal(
    resolveBackendUrl('/api/macos/persona', 'http://127.0.0.1:3001', tauriLoc),
    'http://127.0.0.1:3001/api/macos/persona'
  );
  assert.equal(
    resolveBackendUrl('/api/macos/telemetry/stream', 'http://127.0.0.1:3001', tauriLoc),
    'http://127.0.0.1:3001/api/macos/telemetry/stream'
  );
  assert.equal(
    resolveBackendUrl('/image/history', 'http://127.0.0.1:3001', tauriLoc),
    'http://127.0.0.1:3001/image/history'
  );
  assert.equal(
    resolveBackendUrl('/images/gen_1.png', 'http://127.0.0.1:3001', tauriLoc),
    'http://127.0.0.1:3001/images/gen_1.png'
  );
  assert.equal(
    resolveBackendUrl('/focus/blocked', 'http://127.0.0.1:3001', tauriLoc),
    'http://127.0.0.1:3001/focus/blocked'
  );
  // External URLs and static assets stay untouched
  assert.equal(
    resolveBackendUrl('https://example.supabase.co/rest/v1/user_settings', 'http://127.0.0.1:3001', tauriLoc),
    'https://example.supabase.co/rest/v1/user_settings'
  );
  assert.equal(resolveBackendUrl('/assets/index.js', 'http://127.0.0.1:3001', tauriLoc), '/assets/index.js');
});
