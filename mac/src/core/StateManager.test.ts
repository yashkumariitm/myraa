import test from 'node:test';
import assert from 'node:assert/strict';
import { StateManager } from './StateManager';

test('StateManager enforces valid real-time assistant state transitions', () => {
  const sm = new StateManager();
  assert.equal(sm.getSnapshot().state, 'disconnected');

  // Cannot jump directly from disconnected to speaking
  assert.equal(sm.setState('speaking'), false);
  assert.equal(sm.getSnapshot().state, 'disconnected');

  // Valid lifecycle: disconnected -> connecting -> listening -> speaking -> listening -> disconnected
  assert.equal(sm.setState('connecting'), true);
  assert.equal(sm.getSnapshot().state, 'connecting');

  assert.equal(sm.setState('listening'), true);
  assert.equal(sm.getSnapshot().state, 'listening');
  assert.ok(sm.getSnapshot().sessionStartedAt !== null);

  assert.equal(sm.setState('speaking'), true);
  assert.equal(sm.getSnapshot().state, 'speaking');

  assert.equal(sm.setState('listening'), true);
  assert.equal(sm.getSnapshot().state, 'listening');

  assert.equal(sm.setState('disconnected'), true);
  assert.equal(sm.getSnapshot().state, 'disconnected');
  assert.equal(sm.getSnapshot().sessionStartedAt, null);
});

test('StateManager notifies subscribers and cleans up on unsubscribe', () => {
  const sm = new StateManager();
  const seenStates: string[] = [];
  const unsubscribe = sm.subscribe((snap) => {
    seenStates.push(snap.state);
  });

  sm.setState('connecting');
  sm.setState('listening');
  unsubscribe();
  sm.setState('disconnected');

  assert.deepEqual(seenStates, ['connecting', 'listening']);
});

test('StateManager manages tool notices, mute flags, and ambient mood updates', () => {
  const sm = new StateManager();
  sm.setAmbientMood('rose');
  assert.equal(sm.getSnapshot().ambientMood, 'rose');

  sm.setMuted(true);
  assert.equal(sm.getSnapshot().isMuted, true);

  const notice = sm.pushToolAction({
    toolName: 'openWebsite',
    title: 'Opened YouTube',
    subtitle: 'youtube.com',
    url: 'https://youtube.com/',
  });
  assert.equal(sm.getSnapshot().activeToolAction?.id, notice.id);
  assert.equal(sm.getSnapshot().recentActions.length, 1);

  sm.dismissToolAction(notice.id);
  assert.equal(sm.getSnapshot().activeToolAction, null);

  sm.resetSession('Connection dropped');
  assert.equal(sm.getSnapshot().state, 'disconnected');
  assert.equal(sm.getSnapshot().isMuted, false);
  assert.equal(sm.getSnapshot().error, 'Connection dropped');

  // Guardrail: raw WKWebView "The operation is insecure." must never leak into the UI banner
  sm.setError('The operation is insecure.');
  assert.doesNotMatch(sm.getSnapshot().error || '', /The operation is insecure\./i);
  assert.match(sm.getSnapshot().error || '', /System Settings → Privacy & Security → Microphone/);
  assert.match(sm.getSnapshot().error || '', /Check sidecar/);
});
