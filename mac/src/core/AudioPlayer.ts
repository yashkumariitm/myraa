import { base64ToInt16, OUTPUT_SAMPLE_RATE, pcm16ToFloat32 } from './pcmUtils';

export interface AudioPlayerCallbacks {
  onPlaybackStateChange?: (isPlaying: boolean) => void;
}

export class AudioPlayer {
  private audioContext: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private isPlaying = false;
  private isMuted = false;
  private callbacks: AudioPlayerCallbacks;
  private frequencyBuffer = new Uint8Array(64);

  constructor(callbacks: AudioPlayerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  /**
   * Initializes or resumes the 24kHz playback AudioContext (call within a user gesture).
   */
  async prepare(): Promise<void> {
    if (!this.audioContext) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({ sampleRate: OUTPUT_SAMPLE_RATE });
      const gain = ctx.createGain();
      gain.gain.value = this.isMuted ? 0 : 1;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;

      gain.connect(analyser);
      analyser.connect(ctx.destination);

      this.audioContext = ctx;
      this.gainNode = gain;
      this.analyser = analyser;
    }

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }
  }

  enqueuePcm16Base64(base64Pcm: string) {
    if (!this.audioContext || !this.gainNode) return;
    const pcm16 = base64ToInt16(base64Pcm);
    if (pcm16.length === 0) return;

    const float32 = pcm16ToFloat32(pcm16);
    const audioBuffer = this.audioContext.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE);
    audioBuffer.getChannelData(0).set(float32);

    const source = this.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode);

    const now = this.audioContext.currentTime;
    const scheduleTime = Math.max(now + 0.015, this.nextStartTime);
    this.nextStartTime = scheduleTime + audioBuffer.duration;

    this.activeSources.add(source);
    if (!this.isPlaying) {
      this.isPlaying = true;
      this.callbacks.onPlaybackStateChange?.(true);
    }

    source.onended = () => {
      source.disconnect();
      this.activeSources.delete(source);
      if (this.activeSources.size === 0 && this.isPlaying) {
        this.isPlaying = false;
        this.nextStartTime = 0;
        this.callbacks.onPlaybackStateChange?.(false);
      }
    };

    source.start(scheduleTime);
  }

  /**
   * Immediately halts all queued and active audio chunks (for natural user interruptions).
   */
  interrupt() {
    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped
      }
      source.disconnect();
    }
    this.activeSources.clear();
    this.nextStartTime = 0;

    if (this.isPlaying) {
      this.isPlaying = false;
      this.callbacks.onPlaybackStateChange?.(false);
    }
  }

  setMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.gainNode && this.audioContext) {
      this.gainNode.gain.setTargetAtTime(muted ? 0 : 1, this.audioContext.currentTime, 0.02);
    }
  }

  getOutputLevel(): number {
    if (!this.analyser || !this.isPlaying || this.isMuted) return 0;
    this.analyser.getByteFrequencyData(this.frequencyBuffer);
    let total = 0;
    const bins = Math.min(36, this.frequencyBuffer.length);
    for (let i = 0; i < bins; i++) {
      total += this.frequencyBuffer[i];
    }
    return Math.min(1, total / (bins * 165));
  }

  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser || !this.isPlaying || this.isMuted) {
      target.fill(0);
      return false;
    }
    this.analyser.getByteFrequencyData(target);
    return true;
  }

  /**
   * Plays a soft dual-harmonic chime when a voice countdown timer completes.
   */
  playTimerChime() {
    if (this.isMuted) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = this.audioContext ?? new AudioCtx();
      const now = ctx.currentTime;
      const freqs = [587.33, 880];
      freqs.forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + index * 0.14);
        gain.gain.setValueAtTime(0.0001, now + index * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.14, now + index * 0.14 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.14 + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + index * 0.14);
        osc.stop(now + index * 0.14 + 0.6);
      });
    } catch {
      // Ignore autoplay restrictions for ambient chime
    }
  }

  dispose() {
    this.interrupt();
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }
}
