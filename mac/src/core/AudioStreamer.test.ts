import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AudioStreamer,
  MicrophoneAccessError,
  checkSidecarMicStatus,
  classifyMicError,
  formatMacMicrophoneGuidance,
} from './AudioStreamer.ts';

test('checkSidecarMicStatus parses /api/mic/status from local sidecar', async () => {
  const mockFetch = async (input: RequestInfo | URL) => {
    assert.equal(String(input), 'http://127.0.0.1:8766/api/mic/status');
    return new Response(
      JSON.stringify({
        ok: true,
        reachable: true,
        has_input_device: true,
        input_devices: ['MacBook Air Microphone'],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  const status = await checkSidecarMicStatus('http://127.0.0.1:8766', mockFetch as typeof fetch);
  assert.equal(status.reachable, true);
  assert.equal(status.hasInputDevice, true);
  assert.deepEqual(status.inputDevices, ['MacBook Air Microphone']);
});

test('checkSidecarMicStatus falls back to /health when /api/mic/status returns 404', async () => {
  const mockFetch = async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/api/mic/status')) {
      return new Response('not found', { status: 404 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const status = await checkSidecarMicStatus('http://127.0.0.1:8766', mockFetch as typeof fetch);
  assert.equal(status.reachable, true);
  assert.equal(status.hasInputDevice, null);
});

test('formatMacMicrophoneGuidance surfaces macOS permission + sidecar check instead of generic browser error', () => {
  const msg = formatMacMicrophoneGuidance(
    'WKWEBVIEW_MIC_UNAVAILABLE',
    {
      reachable: true,
      hasInputDevice: true,
      inputDevices: ['MacBook Air Microphone'],
    },
    true
  );
  assert.match(msg, /System Settings → Privacy & Security → Microphone/);
  assert.match(msg, /NSMicrophoneUsageDescription/);
  assert.match(msg, /127\.0\.0\.1:8766/);
  assert.match(msg, /MacBook Air Microphone/);
  assert.doesNotMatch(msg, /not available in this browser/i);

  const offlineMsg = formatMacMicrophoneGuidance(
    'MIC_PERMISSION_DENIED',
    {
      reachable: false,
      hasInputDevice: null,
      inputDevices: [],
      error: 'Connection refused',
    },
    true
  );
  assert.match(offlineMsg, /npm run sidecar:dev/);
  assert.match(offlineMsg, /System Settings → Privacy & Security → Microphone/);
});

test('classifyMicError and AudioStreamer convert SecurityError / "The operation is insecure." into MicrophoneAccessError and probe sidecar', async () => {
  assert.equal(classifyMicError(new DOMException('The operation is insecure.', 'SecurityError')), 'WKWEBVIEW_SECURITY_ERROR');
  assert.equal(classifyMicError(new Error('The operation is insecure.')), 'WKWEBVIEW_SECURITY_ERROR');
  assert.equal(classifyMicError(new DOMException('Permission denied', 'NotAllowedError')), 'MIC_PERMISSION_DENIED');

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevFetch = globalThis.fetch;
  let probedUrl = '';

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15',
      mediaDevices: {
        getUserMedia: async () => {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      },
    },
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    probedUrl = String(input);
    if (probedUrl.endsWith('/api/mic/capture/start')) {
      return new Response(JSON.stringify({ ok: false, error: 'portaudio unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        ok: true,
        reachable: true,
        has_input_device: true,
        input_devices: ['MacBook Air Microphone'],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const streamer = new AudioStreamer();
    await assert.rejects(
      () => streamer.start({ onAudioChunk: () => {} }),
      (err: unknown) => {
        assert.ok(err instanceof MicrophoneAccessError);
        assert.equal(err.code, 'WKWEBVIEW_SECURITY_ERROR');
        assert.equal(err.sidecar.reachable, true);
        assert.doesNotMatch(err.message, /The operation is insecure\./i);
        assert.match(err.message, /127\.0\.0\.1:8766/);
        assert.match(err.message, /System Settings → Privacy & Security → Microphone/);
        return true;
      }
    );
    assert.equal(probedUrl, 'http://127.0.0.1:8766/api/mic/status');
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    globalThis.fetch = prevFetch;
  }
});

test('AudioStreamer falls back cleanly to native sidecar mic capture when WKWebView throws SecurityError', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevFetch = globalThis.fetch;
  const received: Array<{ pcm: string; energy: number }> = [];
  let stopped = false;

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15',
      mediaDevices: {
        getUserMedia: async () => {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      },
    },
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/mic/capture/start')) {
      return new Response(JSON.stringify({ ok: true, active: true, seq: 0 }), { status: 200 });
    }
    if (url.includes('/api/mic/capture/chunks')) {
      return new Response(
        JSON.stringify({
          ok: true,
          active: true,
          seq: 1,
          chunks: [{ seq: 1, pcm16: 'AAAA', energy: 0.42 }],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/api/mic/capture/stop')) {
      stopped = true;
      return new Response(JSON.stringify({ ok: true, stopped: true }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const streamer = new AudioStreamer();
  try {
    await streamer.start({
      onAudioChunk: (pcm, energy) => received.push({ pcm, energy }),
    });
    assert.equal(streamer.isUsingSidecarFallback(), true);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(received.length >= 1);
    assert.equal(received[0].pcm, 'AAAA');
    streamer.stop();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stopped, true);
  } finally {
    streamer.stop();
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    globalThis.fetch = prevFetch;
  }
});

test('AudioStreamer retries sidecar capture start during cold unpack on NotAllowedError in tauri://', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevFetch = globalThis.fetch;
  let startAttempts = 0;
  const received: string[] = [];

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { protocol: 'tauri:', hostname: 'localhost' } },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15',
      mediaDevices: {
        getUserMedia: async () => {
          throw new DOMException('Permission denied', 'NotAllowedError');
        },
      },
    },
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/mic/capture/start')) {
      startAttempts += 1;
      if (startAttempts === 1) {
        throw new TypeError('Failed to fetch');
      }
      return new Response(JSON.stringify({ ok: true, active: true, seq: 0 }), { status: 200 });
    }
    if (url.includes('/api/mic/capture/chunks')) {
      return new Response(
        JSON.stringify({
          ok: true,
          active: true,
          seq: 1,
          chunks: [{ seq: 1, pcm16: 'BBBB', energy: 0.3 }],
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const streamer = new AudioStreamer();
  try {
    await streamer.start({
      onAudioChunk: (pcm) => received.push(pcm),
    });
    assert.equal(startAttempts, 2);
    assert.equal(streamer.isUsingSidecarFallback(), true);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(received.includes('BBBB'));
  } finally {
    streamer.stop();
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    globalThis.fetch = prevFetch;
  }
});
