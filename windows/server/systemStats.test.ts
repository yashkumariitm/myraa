import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearLocalApiKey,
  clearLocalGroqKey,
  DEFAULT_GROQ_MODEL,
  getApiKeyStatus,
  getGroqKeyStatus,
  maskApiKey,
  parseOsascriptVolume,
  parsePmsetBattery,
  parseVmStatUsedBytes,
  writeLocalApiKey,
  writeLocalGroqConfig,
} from './systemStats.ts';

test('writeLocalApiKey persists masked secret with 0600 mode and clears cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa-sec-'));
  const filePath = path.join(dir, 'secrets.json');
  try {
    assert.deepEqual(getApiKeyStatus(undefined, filePath), {
      configured: false,
      source: 'none',
      masked: null,
    });

    const saved = writeLocalApiKey('AIzaSyFakeKeyForUnitTest12345', filePath);
    assert.equal(saved.configured, true);
    assert.equal(saved.source, 'secrets');
    assert.equal(saved.masked, 'AIza••••2345');
    assert.equal(maskApiKey('AIzaSyFakeKeyForUnitTest12345'), 'AIza••••2345');

    const stat = fs.statSync(filePath);
    assert.equal(stat.mode & 0o777, 0o600);

    clearLocalApiKey(filePath);
    assert.equal(getApiKeyStatus(undefined, filePath).configured, false);
    assert.equal(getApiKeyStatus('AIzaEnvKey9876543210', filePath).source, 'env');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeLocalGroqConfig persists key and default openai/gpt-oss-120b model with 0600 mode', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa-groq-'));
  const filePath = path.join(dir, 'secrets.json');
  try {
    const empty = getGroqKeyStatus(undefined, undefined, filePath);
    assert.equal(empty.configured, false);
    assert.equal(empty.source, 'none');
    assert.equal(empty.model, DEFAULT_GROQ_MODEL);
    assert.equal(empty.defaultModel, 'openai/gpt-oss-120b');
    assert.equal(empty.visionModel, 'qwen/qwen3.8-27b');
    assert.equal(empty.defaultVisionModel, 'qwen/qwen3.8-27b');

    writeLocalGroqConfig({ apiKey: 'gsk_fakeGroqUnitTestKey1234567890' }, filePath);
    const saved = getGroqKeyStatus(undefined, undefined, filePath);
    assert.equal(saved.configured, true);
    assert.equal(saved.source, 'secrets');
    assert.equal(saved.masked, 'gsk_••••7890');
    assert.equal(saved.model, 'openai/gpt-oss-120b');
    assert.equal(saved.visionModel, 'qwen/qwen3.8-27b');

    const stat = fs.statSync(filePath);
    assert.equal(stat.mode & 0o777, 0o600);

    writeLocalGroqConfig({ model: 'llama-3.3-70b-versatile', visionModel: 'meta-models/muse-spark-open' }, filePath);
    const updated = getGroqKeyStatus(undefined, undefined, filePath);
    assert.equal(updated.configured, true);
    assert.equal(updated.model, 'llama-3.3-70b-versatile');
    assert.equal(updated.visionModel, 'meta-models/muse-spark-open');

    clearLocalGroqKey(filePath);
    assert.equal(getGroqKeyStatus(undefined, undefined, filePath).configured, false);
    assert.equal(getGroqKeyStatus('gsk_envKey1234567890', undefined, filePath).source, 'env');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parsePmsetBattery and parseOsascriptVolume parse macOS outputs safely', () => {
  const batt = parsePmsetBattery(
    "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t30%; discharging; 2:24 remaining present: true"
  );
  assert.equal(batt.percent, 30);
  assert.equal(batt.charging, false);
  assert.equal(batt.source, 'battery');
  assert.equal(batt.timeRemaining, '2:24');

  const acBatt = parsePmsetBattery(
    "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t82%; charging; 0:45 remaining present: true"
  );
  assert.equal(acBatt.percent, 82);
  assert.equal(acBatt.charging, true);
  assert.equal(acBatt.source, 'ac');

  const vol = parseOsascriptVolume('output volume:65, input volume:60, alert volume:100, output muted:false');
  assert.deepEqual(vol, { level: 65, muted: false, adjustable: true });

  const btVol = parseOsascriptVolume('output volume:missing value, input volume:60, alert volume:100, output muted:missing value');
  assert.deepEqual(btVol, { level: null, muted: false, adjustable: false });
});

test('parseVmStatUsedBytes computes Activity-Monitor-style used memory', () => {
  const raw = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages active: 200000.',
    'Pages wired down: 100000.',
    'Pages occupied by compressor: 50000.',
  ].join('\n');
  const used = parseVmStatUsedBytes(raw, 16 * 1024 ** 3);
  assert.equal(used, 350000 * 16384);
});
