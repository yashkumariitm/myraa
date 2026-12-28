import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkTextForNarration,
  computeVisemeFromFrequencyBins,
  pcm16BytesToWavBytes,
  textCharToViseme,
} from './narrationUtils';

test('chunkTextForNarration splits Hindi and English prose into ~400-600 char chunks', () => {
  const sample = (
    'यह दस्तावेज़ आपके प्रोजेक्ट के मुख्य लक्ष्यों और अगली तिमाही की योजना को विस्तार से समझाता है। ' +
    'इसमें बजट, टाइमलाइन और टीम की ज़िम्मेदारियों के बारे में साफ़ निर्देश दिए गए हैं ताकि कोई देरी न हो। ' +
    'The second section highlights product milestones, customer growth metrics, and macOS desktop integration goals. '
  ).repeat(5);

  const chunks = chunkTextForNarration(sample, 400, 600);
  assert.ok(chunks.length >= 2);
  for (let i = 0; i < chunks.length - 1; i++) {
    assert.ok(chunks[i].length >= 300, `Chunk ${i} too short: ${chunks[i].length}`);
    assert.ok(chunks[i].length <= 600, `Chunk ${i} exceeded 600 chars: ${chunks[i].length}`);
  }
  assert.ok(chunks[chunks.length - 1].length <= 600);
});

test('pcm16BytesToWavBytes writes valid 44-byte RIFF WAVE header', () => {
  const pcm = new Uint8Array([0x00, 0x10, 0xff, 0xef]);
  const wav = pcm16BytesToWavBytes(pcm, 24000);
  assert.equal(wav.byteLength, 48);
  const magic = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
  const format = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
  assert.equal(magic, 'RIFF');
  assert.equal(format, 'WAVE');
  assert.equal(wav[44], 0x00);
  assert.equal(wav[45], 0x10);
});

test('computeVisemeFromFrequencyBins and textCharToViseme classify silence, vowels, and sibilants', () => {
  const silent = new Uint8Array(64);
  assert.deepEqual(computeVisemeFromFrequencyBins(silent), { viseme: 'sil', mouthOpen: 0 });

  const vowelBins = new Uint8Array(64);
  for (let i = 1; i < 8; i++) vowelBins[i] = 210;
  const vowelRes = computeVisemeFromFrequencyBins(vowelBins, 'आ');
  assert.equal(vowelRes.viseme, 'aa');
  assert.ok(vowelRes.mouthOpen > 0.3);

  assert.equal(textCharToViseme('म'), 'PP');
  assert.equal(textCharToViseme('स'), 'SS');
  assert.equal(textCharToViseme('ओ'), 'O');
});
