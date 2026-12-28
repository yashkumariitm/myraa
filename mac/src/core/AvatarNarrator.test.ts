import test from 'node:test';
import assert from 'node:assert/strict';
import { AvatarNarrator } from './AvatarNarrator';
import type { AvatarStatePayload } from '../shared/narrationUtils';

test('AvatarNarrator chunks long text, drives avatar viseme states, and supports mid-sentence stop()', async () => {
  const observedStates: AvatarStatePayload[] = [];
  let serverStopCalledWith: string | null = null;

  // Simulate pre-existing Electron/3D overlay window.avatarAPI
  const g = globalThis as unknown as { window?: Record<string, unknown> };
  const prevWindow = g.window;
  g.window = {
    avatarAPI: {
      setState: (payload: AvatarStatePayload) => {
        observedStates.push(payload);
      },
    },
  };

  try {
    let narratorRef: AvatarNarrator | null = null;

    const narrator = new AvatarNarrator({
      fetchTtsChunk: async (_text, _voice, _id) => ({
        ok: true,
        mimeType: 'audio/wav',
        audioBase64: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=',
      }),
      notifyServerStop: async (id) => {
        serverStopCalledWith = id;
      },
      playChunkAudio: async (_b64, _mime, chunkText, chunkIndex, totalChunks, signal) => {
        g.window &&
          (g.window.avatarAPI as { setState: (p: AvatarStatePayload) => void }).setState({
            state: 'speaking',
            viseme: 'aa',
            text: chunkText,
            chunkIndex,
            totalChunks,
          });
        // Cancel mid-sentence during chunk 0!
        if (chunkIndex === 0) {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
            narratorRef?.stop();
          });
        }
      },
    });
    narratorRef = narrator;

    const longScript = (
      'यह पहला पैराग्राफ़ है जिसे मायरा अपनी नैचुरल आवाज़ में पढ़कर सुना रही है। ' +
      'इसमें लिप-सिंक और ऑडियो चंक्स को स्मूद रखने के लिए टेक्स्ट को छोटे हिस्सों में बाँटा गया है। '
    ).repeat(8);

    const result = await narrator.speakWithAvatar(longScript, { title: 'Test PDF' });
    assert.equal(result.ok, true);
    assert.equal(result.interrupted, true);
    assert.ok(result.totalChunks >= 2);
    assert.equal(result.chunksSpoken, 0);
    assert.equal(serverStopCalledWith, result.narrationId);

    // Must have emitted speaking viseme first, then reset to idle + 'sil' upon stop()
    assert.ok(observedStates.some((s) => s.state === 'speaking' && s.viseme === 'aa'));
    const lastState = observedStates[observedStates.length - 1];
    assert.equal(lastState.state, 'idle');
    assert.equal(lastState.viseme, 'sil');
  } finally {
    g.window = prevWindow;
  }
});
