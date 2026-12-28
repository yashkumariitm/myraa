#!/usr/bin/env node
/**
 * Myraa Ecosystem Hub — Zero-dependency Cross-Device Relay (Mac + Windows + Android).
 *
 * Connects all of the user's devices over authenticated WebSocket (`/ws`) and HTTP (`POST /command`)
 * so any device can send commands to any other device:
 *   - Android -> Mac/Windows (e.g. open app, play song, organize folder, search)
 *   - Mac/Windows -> Android (e.g. dial_call, answer_call, send_sms, open_app, tap_text, flashlight)
 *
 * Security:
 *   - Requires a pairing token (`ECOSYSTEM_TOKEN` env or generated into ~/.mayra/ecosystem_hub.json, 0600).
 *   - Enforces explicit `confirmed: true` on sensitive cross-device actions
 *     (dial_call, send_sms, delete_file, payment, submit).
 *   - Logs every routed command to ~/.mayra/ecosystem_audit.jsonl (never logs tokens).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const SENSITIVE_TOOLS = new Set([
  'dial_call',
  'send_sms',
  'delete_file',
  'payment',
  'submit',
  'confirm_order',
]);

export function loadOrCreateHubToken(configPath = path.join(os.homedir(), '.mayra', 'ecosystem_hub.json')) {
  const fromEnv = (process.env.ECOSYSTEM_TOKEN || '').trim();
  if (fromEnv.length >= 16) return fromEnv;

  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (typeof parsed?.token === 'string' && parsed.token.trim().length >= 16) {
        return parsed.token.trim();
      }
    }
  } catch {
    // regenerate below
  }

  const token = crypto.randomBytes(24).toString('base64url');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ token, createdAt: new Date().toISOString() }, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // ignore on Windows
  }
  return token;
}

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf-8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsControlFrame(opcode, payload = Buffer.alloc(0)) {
  const header = Buffer.from([0x80 | opcode, payload.length & 0x7f]);
  return Buffer.concat([header, payload]);
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset];
    const byte2 = buffer[offset + 1];
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;
    let payloadLen = byte2 & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }

    const maskLen = masked ? 4 : 0;
    const frameLen = headerLen + maskLen + payloadLen;
    if (offset + frameLen > buffer.length) break;

    let payload = buffer.subarray(offset + headerLen + maskLen, offset + frameLen);
    if (masked) {
      const mask = buffer.subarray(offset + headerLen, offset + headerLen + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }

    frames.push({ opcode, payload });
    offset += frameLen;
  }

  return { frames, remaining: buffer.subarray(offset) };
}

function safeTokenEqual(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export function createEcosystemHub(opts = {}) {
  const token = (opts.token || loadOrCreateHubToken(opts.configPath)).trim();
  const auditPath = opts.auditPath || path.join(os.homedir(), '.mayra', 'ecosystem_audit.jsonl');
  const commandTimeoutMs = opts.commandTimeoutMs ?? 15000;

  /** @type {Map<string, { deviceId: string, name: string, role: string, capabilities: string[], connectedAt: string, lastSeen: string, send: (obj: object) => void, close: () => void }>} */
  const devices = new Map();
  /** @type {Map<string, { resolve: (res: object) => void, timer: NodeJS.Timeout, targetId: string }>} */
  const pendingCommands = new Map();

  function writeAudit(entry) {
    if (opts.disableAudit) return;
    try {
      fs.mkdirSync(path.dirname(auditPath), { recursive: true });
      fs.appendFileSync(auditPath, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf-8');
    } catch {
      // non-fatal
    }
  }

  function listDevices() {
    return Array.from(devices.values()).map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      role: d.role,
      capabilities: d.capabilities,
      connectedAt: d.connectedAt,
      lastSeen: d.lastSeen,
    }));
  }

  function broadcastDevices() {
    const payload = { event: 'device_list', devices: listDevices(), ts: new Date().toISOString() };
    for (const d of devices.values()) {
      try {
        d.send(payload);
      } catch {
        // ignore disconnected socket
      }
    }
  }

  function resolveTargetDevice(target) {
    const key = String(target || '').trim().toLowerCase();
    if (!key) return null;
    // Exact deviceId match
    for (const d of devices.values()) {
      if (d.deviceId.toLowerCase() === key) return d;
    }
    // Role match (`mac`, `windows`, `android`)
    for (const d of devices.values()) {
      if (d.role.toLowerCase() === key) return d;
    }
    // Friendly name substring match
    for (const d of devices.values()) {
      if (d.name.toLowerCase().includes(key)) return d;
    }
    return null;
  }

  function dispatchCommand({ from, target, tool, params = {}, confirmed = false }) {
    const cleanTool = String(tool || '').trim();
    if (!cleanTool) {
      return Promise.resolve({ ok: false, errorCode: 'MISSING_TOOL', error: 'tool is required.' });
    }

    if (SENSITIVE_TOOLS.has(cleanTool) && confirmed !== true) {
      writeAudit({ event: 'command_blocked_confirm', from, target, tool: cleanTool });
      return Promise.resolve({
        ok: false,
        requiresConfirmation: true,
        errorCode: 'CONFIRMATION_REQUIRED',
        error: `Action "${cleanTool}" requires explicit user confirmation (confirmed: true).`,
        tool: cleanTool,
        target,
      });
    }

    const device = resolveTargetDevice(target);
    if (!device) {
      return Promise.resolve({
        ok: false,
        errorCode: 'DEVICE_OFFLINE',
        error: `No online Myraa device matched target "${target}".`,
        onlineDevices: listDevices(),
      });
    }

    const cmdId = `cmd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    writeAudit({ event: 'command_sent', cmdId, from: from || 'unknown', targetId: device.deviceId, role: device.role, tool: cleanTool });

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingCommands.delete(cmdId);
        resolve({
          ok: false,
          cmdId,
          errorCode: 'COMMAND_TIMEOUT',
          error: `Device "${device.name}" (${device.role}) did not reply within ${commandTimeoutMs}ms.`,
        });
      }, commandTimeoutMs);

      pendingCommands.set(cmdId, { resolve, timer, targetId: device.deviceId });

      try {
        device.send({
          event: 'command',
          cmdId,
          from: from || 'unknown',
          tool: cleanTool,
          params: params && typeof params === 'object' ? params : {},
          confirmed: confirmed === true,
          ts: new Date().toISOString(),
        });
      } catch (err) {
        clearTimeout(timer);
        pendingCommands.delete(cmdId);
        resolve({
          ok: false,
          cmdId,
          errorCode: 'SEND_FAILED',
          error: err instanceof Error ? err.message : 'Failed to deliver command.',
        });
      }
    });
  }

  function extractAuthToken(req, parsedUrl) {
    const authHeader = String(req.headers.authorization || '');
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return String(parsedUrl.searchParams.get('token') || '').trim();
  }

  function sendJson(res, status, data) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end(JSON.stringify(data));
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

    if (parsedUrl.pathname === '/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        service: 'myraa-ecosystem-hub',
        version: '1.0.0',
        connectedCount: devices.size,
      });
      return;
    }

    const provided = extractAuthToken(req, parsedUrl);
    if (!safeTokenEqual(provided, token)) {
      sendJson(res, 401, { ok: false, errorCode: 'UNAUTHORIZED', error: 'Invalid or missing ecosystem pairing token.' });
      return;
    }

    if (parsedUrl.pathname === '/devices' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, devices: listDevices() });
      return;
    }

    if (parsedUrl.pathname === '/command' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await dispatchCommand({
          from: body.from,
          target: body.target,
          tool: body.tool,
          params: body.params,
          confirmed: body.confirmed,
        });
        sendJson(res, result.ok ? 200 : result.requiresConfirmation ? 409 : 404, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Bad request' });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  server.on('upgrade', (req, socket) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (parsedUrl.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const provided = extractAuthToken(req, parsedUrl);
    if (!safeTokenEqual(provided, token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey || typeof wsKey !== 'string') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(wsKey + WS_MAGIC).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    const roleRaw = String(parsedUrl.searchParams.get('role') || 'unknown').trim().toLowerCase();
    const role = ['mac', 'windows', 'android'].includes(roleRaw) ? roleRaw : 'unknown';
    const deviceId =
      String(parsedUrl.searchParams.get('deviceId') || '').trim() ||
      `${role}_${crypto.randomBytes(3).toString('hex')}`;
    const name = String(parsedUrl.searchParams.get('name') || `${role} device`).trim();
    const capabilities = String(parsedUrl.searchParams.get('capabilities') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const entry = {
      deviceId,
      name,
      role,
      capabilities,
      connectedAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      send: (obj) => socket.write(encodeWsTextFrame(JSON.stringify(obj))),
      close: () => {
        try {
          if (!socket.destroyed) socket.end(encodeWsControlFrame(0x8));
        } catch {
          // ignore
        }
        setTimeout(() => {
          try {
            if (!socket.destroyed) socket.destroy();
          } catch {
            // ignore
          }
        }, 25).unref?.();
      },
    };

    const existing = devices.get(deviceId);
    if (existing) existing.close();
    devices.set(deviceId, entry);
    writeAudit({ event: 'device_connected', deviceId, role, name });

    entry.send({ event: 'registered', deviceId, role, name, devices: listDevices() });
    broadcastDevices();

    let rxBuf = Buffer.alloc(0);
    socket.on('data', async (chunk) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      const { frames, remaining } = parseWsFrames(rxBuf);
      rxBuf = remaining;

      for (const frame of frames) {
        if (frame.opcode === 0x8) {
          try {
            socket.end(encodeWsControlFrame(0x8));
          } catch {
            // ignore
          }
          setTimeout(() => {
            if (!socket.destroyed) socket.destroy();
          }, 15).unref?.();
          return;
        }
        if (frame.opcode === 0x9) {
          socket.write(encodeWsControlFrame(0xa, frame.payload));
          continue;
        }
        if (frame.opcode !== 0x1) continue;

        entry.lastSeen = new Date().toISOString();
        let msg;
        try {
          msg = JSON.parse(frame.payload.toString('utf-8'));
        } catch {
          continue;
        }

        const kind = String(msg.event || msg.type || '');
        if (kind === 'heartbeat' || kind === 'ping') {
          entry.send({ event: 'pong', ts: new Date().toISOString() });
        } else if (kind === 'list_devices') {
          entry.send({ event: 'device_list', devices: listDevices() });
        } else if (kind === 'command_result' && msg.cmdId) {
          const pending = pendingCommands.get(msg.cmdId);
          if (pending) {
            clearTimeout(pending.timer);
            pendingCommands.delete(msg.cmdId);
            writeAudit({
              event: 'command_result',
              cmdId: msg.cmdId,
              from: entry.deviceId,
              ok: Boolean(msg.ok),
            });
            pending.resolve(msg);
          }
        } else if (kind === 'command' && msg.target && msg.tool) {
          const reply = await dispatchCommand({
            from: entry.deviceId,
            target: msg.target,
            tool: msg.tool,
            params: msg.params,
            confirmed: msg.confirmed,
          });
          entry.send({ ...reply, event: 'command_reply', reqId: msg.reqId || null });
        }
      }
    });

    const cleanup = () => {
      if (devices.get(deviceId) === entry) {
        devices.delete(deviceId);
        writeAudit({ event: 'device_disconnected', deviceId, role });
        broadcastDevices();
      }
      for (const [cmdId, pending] of pendingCommands.entries()) {
        if (pending.targetId === deviceId) {
          clearTimeout(pending.timer);
          pendingCommands.delete(cmdId);
          pending.resolve({ ok: false, cmdId, errorCode: 'DEVICE_DISCONNECTED', error: `Device "${name}" disconnected.` });
        }
      }
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);
  });

  return {
    server,
    token,
    listDevices,
    dispatchCommand,
    close: () =>
      new Promise((resolve) => {
        for (const d of devices.values()) d.close();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// CLI entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.ECOSYSTEM_PORT || 8790);
  const host = process.env.ECOSYSTEM_HOST || '0.0.0.0';
  const hub = createEcosystemHub();
  hub.server.listen(port, host, () => {
    console.log(`[Myraa Ecosystem Hub] Listening on http://${host}:${port} (WS: ws://${host}:${port}/ws)`);
    console.log(`[Myraa Ecosystem Hub] Pairing token stored in ~/.mayra/ecosystem_hub.json`);
  });
}
