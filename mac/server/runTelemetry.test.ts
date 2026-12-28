import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { RunTelemetryManager, type RunStepEvent } from './runTelemetry.ts';

test('RunTelemetryManager emits run_step events, writes ~/.mayra/runs/<run_id>.jsonl, and supports cancel', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myraa_runs_'));
  const broadcasted: Array<Record<string, unknown>> = [];

  try {
    const mgr = new RunTelemetryManager({
      runsDir: tmpDir,
      broadcast: (evt) => broadcasted.push(evt),
    });

    const runId = mgr.createRunId('play_song');
    assert.match(runId, /^run_\d{8}_\d{6}_play_song_[0-9a-f]{6}$/);

    mgr.runStep(runId, 'intent', 'Play Kesariya on YouTube', 'ok');
    mgr.runStep(runId, 'resolve', 'Resolving via yt-dlp ytsearch1', 'running');
    mgr.runStep(runId, 'resolve', 'Found videoId BddP6PYo2gs', 'ok');
    mgr.runStep(runId, 'launch', 'Opening watch URL with autoplay=1', 'ok');
    mgr.runStep(runId, 'verify', 'Confirmed playback started', 'ok');
    mgr.runStep(runId, 'done', 'Playing Kesariya', 'ok');

    // Verify broadcast sequence
    assert.equal(broadcasted.length, 6);
    assert.deepEqual(
      broadcasted.map((e) => (e as unknown as RunStepEvent).phase),
      ['intent', 'resolve', 'resolve', 'launch', 'verify', 'done']
    );

    // Verify JSONL audit file on disk
    const logPath = path.join(tmpDir, `${runId}.jsonl`);
    assert.equal(fs.existsSync(logPath), true);
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 6);

    const trace = mgr.readRunTrace(runId);
    assert.equal(trace.ok, true);
    assert.equal(trace.steps.length, 6);
    assert.equal(trace.steps[0].tool, 'play_song');

    const summaries = mgr.listRuns(10);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].run_id, runId);
    assert.equal(summaries[0].stepCount, 6);

    // Cancel hook fires cleanly and logs cancelled step
    let hookFired = false;
    mgr.registerCancelHook(() => {
      hookFired = true;
    });
    mgr.cancelRun(runId, 'esc_key');
    assert.equal(hookFired, true);
    assert.equal(mgr.isCancelled(runId), true);

    const updatedTrace = mgr.readRunTrace(runId);
    assert.equal(updatedTrace.steps[updatedTrace.steps.length - 1].status, 'cancelled');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
