import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { RunTelemetryManager } from './runTelemetry.ts';
import { UserProfileStore } from './userProfile.ts';
import { WorkflowManager } from './workflows.ts';

test('UserProfileStore persists profile and resolves template tokens', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa_profile_'));
  try {
    const store = new UserProfileStore(path.join(tmpDir, 'user_profile.json'));
    const initial = store.loadProfile();
    assert.ok(initial.default_browser);
    assert.ok(initial.key_folders.downloads);

    const updated = store.saveProfile({
      default_browser: 'Brave Browser',
      default_music_app: 'spotify',
      default_code_editor: 'Visual Studio Code',
      ai_desktop_apps: { claude: 'Claude', gemini: 'https://gemini.google.com' },
    });
    assert.equal(updated.default_browser, 'Brave Browser');
    assert.equal(store.resolveTemplateValue('{{browser}}'), 'Brave Browser');
    assert.equal(store.resolveTemplateValue('{{claude}}'), 'Claude');
    assert.equal(store.resolveTemplateValue('{{downloads}}'), '~/Downloads');
    assert.ok(store.formatPromptContext().includes('Brave Browser'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WorkflowManager saves, runs with ProcessTracer telemetry, pauses on sensitive steps, and supports Esc cancel', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa_wf_'));
  const runsDir = path.join(tmpDir, 'runs');
  const wfDir = path.join(tmpDir, 'workflows');

  try {
    const profileStore = new UserProfileStore(path.join(tmpDir, 'user_profile.json'));
    profileStore.saveProfile({
      default_browser: 'Brave Browser',
      default_music_app: 'spotify',
      default_code_editor: 'Visual Studio Code',
    });

    const telemetry = new RunTelemetryManager({ runsDir });
    const manager = new WorkflowManager({ workflowsDir: wfDir, profileStore, seedDefaults: true });

    // Starter workflows seeded automatically
    const starters = manager.listWorkflows();
    assert.ok(starters.some((w) => w.slug === 'study_setup'));
    assert.ok(starters.some((w) => w.slug === 'edit_mode'));
    assert.ok(starters.some((w) => w.slug === 'trading_setup'));

    // Save custom workflow containing a destructive send step
    const saved = manager.saveWorkflow(
      'Morning Brief',
      [
        { tool: 'open_app', params: { target: '{{browser}}' }, label: 'Open Browser' },
        { tool: 'click_element', params: { label: 'Send Message' }, label: 'Send check-in' },
      ],
      'Open browser and send morning message'
    );
    assert.equal(saved.ok, true);

    const executed: Array<{ tool: string; params: Record<string, unknown> }> = [];
    const paused = await manager.runWorkflow('Morning Brief', {
      telemetry,
      executeStep: async (tool, params) => {
        executed.push({ tool, params });
        return { ok: true };
      },
    });

    assert.equal(paused.status, 'awaiting_confirmation');
    assert.equal(executed.length, 1);
    assert.equal(executed[0].params.target, 'Brave Browser'); // profile template resolved!
    assert.equal(paused.pendingAction?.category, 'send');

    // Resume after explicit confirmation completes remaining step and logs JSONL trace
    const resumed = await manager.runWorkflow('Morning Brief', {
      telemetry,
      resumeState: paused.resumeState,
      confirmed: true,
      executeStep: async (tool, params) => {
        executed.push({ tool, params });
        return { ok: true };
      },
    });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.status, 'completed');
    assert.equal(executed.length, 2);

    const trace = telemetry.readRunTrace(resumed.run_id);
    assert.equal(trace.ok, true);
    assert.ok(trace.steps.some((s) => s.phase === 'intent'));
    assert.ok(trace.steps.some((s) => s.phase === 'resolve'));
    assert.ok(trace.steps.some((s) => s.phase === 'done'));

    // Cancel before running -> instantly stops on Esc kill switch
    const runId = telemetry.createRunId('workflow');
    telemetry.cancelRun(runId, 'esc_key');
    const cancelled = await manager.runWorkflow('study_setup', {
      telemetry,
      resumeState: {
        workflowSlug: 'study_setup',
        workflowName: 'Study Setup',
        runId,
        nextStepIndex: 0,
        completedSteps: [],
      },
      executeStep: async () => ({ ok: true }),
    });
    assert.equal(cancelled.status, 'cancelled');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
