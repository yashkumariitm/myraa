import test from 'node:test';
import assert from 'node:assert/strict';
import { PresenceEngine } from './PresenceEngine';

test('PresenceEngine initiates a natural greeting and widens silence intervals in autonomous mode', () => {
  const engine = new PresenceEngine('autonomous', { random: () => 0.5 });
  const t0 = 10_000;
  engine.onSessionReady(t0);

  // Not yet ready to greet before ~1.15s
  assert.equal(engine.tick(t0 + 500), null);

  // Fires greeting around ~1.15s
  const greeting = engine.tick(t0 + 1200);
  assert.ok(greeting);
  assert.equal(greeting.kind, 'session_started');

  // Assistant speaks and finishes at t0 + 4000
  engine.onAssistantSpeakingChange(true, t0 + 1500);
  assert.equal(engine.tick(t0 + 30_000), null); // Never nudges while speaking
  engine.onAssistantSpeakingChange(false, t0 + 4000);

  // Spontaneous moment after ~18s (midpoint of 13s..23s)
  assert.equal(engine.tick(t0 + 15_000), null);
  const firstMoment = engine.tick(t0 + 23_000);
  assert.ok(firstMoment);
  assert.equal(firstMoment.kind, 'spontaneous_moment');
  assert.equal(firstMoment.unansweredCount, 1);

  // Second moment widens to ~32s (midpoint of 24s..40s)
  assert.equal(engine.tick(t0 + 45_000), null);
  const secondMoment = engine.tick(t0 + 56_000);
  assert.ok(secondMoment);
  assert.equal(secondMoment.unansweredCount, 2);

  // Third moment widens to ~55s (midpoint of 42s..68s)
  const thirdMoment = engine.tick(t0 + 112_000);
  assert.ok(thirdMoment);
  assert.equal(thirdMoment.unansweredCount, 3);

  // Stops nagging after 3 unanswered moments until user speaks again
  assert.equal(engine.tick(t0 + 300_000), null);

  // User speaks -> resets backoff cleanly
  engine.onUserSpoke(t0 + 305_000);
  const freshMoment = engine.tick(t0 + 325_000);
  assert.ok(freshMoment);
  assert.equal(freshMoment.unansweredCount, 1);
});

test('PresenceEngine respects stayQuiet holds and releases early if user speaks', () => {
  const engine = new PresenceEngine('autonomous', { random: () => 0 });
  const t0 = 50_000;
  engine.onSessionReady(t0);
  engine.tick(t0 + 1000); // consume greeting

  engine.onStayQuiet(60, t0 + 2000);
  assert.equal(engine.isQuietActive(t0 + 30_000), true);
  assert.equal(engine.tick(t0 + 55_000), null);

  // User starts talking mid-quiet hold -> clears quiet hold immediately
  engine.onMicEnergy(0.25, t0 + 40_000);
  assert.equal(engine.isQuietActive(t0 + 40_001), false);
});

test('PresenceEngine never fires unsolicited cues in responsive mode or while muted', () => {
  const responsive = new PresenceEngine('responsive', { random: () => 0.5 });
  responsive.onSessionReady(1000);
  assert.equal(responsive.tick(2500), null);
  assert.equal(responsive.tick(120_000), null);

  const autonomous = new PresenceEngine('autonomous', { random: () => 0 });
  autonomous.onSessionReady(1000);
  autonomous.onMutedChange(true, 1100);
  assert.equal(autonomous.tick(60_000), null);
});
