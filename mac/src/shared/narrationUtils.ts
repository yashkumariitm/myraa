/**
 * Shared narration chunking (~400-600 chars), WAV header encoding for <audio> elements,
 * and acoustic/phonetic viseme estimation for 3D avatar lip-sync.
 */

export type AvatarViseme =
  | 'sil'
  | 'PP'
  | 'FF'
  | 'TH'
  | 'DD'
  | 'kk'
  | 'CH'
  | 'SS'
  | 'nn'
  | 'RR'
  | 'aa'
  | 'E'
  | 'I'
  | 'O'
  | 'U';

export interface AvatarStatePayload {
  state: 'idle' | 'listening' | 'speaking';
  viseme?: AvatarViseme;
  text: string;
  mouthOpen?: number;
  chunkIndex?: number;
  totalChunks?: number;
}

export function cleanTextForSpeech(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#~]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitOversizedSentence(sentence: string, maxChars: number): string[] {
  const pieces: string[] = [];
  let remaining = sentence.trim();
  const half = Math.floor(maxChars * 0.5);

  while (remaining.length > maxChars) {
    const windowStr = remaining.slice(0, maxChars);
    let splitIdx = -1;

    // Prefer clause boundaries (; , : — –) in the second half of the window
    const clauseRegex = /[;,:—–]\s+/g;
    let match: RegExpExecArray | null;
    while ((match = clauseRegex.exec(windowStr)) !== null) {
      const endPos = match.index + match[0].length;
      if (endPos >= half) {
        splitIdx = endPos;
      }
    }

    if (splitIdx <= 0) {
      splitIdx = windowStr.lastIndexOf(' ');
      if (splitIdx < half) {
        splitIdx = windowStr.lastIndexOf(' ') > 0 ? windowStr.lastIndexOf(' ') : maxChars;
      }
    }

    pieces.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining) {
    pieces.push(remaining);
  }
  return pieces;
}

/**
 * Splits prose (English & Hindi Devanagari) into ~400-600 character spoken chunks
 * aligned on natural sentence boundaries so TTS starts quickly and never lags.
 */
export function chunkTextForNarration(
  rawText: string,
  minChars = 400,
  maxChars = 600
): string[] {
  const cleaned = cleanTextForSpeech(rawText);
  if (!cleaned) return [];

  const safeMax = Math.max(120, Math.floor(maxChars));
  const safeMin = Math.max(80, Math.min(Math.floor(minChars), safeMax - 40));

  const rawSentences = cleaned.split(/(?<=[.!?।॥])\s+/);
  const sentences: string[] = [];
  for (const seg of rawSentences) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    if (trimmed.length > safeMax) {
      sentences.push(...splitOversizedSentence(trimmed, safeMax));
    } else {
      sentences.push(trimmed);
    }
  }

  const chunks: string[] = [];
  let current = '';
  const flushThreshold = safeMin + Math.floor((safeMax - safeMin) * 0.6);

  for (const sentence of sentences) {
    if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= safeMax) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      current = sentence;
    }

    if (current.length >= flushThreshold) {
      chunks.push(current);
      current = '';
    }
  }

  if (current) {
    if (
      chunks.length > 0 &&
      current.length < 120 &&
      chunks[chunks.length - 1].length + 1 + current.length <= safeMax
    ) {
      chunks[chunks.length - 1] = `${chunks[chunks.length - 1]} ${current}`;
    } else {
      chunks.push(current);
    }
  }

  return chunks;
}

/**
 * Wraps raw signed 16-bit little-endian mono PCM bytes in a 44-byte RIFF WAV header
 * so any HTML <audio> element can play streaming TTS chunks natively.
 */
export function pcm16BytesToWavBytes(pcmBytes: Uint8Array, sampleRate = 24000): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataLength = pcmBytes.byteLength;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (Linear PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataLength, true);

  const out = new Uint8Array(buffer);
  out.set(pcmBytes, 44);
  return out;
}

/**
 * Maps a character/grapheme (Latin or Devanagari Hindi) to an OVR/VRM 3D avatar viseme
 * to blend with real-time FFT formant analysis during speech.
 */
