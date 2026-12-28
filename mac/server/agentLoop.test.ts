import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyActionSafety,
  MAX_AGENT_STEPS,
  runBoundedAgentLoop,
  type AgentPlannedAction,
  type UiSnapshot,
} from './agentLoop.ts';

test('runBoundedAgentLoop executes multi-step open -> focus -> hotkey -> type_text -> verify state change -> finish', async () => {
  let windowTitle = 'Desktop';
  let activeApp = 'Finder';
  const focusChecks: string[] = [];

  const planQueue: AgentPlannedAction[] = [
    { tool: 'hotkey', params: { keys: ['cmd', 'l'] }, thought: 'Focus address bar' },
    { tool: 'type_text', params: { text: 'youtube.com', press_enter: true }, thought: 'Navigate to YouTube' },
    { tool: 'finish', params: { summary: 'YouTube खोल दिया!' } },
  ];

  const res = await runBoundedAgentLoop(
    { goal: 'Open Chrome and go to YouTube', initialTarget: 'Chrome', initialKind: 'app' },
    {
      openTarget: async (_kind, target) => {
        activeApp = 'Google Chrome';
        windowTitle = 'New Tab';
        return { ok: true, displayName: 'Google Chrome', target };
      },
      waitForFocus: async (target) => {
        focusChecks.push(target);
        return { ok: true, focused: true, appName: activeApp };
      },
      inspectUi: async () =>
        ({
          ok: true,
          appName: activeApp,
          bundleId: activeApp === 'Google Chrome' ? 'com.google.Chrome' : 'com.apple.finder',
          windowTitle,
          elements: [],
        }) satisfies UiSnapshot,
      runUiAction: async (tool, params) => {
        if (tool === 'hotkey') {
          windowTitle = 'New Tab - Address Bar';
          return { ok: true, keys: params.keys };
        }
        if (tool === 'type_text') {
          windowTitle = 'YouTube';
          return { ok: true, text: params.text };
        }
        return { ok: true };
      },
      readPdf: async () => ({ ok: true, text: 'sample', charCount: 6 }),
      planNextStep: async () => planQueue.shift() || { tool: 'finish', params: { summary: 'Done' } },
    }
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 'completed');
  assert.equal(res.stepCount, 4);
  assert.equal(res.maxSteps, MAX_AGENT_STEPS);
  assert.ok(focusChecks.length >= 2);
  assert.equal(res.steps[0].stateChanged, true);
  assert.equal(res.steps[2].stateChanged, true);
});

test('runBoundedAgentLoop pauses on destructive actions (send/delete/submit/trade) and resumes after confirmation', async () => {
  assert.equal(classifyActionSafety('click_element', { label: 'Delete Item' }).tier, 'confirm');
  assert.equal(classifyActionSafety('click_element', { label: 'Send Email' }).tier, 'confirm');
  assert.equal(classifyActionSafety('click_element', { label: 'Buy Now' }).category, 'trade_payment');
  assert.equal(classifyActionSafety('type_text', { text: 'hello' }).tier, 'auto');

  let sendExecuted = false;
  const deps = {
    openTarget: async () => ({ ok: true, displayName: 'Mail' }),
    waitForFocus: async () => ({ ok: true, focused: true }),
    inspectUi: async () => ({ ok: true, appName: 'Mail', windowTitle: 'Draft' }),
    runUiAction: async (tool: string) => {
      if (tool === 'click_element') sendExecuted = true;
      return { ok: true, stateChanged: true };
    },
    readPdf: async () => ({ ok: true }),
    planNextStep: async () =>
      sendExecuted
        ? { tool: 'finish' as const, params: { summary: 'Email sent!' } }
        : { tool: 'click_element' as const, params: { label: 'Send Email' } },
  };

  // First pass pauses before destructive "Send Email"
  const paused = await runBoundedAgentLoop({ goal: 'Send the email draft' }, deps);
  assert.equal(paused.status, 'awaiting_confirmation');
  assert.equal(paused.pendingAction?.category, 'send');
  assert.equal(sendExecuted, false);
  assert.ok(paused.resumeState);

  // Resume with explicit confirmation executes the step and completes
  const resumed = await runBoundedAgentLoop(
    { goal: 'Send the email draft', resumeState: paused.resumeState, confirmed: true },
    deps
  );
  assert.equal(resumed.ok, true);
  assert.equal(resumed.status, 'completed');
  assert.equal(sendExecuted, true);
});

test('runBoundedAgentLoop returns structured failure with fallback when UI element is missing and enforces 6-step cap', async () => {
  const missingRes = await runBoundedAgentLoop(
    { goal: 'Click Compose' },
    {
      openTarget: async () => ({ ok: true }),
      waitForFocus: async () => ({ ok: true }),
      inspectUi: async () => ({ ok: true, appName: 'Mail', windowTitle: 'Inbox' }),
      runUiAction: async () => ({
        ok: false,
        errorCode: 'ELEMENT_NOT_FOUND',
        reason: 'UI element "Compose" was not found in Mail.',
        fallback: { kind: 'shortcut', keys: ['cmd', 'n'], suggestion: 'Use Cmd+N.' },
      }),
      readPdf: async () => ({ ok: true }),
      planNextStep: async () => ({ tool: 'click_element', params: { label: 'Compose' } }),
    }
  );
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.status, 'failed');
  assert.equal(missingRes.fallback?.kind, 'shortcut');
  assert.deepEqual(missingRes.fallback?.keys, ['cmd', 'n']);

  // Enforce max 6 steps even if caller passes maxSteps: 20
  const capped = await runBoundedAgentLoop(
    { goal: 'Keep checking', maxSteps: 20 },
    {
      openTarget: async () => ({ ok: true }),
      waitForFocus: async () => ({ ok: true }),
      inspectUi: async () => ({ ok: true, appName: 'Finder', windowTitle: 'Home' }),
      runUiAction: async () => ({ ok: true }),
      readPdf: async () => ({ ok: true }),
      planNextStep: async () => ({ tool: 'hotkey', params: { keys: ['tab'] } }),
    }
  );
  assert.equal(capped.status, 'max_steps_reached');
  assert.equal(capped.maxSteps, 6);
  assert.equal(capped.stepCount, 6);
});
