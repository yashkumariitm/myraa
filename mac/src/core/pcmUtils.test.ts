import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base64ToInt16,
  computeRmsEnergy,
  downsampleTo16kHz,
  float32ToPcm16,
  formatDuration,
  INPUT_SAMPLE_RATE,
  int16ToBase64,
  pcm16ToFloat32,
} from './pcmUtils';

test('float32ToPcm16 clamps out-of-range samples and round-trips accurately', () => {
  const input = new Float32Array([-1.5, -1, -0.5, 0, 0.5, 1, 2.0]);
  const pcm16 = float32ToPcm16(input);
  assert.equal(pcm16[0], -32768);
  assert.equal(pcm16[1], -32768);
  assert.equal(pcm16[3], 0);
  assert.equal(pcm16[5], 32767);
  assert.equal(pcm16[6], 32767);

  const restored = pcm16ToFloat32(pcm16);
  assert.ok(Math.abs(restored[2] - -0.5) < 0.001);
  assert.ok(Math.abs(restored[4] - 0.5) < 0.001);
});

test('int16ToBase64 and base64ToInt16 preserve signed little-endian PCM16 samples', () => {
  const original = new Int16Array([-32768, -12345, -1, 0, 1, 12345, 32767]);
  const encoded = int16ToBase64(original);
  const decoded = base64ToInt16(encoded);
  assert.deepEqual(Array.from(decoded), Array.from(original));
});

test('downsampleTo16kHz passes through 16kHz and downsamples 48kHz to 1/3 length', () => {
  const passthrough = new Float32Array([0.1, 0.2, 0.3, 0.4]);
  const same = downsampleTo16kHz(passthrough, INPUT_SAMPLE_RATE);
  assert.equal(same, passthrough);

  const at48k = new Float32Array(480);
  for (let i = 0; i < at48k.length; i++) {
    at48k[i] = Math.sin((i / 480) * Math.PI * 2);
  }
  const downsampled = downsampleTo16kHz(at48k, 48000);
  assert.equal(downsampled.length, 160);
  assert.ok(Math.abs(downsampled[0] - at48k[0]) < 0.001);
});

test('computeRmsEnergy returns 0 for silence and bounded <= 1 for loud signals', () => {
  assert.equal(computeRmsEnergy(new Float32Array(128)), 0);
  const loud = new Float32Array(128).fill(0.95);
  assert.equal(computeRmsEnergy(loud), 1);
  const quiet = new Float32Array(128).fill(0.1);
  const energy = computeRmsEnergy(quiet);
  assert.ok(energy > 0.25 && energy < 0.4);
});

test('formatDuration formats MM:SS and H:MM:SS cleanly', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(9), '00:09');
  assert.equal(formatDuration(75), '01:15');
  assert.equal(formatDuration(3665), '1:01:05');
});
