import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearLocalApiKey,
  getApiKeyStatus,
  maskApiKey,
  parseOsascriptVolume,
  parsePmsetBattery,
  parseVmStatUsedBytes,
  writeLocalApiKey,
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
