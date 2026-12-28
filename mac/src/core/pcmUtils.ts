export const INPUT_SAMPLE_RATE = 16000;
export const OUTPUT_SAMPLE_RATE = 24000;

/**
 * Downsamples (or resamples) a mono Float32Array buffer to 16kHz using linear interpolation.
 */
export function downsampleTo16kHz(
  samples: Float32Array,
  sourceSampleRate: number
): Float32Array {
  if (samples.length === 0 || sourceSampleRate <= 0) {
    return new Float32Array(0);
  }
  if (Math.round(sourceSampleRate) === INPUT_SAMPLE_RATE) {
    return samples;
  }

  const ratio = sourceSampleRate / INPUT_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.floor(samples.length / ratio));
  const result = new Float32Array(outputLength);

  for (let i = 0; i < outputLength; i++) {
    const srcIndex = i * ratio;
    const low = Math.floor(srcIndex);
    const high = Math.min(low + 1, samples.length - 1);
    const weight = srcIndex - low;
    result[i] = samples[low] * (1 - weight) + samples[high] * weight;
  }

  return result;
}

/**
 * Converts normalized Float32 PCM samples [-1, 1] into signed 16-bit PCM integers.
 */
export function float32ToPcm16(samples: Float32Array): Int16Array {
  const output = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    output[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return output;
}

/**
 * Converts signed 16-bit PCM integers into normalized Float32 samples [-1, 1].
 */
export function pcm16ToFloat32(pcm16: Int16Array): Float32Array {
  const output = new Float32Array(pcm16.length);
  for (let i = 0; i < pcm16.length; i++) {
    output[i] = pcm16[i] / 0x8000;
  }
  return output;
}

/**
 * Encodes a signed 16-bit little-endian PCM buffer to Base64 safely across large buffers.
 */
export function int16ToBase64(pcm16: Int16Array): string {
  const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
  if (typeof Buffer !== 'undefined' && typeof btoa === 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Decodes a Base64-encoded little-endian 16-bit PCM string into an Int16Array.
 */
export function base64ToInt16(base64: string): Int16Array {
  if (!base64) return new Int16Array(0);

  let bytes: Uint8Array;
  if (typeof Buffer !== 'undefined' && typeof atob === 'undefined') {
    const buf = Buffer.from(base64, 'base64');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
  }

  const evenByteLength = bytes.byteLength - (bytes.byteLength % 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, evenByteLength);
  const pcm16 = new Int16Array(evenByteLength / 2);
  for (let i = 0; i < pcm16.length; i++) {
    pcm16[i] = view.getInt16(i * 2, true);
  }
  return pcm16;
}

/**
 * Computes a smoothed 0..1 RMS energy level for voice visualization.
 */
export function computeRmsEnergy(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSquares += s * s;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  return Math.min(1, rms * 3.2);
}

/**
 * Formats seconds as MM:SS (or H:MM:SS) for tabular session and timer readouts.
 */
export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}
