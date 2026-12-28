import assert from 'node:assert/strict';
import test from 'node:test';
import { createEcosystemHub } from './hub.mjs';

function openWs({ port, token, deviceId, role, name, capabilities = [] }) {
  const qs = new URLSearchParams({ token, deviceId, role, name, capabilities: capabilities.join(',') });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${qs.toString()}`);
  return new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
}

test('ecosystem hub connects Mac, Windows, and Android over RFC 6455 WebSocket with safety guards', async () => {
  const token = 'test-ecosystem-token-1234567890';
  const hub = createEcosystemHub({ token, disableAudit: true, commandTimeoutMs: 3000 });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  const { port } = hub.server.address();

  let mac;
  let win;
  let android;

  try {
    // Reject unauthorized HTTP call
    const unauth = await fetch(`http://127.0.0.1:${port}/devices`);
    assert.equal(unauth.status, 401);

    mac = await openWs({
      port,
      token,
      deviceId: 'mac-main',
      role: 'mac',
      name: 'MacBook Air',
      capabilities: ['open_target', 'play_song'],
    });
    win = await openWs({
      port,
      token,
      deviceId: 'win-pc',
      role: 'windows',
      name: 'Home PC',
      capabilities: ['open_target', 'close_app'],
    });
    android = await openWs({
      port,
      token,
      deviceId: 'pixel-android',
      role: 'android',
      name: 'Android Phone',
      capabilities: ['dial_call', 'send_sms', 'flashlight'],
    });

    android.addEventListener('message', (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.event === 'command') {
        android.send(JSON.stringify({
          event: 'command_result',
          cmdId: msg.cmdId,
          ok: true,
          detail: `Android executed ${msg.tool}`,
        }));
      }
    });

    mac.addEventListener('message', (e) => {
      const msg = JSON.parse(String(e.data));
      if (msg.event === 'command') {
        mac.send(JSON.stringify({
          event: 'command_result',
          cmdId: msg.cmdId,
          ok: true,
          detail: `Mac opened ${msg.params?.target}`,
        }));
      }
    });

    // Verify all 3 devices online
    const listRes = await fetch(`http://127.0.0.1:${port}/devices`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const listData = await listRes.json();
    assert.equal(listData.devices.length, 3);

    // 1) Sensitive action without confirmation is blocked (409)
    const blockedRes = await fetch(`http://127.0.0.1:${port}/command`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'mac-main', target: 'android', tool: 'dial_call', params: { contact: 'Mummy' } }),
    });
    assert.equal(blockedRes.status, 409);
    const blockedData = await blockedRes.json();
    assert.equal(blockedData.requiresConfirmation, true);

    // 2) Confirmed Mac -> Android dial_call succeeds
    const callRes = await fetch(`http://127.0.0.1:${port}/command`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'mac-main',
        target: 'android',
        tool: 'dial_call',
        params: { contact: 'Mummy' },
        confirmed: true,
      }),
    });
    assert.equal(callRes.status, 200);
    assert.equal((await callRes.json()).detail, 'Android executed dial_call');

    // 3) Android -> Mac command over WebSocket succeeds
    const macReplyPromise = new Promise((resolve) => {
      android.addEventListener('message', (e) => {
        const msg = JSON.parse(String(e.data));
        if (msg.event === 'command_reply' && msg.reqId === 'req-42') resolve(msg);
      });
    });
    android.send(JSON.stringify({
      event: 'command',
      reqId: 'req-42',
      target: 'mac',
      tool: 'open_target',
      params: { target: 'VS Code' },
    }));
    const macReply = await macReplyPromise;
    assert.equal(macReply.ok, true);
    assert.equal(macReply.detail, 'Mac opened VS Code');

    // 4) Windows -> Android flashlight succeeds
    const flashRes = await fetch(`http://127.0.0.1:${port}/command`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'win-pc', target: 'android', tool: 'flashlight', params: { enabled: true } }),
    });
    assert.equal(flashRes.status, 200);
    assert.equal((await flashRes.json()).detail, 'Android executed flashlight');
  } finally {
    mac?.close();
    win?.close();
    android?.close();
    await hub.close();
  }
});
