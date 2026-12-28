import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PersonaStore, resolveModeAlias, sanitizeNormalModeText } from './personaStore.ts';

test('resolveModeAlias accepts only the 2-mode system (normal/boss and gf) and rejects legacy modes', () => {
  assert.equal(resolveModeAlias('normal'), 'normal');
  assert.equal(resolveModeAlias('boss mode'), 'normal');
  assert.equal(resolveModeAlias('gf'), 'gf');
  assert.equal(resolveModeAlias('gf mode'), 'gf');
  assert.equal(resolveModeAlias('girlfriend'), 'gf');

  // Legacy modes must NOT resolve
  assert.equal(resolveModeAlias('friend'), null);
  assert.equal(resolveModeAlias('mentor'), null);
  assert.equal(resolveModeAlias('companion'), null);
});

test('sanitizeNormalModeText blocks pet-name leaks in Normal / Boss mode', () => {
  assert.equal(sanitizeNormalModeText('Haan baby, ho gaya!'), 'Haan Boss, ho gaya!');
  assert.equal(sanitizeNormalModeText('Okay meri jaan, done.'), 'Okay Boss, done.');
  assert.equal(sanitizeNormalModeText('Suno बेबी, ready hai.'), 'Suno Boss, ready hai.');
  assert.equal(sanitizeNormalModeText('All set Boss.'), 'All set Boss.');
});

test('PersonaStore defaults to normal, migrates legacy keys, and auto-switches to normal during focus_lock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa_mode_'));
  const filePath = path.join(dir, 'persona.json');

  // Legacy file with "friend" migrates cleanly to active_mode: "normal"
  fs.writeFileSync(filePath, JSON.stringify({ active_persona: 'friend' }), 'utf-8');
  const store = new PersonaStore(filePath);
  assert.equal(store.getActiveMode(), 'normal');
  const migrated = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  assert.equal(migrated.active_mode, 'normal');
  assert.equal(migrated.active_persona, undefined);

  store.saveMode('gf', 'settings');
  assert.equal(store.getEffectiveMode(false), 'gf');
  // Auto-switch to Normal / Boss during active focus_lock
  assert.equal(store.getEffectiveMode(true), 'normal');
  assert.match(store.formatPromptBlock(true), /FOCUS LOCK ACTIVE/);
  assert.equal(store.sanitizeForMode('Done jaan!', true), 'Done Boss!');

  fs.rmSync(dir, { recursive: true, force: true });
});
