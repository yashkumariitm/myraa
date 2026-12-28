import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CALIBRATED_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  SupabaseSettingsClient,
} from './supabaseClient.ts';

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

test('SupabaseSettingsClient falls back cleanly to local cache when unconfigured', async () => {
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const mem = makeMemoryStorage();
  mem.setItem(CALIBRATED_STORAGE_KEY, 'true');
  (globalThis as { localStorage?: Storage }).localStorage = mem;

  try {
    const mockFetch = async () =>
      new Response(JSON.stringify({ ok: true, calibrated: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const client = new SupabaseSettingsClient({ url: '', anonKey: '' }, mockFetch as typeof fetch);
    assert.equal(client.isConfigured(), false);

    const loaded = await client.loadCalibratedWithFallback();
    assert.equal(loaded.calibrated, true);
    assert.equal(loaded.source, 'local-api');

    const saved = await client.persistCalibratedWithFallback(true);
    assert.equal(saved.calibrated, true);
    assert.equal(saved.savedLocally, true);
    assert.equal(saved.syncedToSupabase, false);
  } finally {
    (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
  }
});

test('SupabaseSettingsClient syncs calibrated: true to RLS user_settings and mirrors locally', async () => {
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const mem = makeMemoryStorage();
  (globalThis as { localStorage?: Storage }).localStorage = mem;

  const calls: Array<{ url: string; method: string; body?: string; auth?: string | null }> = [];
  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const headers = new Headers(init?.headers);
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined, auth: headers.get('Authorization') });

    if (url.includes('/auth/v1/token')) {
      return new Response(
        JSON.stringify({
          access_token: 'tok_abc',
          user: { id: 'usr_123', email: 'boss@example.com' },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/rest/v1/user_settings') && method === 'POST') {
      return new Response(
        JSON.stringify([
          {
            user_id: 'usr_123',
            calibrated: true,
            active_mode: 'normal',
            default_editor: 'vscode',
            focus_locked_until: null,
          },
        ]),
        { status: 201 }
      );
    }
    if (url.includes('/rest/v1/user_settings') && method === 'GET') {
      return new Response(
        JSON.stringify([
          {
            user_id: 'usr_123',
            calibrated: true,
            active_mode: 'normal',
            default_editor: 'vscode',
            focus_locked_until: null,
          },
        ]),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ ok: true, calibrated: true }), { status: 200 });
  };

  try {
    const client = new SupabaseSettingsClient(
      { url: 'https://proj.supabase.co', anonKey: 'anon_key_123' },
      mockFetch as typeof fetch
    );
    assert.equal(client.isConfigured(), true);

    const signIn = await client.signInWithPassword('boss@example.com', 'secret');
    assert.equal(signIn.ok, true);
    assert.ok(mem.getItem(SESSION_STORAGE_KEY));

    const persisted = await client.persistCalibratedWithFallback(true);
    assert.equal(persisted.syncedToSupabase, true);
    assert.equal(persisted.savedLocally, true);
    assert.equal(mem.getItem(CALIBRATED_STORAGE_KEY), 'true');

    const upsertCall = calls.find((c) => c.url.includes('/rest/v1/user_settings') && c.method === 'POST');
    assert.ok(upsertCall);
    assert.equal(upsertCall.auth, 'Bearer tok_abc');
    assert.deepEqual(JSON.parse(upsertCall.body || '{}'), { user_id: 'usr_123', calibrated: true });

    const fetched = await client.loadCalibratedWithFallback();
    assert.equal(fetched.calibrated, true);
    assert.equal(fetched.source, 'supabase');
  } finally {
    (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
  }
});
