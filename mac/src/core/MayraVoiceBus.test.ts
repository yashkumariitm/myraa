import test from 'node:test';
import assert from 'node:assert/strict';
import { MayraVoiceBus } from './MayraVoiceBus.ts';

test('MayraVoiceBus enforces a single active voice_owner and utterance_id', () => {
  const stopped: Array<string> = [];
  const backendStops: Array<string | null> = [];
  const bus = new MayraVoiceBus({
    notifyBackendStop: (id) => backendStops.push(id),
  });

  bus.registerStopper('live', () => stopped.push('live'));
  bus.registerStopper('narrator', () => stopped.push('narrator'));
  bus.registerStopper('focus_guard', () => stopped.push('focus_guard'));

  // Claim 1: live speaks
  const liveLease = bus.claim('live');
  assert.equal(bus.isActive('live', liveLease.utteranceId), true);
  assert.equal(bus.getActive()?.owner, 'live');

  // Claim 2: focus_guard warning preempts live immediately
  const fgLease = bus.claim('focus_guard');
  assert.equal(bus.isActive('live', liveLease.utteranceId), false);
  assert.equal(bus.isActive('focus_guard', fgLease.utteranceId), true);
  assert.ok(stopped.includes('live'));
  assert.ok(backendStops.includes(liveLease.utteranceId));

  // Stale release from live must NOT release focus_guard
  bus.release('live', liveLease.utteranceId);
  assert.equal(bus.isActive('focus_guard', fgLease.utteranceId), true);

  // stopAll clears everything
  bus.stopAll();
  assert.equal(bus.getActive(), null);
  assert.equal(bus.isActive('focus_guard', fgLease.utteranceId), false);
});