export function textCharToViseme(ch: string): AvatarViseme {
  const c = ch.toLowerCase();
  if (!c || /\s|[.,!?;:।॥—–-]/.test(c)) return 'sil';

  // Bilabials (p, b, m / प फ ब भ म)
  if (/[pbmपफबभम]/.test(c)) return 'PP';
  // Labiodentals (f, v, w / व फ़)
  if (/[fvव]/.test(c)) return 'FF';
  // Dentals (th / त थ द ध)
  if (/[तथदध]/.test(c)) return 'TH';
  // Alveolar stops (t, d / ट ठ ड ढ)
  if (/[tdटठडढ]/.test(c)) return 'DD';
  // Velars (k, g, q / क ख ग घ)
  if (/[kgqcकखगघ]/.test(c)) return 'kk';
  // Postalveolar affricates (j, ch / च छ ज झ श ष)
  if (/[jचछजझशष]/.test(c)) return 'CH';
  // Sibilants (s, z / स ज़)
  if (/[szxस]/.test(c)) return 'SS';
  // Nasals / laterals (n, l / न ण ल अं)
  if (/[nlनणल]/.test(c)) return 'nn';
  // Rhotics (r / र ड़)
  if (/[rरड़]/.test(c)) return 'RR';
  // Rounded back vowels (o, au / ओ औ ो ौ)
  if (/[oओऔोौ]/.test(c)) return 'O';
  // Close rounded vowels (u / उ ऊ ु ू)
  if (/[uwउऊुू]/.test(c)) return 'U';
  // Front close vowels (i, y / इ ई ि ी य)
  if (/[iyइईिीय]/.test(c)) return 'I';
  // Mid front vowels (e / ए ऐ े ै)
  if (/[eएऐेै]/.test(c)) return 'E';
  // Open vowels (a / अ आ ा ह)
  if (/[aअआाह]/.test(c)) return 'aa';

  return 'aa';
}

/**
 * Estimates real-time 3D avatar viseme + jaw openness [0..1] from Web Audio FFT frequency bins
 * blended with optional active text cursor character.
 */
export function computeVisemeFromFrequencyBins(
  freqBins: Uint8Array,
  textHintChar?: string
): { viseme: AvatarViseme; mouthOpen: number } {
  if (!freqBins || freqBins.length === 0) {
    return { viseme: 'sil', mouthOpen: 0 };
  }

  const len = freqBins.length;
  const bandAvg = (startFrac: number, endFrac: number): number => {
    const start = Math.max(0, Math.floor(len * startFrac));
    const end = Math.max(start + 1, Math.min(len, Math.ceil(len * endFrac)));
    let sum = 0;
    for (let i = start; i < end; i++) sum += freqBins[i];
    return sum / ((end - start) * 255);
  };

  // Approximate speech bands for 24kHz AudioContext (Nyquist 12kHz)
  const lowBand = bandAvg(0.02, 0.10); // ~240 - 1200 Hz (F1 jaw openness / voiced energy)
  const midBand = bandAvg(0.10, 0.26); // ~1200 - 3100 Hz (F2 front/back vowel shaping)
  const highBand = bandAvg(0.28, 0.65); // ~3300 - 7800 Hz (fricatives / sibilants SS, FF, CH)

  const energy = lowBand * 0.52 + midBand * 0.34 + highBand * 0.14;
  if (energy < 0.045) {
    return { viseme: 'sil', mouthOpen: 0 };
  }

  const mouthOpen = Math.min(1, Math.max(0.08, lowBand * 1.45 + midBand * 0.35));

  // Strong high-frequency sibilance / fricative
  if (highBand > 0.22 && highBand > lowBand * 0.85) {
    const hint = textHintChar ? textCharToViseme(textHintChar) : 'SS';
    if (hint === 'FF' || hint === 'CH' || hint === 'TH') {
      return { viseme: hint, mouthOpen: Math.min(0.42, mouthOpen) };
    }
    return { viseme: 'SS', mouthOpen: Math.min(0.36, mouthOpen) };
  }

  // Brief plosive/nasal closure dip
  if (energy < 0.11) {
    const hint = textHintChar ? textCharToViseme(textHintChar) : 'PP';
    if (hint === 'PP' || hint === 'DD' || hint === 'kk' || hint === 'nn') {
      return { viseme: hint, mouthOpen: Math.min(0.24, mouthOpen) };
    }
    return { viseme: 'PP', mouthOpen: 0.12 };
  }

  // Vowel formant classification blended with phonetic hint
  if (textHintChar) {
    const hint = textCharToViseme(textHintChar);
    if (hint !== 'sil' && hint !== 'PP') {
      return { viseme: hint, mouthOpen };
    }
  }

  if (lowBand > 0.38 && midBand < lowBand * 0.62) {
    return { viseme: mouthOpen > 0.55 ? 'O' : 'U', mouthOpen };
  }
  if (midBand > lowBand * 0.88) {
    return { viseme: mouthOpen > 0.45 ? 'E' : 'I', mouthOpen };
  }
  return { viseme: 'aa', mouthOpen };
}
