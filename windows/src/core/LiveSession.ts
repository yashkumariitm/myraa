import type { ConversationMode, VoiceOptionId } from '../shared/myraaConfig';
import { AudioPlayer } from './AudioPlayer';
import {
  AudioStreamer,
  MicrophoneAccessError,
  checkSidecarMicStatus,
  classifyMicError,
  formatMacMicrophoneGuidance,
} from './AudioStreamer';
import type { AvatarNarrator } from './AvatarNarrator';
import { mayraVoiceBus } from './MayraVoiceBus';
import { PresenceEngine } from './PresenceEngine';
import { StateManager } from './StateManager';
import { ToolManager, type IncomingToolCall } from './ToolManager';

interface ServerReadyMessage {
  type: 'ready';
  voice: string;
  model: string;
  mode: ConversationMode;
}

interface ServerAudioMessage {
  type: 'audio';
  data: string;
}

interface ServerInterruptedMessage {
  type: 'interrupted';
}

interface ServerTurnCompleteMessage {
  type: 'turn_complete';
}

interface ServerToolCallMessage {
  type: 'tool_call';
  functionCalls: IncomingToolCall[];
}

interface ServerToolCancelMessage {
  type: 'tool_call_cancellation';
  ids: string[];
}

interface ServerErrorMessage {
  type: 'error';
  code?: string;
  message: string;
}

interface ServerClosedMessage {
  type: 'closed';
}

interface ServerReconnectingMessage {
  type: 'reconnecting';
  attempt?: number;
  reason?: string;
}

type ServerMessage =
  | ServerReadyMessage
  | ServerAudioMessage
  | ServerInterruptedMessage
  | ServerTurnCompleteMessage
  | ServerToolCallMessage
  | ServerToolCancelMessage
  | ServerErrorMessage
  | ServerClosedMessage
  | ServerReconnectingMessage;

export interface VisualizerMetrics {
  inputLevel: number;
  outputLevel: number;
  dominantLevel: number;
}

export class LiveSession {
  readonly stateManager: StateManager;
  readonly toolManager: ToolManager;
  readonly presenceEngine: PresenceEngine;
  private avatarNarrator?: AvatarNarrator;
  private audioStreamer: AudioStreamer;
  private audioPlayer: AudioPlayer;
  private ws: WebSocket | null = null;
  private heartbeatInterval: number | null = null;
  private presenceInterval: number | null = null;
  private cancelledToolIds = new Set<string>();
  private manualDisconnect = false;
  private liveUtteranceId: string | null = null;

  constructor(
    stateManager: StateManager,
    toolManager: ToolManager,
    avatarNarrator?: AvatarNarrator
  ) {
    this.stateManager = stateManager;
    this.toolManager = toolManager;
    this.avatarNarrator = avatarNarrator;
    this.presenceEngine = new PresenceEngine(stateManager.getSnapshot().conversationMode);

    this.toolManager.setStayQuietListener((seconds) => {
      this.presenceEngine.onStayQuiet(seconds, Date.now());
    });

    this.audioStreamer = new AudioStreamer();
    this.audioPlayer = new AudioPlayer({
      onPlaybackStateChange: (isPlaying) => {
        const now = Date.now();
        this.presenceEngine.onAssistantSpeakingChange(isPlaying, now);
        const current = this.stateManager.getSnapshot().state;
        if (current === 'disconnected' || current === 'connecting') return;
        this.stateManager.setState(isPlaying ? 'speaking' : 'listening');
      },
    });

    // Register 'live' channel on MayraVoiceBus so Focus Guard / TTS / narrator cleanly preempts Live PCM
    mayraVoiceBus.registerStopper('live', (nextOwner) => {
      if (nextOwner === 'live') return;
      this.liveUtteranceId = null;
      this.audioPlayer.interrupt();
      if (this.stateManager.getSnapshot().state === 'speaking') {
        this.stateManager.setState('listening');
      }
    });
  }

  setConversationMode(mode: ConversationMode) {
    this.stateManager.setConversationMode(mode);
    this.presenceEngine.setMode(mode, Date.now());
  }

  async connect(voiceOverride?: VoiceOptionId): Promise<void> {
    const currentState = this.stateManager.getSnapshot().state;
    if (currentState !== 'disconnected') return;

    this.manualDisconnect = false;
    this.cancelledToolIds.clear();
    this.stateManager.setError(null);
    this.stateManager.setState('connecting');

    const snapshot = this.stateManager.getSnapshot();
    const voice = voiceOverride ?? snapshot.voice;
    const mode = snapshot.conversationMode;
    this.presenceEngine.setMode(mode, Date.now());

    const streamerCallbacks = {
      onAudioChunk: (base64Pcm16: string, energy: number) => {
        const now = Date.now();
        this.presenceEngine.onMicEnergy(energy, now);
        if (energy >= 0.085 && this.stateManager.getSnapshot().quietUntil !== null) {
          this.stateManager.clearQuietHold();
        }
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'audio', data: base64Pcm16 }));
        }
      },
    };

    try {
      await this.audioPlayer.prepare();
    } catch {
      // Do not block native sidecar mic capture if WKWebView AudioContext throws on gesture init
    }

    try {
      await this.audioStreamer.start(streamerCallbacks);
      if (this.audioStreamer.isUsingSidecarFallback()) {
        this.stateManager.pushToolAction({
          toolName: 'native_mic',
          title: 'Native Mic Active',
          subtitle: 'Streaming 16kHz PCM16 via sidecar (127.0.0.1:8766)',
        });
      }
    } catch (err) {
      const code = classifyMicError(err);
      if (
        code === 'WKWEBVIEW_SECURITY_ERROR' ||
        code === 'WKWEBVIEW_MIC_UNAVAILABLE' ||
        code === 'MIC_PERMISSION_DENIED'
      ) {
        const fallbackOk = await this.audioStreamer.startSidecarFallback(streamerCallbacks);
        if (fallbackOk) {
          this.stateManager.pushToolAction({
            toolName: 'native_mic',
            title: 'Native Mic Active',
            subtitle: 'Streaming 16kHz PCM16 via sidecar (127.0.0.1:8766)',
          });
        } else {
          this.cleanupResources();
          const sidecar = await checkSidecarMicStatus();
          this.stateManager.resetSession(formatMacMicrophoneGuidance(code, sidecar));
          return;
        }
      } else {
        this.cleanupResources();
        const message = this.formatMicrophoneError(err);
        this.stateManager.resetSession(message);
        return;
      }
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const isTauriOrigin =
      window.location.protocol === 'tauri:' ||
      window.location.protocol === 'file:' ||
      window.location.hostname === 'tauri.localhost' ||
      !window.location.host;
    const wsUrl = isTauriOrigin
      ? `ws://127.0.0.1:3001/live?voice=${encodeURIComponent(voice)}&mode=${encodeURIComponent(mode)}`
      : `${protocol}//${window.location.host}/live?voice=${encodeURIComponent(voice)}&mode=${encodeURIComponent(mode)}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.startHeartbeat();
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as ServerMessage;
          this.handleServerMessage(message);
        } catch {
          // Ignore malformed server packets
        }
      };

      ws.onerror = () => {
        if (!this.manualDisconnect) {
          this.cleanupResources();
          this.stateManager.resetSession(
            'Could not reach the Myraa voice bridge. Check your connection and try again.'
          );
        }
      };

      ws.onclose = () => {
        if (!this.manualDisconnect && this.stateManager.getSnapshot().state !== 'disconnected') {
          const existingError = this.stateManager.getSnapshot().error;
          this.cleanupResources();
          this.stateManager.resetSession(
            existingError || 'Voice session ended. Tap to reconnect with Myraa.'
          );
        }
      };
    } catch (err) {
      this.cleanupResources();
      const raw = err instanceof Error ? err.message : String(err || '');
      if (/operation is insecure|securityerror/i.test(raw)) {
        this.stateManager.resetSession(
          `Voice bridge WebSocket (${wsUrl}) was blocked by WKWebView CSP. Ensure ws://127.0.0.1:3001 is allowed in tauri.conf.json and server.ts is running on port 3001.`
        );
      } else {
        this.stateManager.resetSession(
          raw || 'Unable to connect to the Myraa voice bridge on port 3001.'
        );
      }
    }
  }

  disconnect() {
    this.manualDisconnect = true;
    this.cleanupResources();
    this.stateManager.resetSession(null);
  }

  toggleMute(): boolean {
    const nextMuted = !this.stateManager.getSnapshot().isMuted;
    this.audioStreamer.setMuted(nextMuted);
    this.stateManager.setMuted(nextMuted);
    this.presenceEngine.onMutedChange(nextMuted, Date.now());
    return nextMuted;
  }

  toggleSpeakerMute(): boolean {
    const nextSpeakerMuted = !this.stateManager.getSnapshot().isSpeakerMuted;
    this.audioPlayer.setMuted(nextSpeakerMuted);
    this.avatarNarrator?.setMuted(nextSpeakerMuted);
    this.stateManager.setSpeakerMuted(nextSpeakerMuted);
    return nextSpeakerMuted;
  }

  interruptSpeaking() {
    this.liveUtteranceId = null;
    mayraVoiceBus.stopAll();
    this.audioPlayer.interrupt();
    this.avatarNarrator?.stop();
    this.presenceEngine.onUserSpoke(Date.now());
    if (this.stateManager.getSnapshot().state === 'speaking') {
      this.stateManager.setState('listening');
    }
  }

  playTimerChime() {
    this.audioPlayer.playTimerChime();
  }

  getVisualizerMetrics(): VisualizerMetrics {
    const inputLevel = this.audioStreamer.getInputLevel();
    const outputLevel = this.audioPlayer.getOutputLevel();
    const state = this.stateManager.getSnapshot().state;
    const dominantLevel =
      state === 'speaking' ? Math.max(outputLevel, inputLevel * 0.35) : inputLevel;
    return { inputLevel, outputLevel, dominantLevel };
  }

  fillFrequencyBins(target: Uint8Array<ArrayBuffer>): boolean {
    const state = this.stateManager.getSnapshot().state;
    if (state === 'speaking') {
      const ok = this.audioPlayer.getFrequencyData(target);
      this.avatarNarrator?.syncFromLiveVoiceBins(target, ok);
      return ok;
    }
    this.avatarNarrator?.syncFromLiveVoiceBins(target, false);
    if (state === 'listening') {
      return this.audioStreamer.getFrequencyData(target);
    }
    target.fill(0);
    return false;
  }

  private async handleServerMessage(message: ServerMessage) {
    switch (message.type) {
      case 'ready': {
        if (this.stateManager.getSnapshot().state === 'connecting') {
          this.stateManager.setState('listening');
        }
        this.presenceEngine.onSessionReady(Date.now());
        this.startPresenceLoop();
        break;
      }
      case 'audio': {
        const state = this.stateManager.getSnapshot().state;
        if (state === 'connecting') {
          this.stateManager.setState('listening');
        }
        if (!this.liveUtteranceId || !mayraVoiceBus.isActive('live', this.liveUtteranceId)) {
          const lease = mayraVoiceBus.claim('live');
          this.liveUtteranceId = lease.utteranceId;
        }
        this.audioPlayer.enqueuePcm16Base64(message.data);
        break;
      }
      case 'interrupted': {
        this.liveUtteranceId = null;
        mayraVoiceBus.stopAll(false);
        this.audioPlayer.interrupt();
        this.avatarNarrator?.stop();
        this.presenceEngine.onUserSpoke(Date.now());
        if (this.stateManager.getSnapshot().state === 'speaking') {
          this.stateManager.setState('listening');
        }
        break;
      }
      case 'turn_complete': {
        if (this.liveUtteranceId) {
          mayraVoiceBus.release('live', this.liveUtteranceId);
          this.liveUtteranceId = null;
        }
        break;
      }
      case 'tool_call_cancellation': {
        for (const id of message.ids) {
          this.cancelledToolIds.add(id);
        }
        break;
      }
      case 'tool_call': {
        const responses = await this.toolManager.executeBatch(message.functionCalls);
        const validResponses = responses.filter(
          (res) => !res.id || !this.cancelledToolIds.has(res.id)
        );
        if (validResponses.length > 0 && this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(
            JSON.stringify({
              type: 'tool_response',
              functionResponses: validResponses,
            })
          );
        }
        break;
      }
      case 'reconnecting': {
        this.stateManager.pushToolAction({
          toolName: 'live_session',
          title: 'Refreshing voice link…',
          subtitle: 'Keeping Myraa connected seamlessly',
        });
        break;
      }
      case 'error': {
        this.manualDisconnect = true;
        this.cleanupResources();
        // Server voice errors are plain strings — NEVER route them through formatMicrophoneError()
        const msg =
          typeof message.message === 'string' && message.message.trim()
            ? message.message.trim()
            : 'Voice connection error. Tap Try again to reconnect.';
        this.stateManager.resetSession(msg);
        break;
      }
      case 'closed': {
        this.manualDisconnect = true;
        this.cleanupResources();
        this.stateManager.resetSession(null);
        break;
      }
    }
  }

  private startPresenceLoop() {
    this.stopPresenceLoop();
    this.presenceInterval = window.setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      const snapshot = this.stateManager.getSnapshot();
      if (snapshot.quietUntil !== null && now >= snapshot.quietUntil) {
        this.stateManager.clearQuietHold();
      }
      const cue = this.presenceEngine.tick(now);
      if (cue) {
        this.ws.send(
          JSON.stringify({
            type: 'presence_cue',
            kind: cue.kind,
            silenceSeconds: cue.silenceSeconds,
            unansweredCount: cue.unansweredCount,
          })
        );
      }
    }, 1000);
  }

  private stopPresenceLoop() {
    if (this.presenceInterval !== null) {
      window.clearInterval(this.presenceInterval);
      this.presenceInterval = null;
    }
  }

  private formatMicrophoneError(err: unknown): string {
    if (err instanceof MicrophoneAccessError) {
      return err.message;
    }
    const code = classifyMicError(err);
    if (code !== 'MIC_UNKNOWN') {
      return formatMacMicrophoneGuidance(code, {
        reachable: false,
        hasInputDevice: code === 'MIC_NOT_FOUND' ? false : null,
        inputDevices: [],
        error: 'tap Check sidecar to verify',
      });
    }
    return err instanceof Error
      ? err.message
      : 'Unable to access your microphone. Check System Settings → Privacy & Security → Microphone and relaunch Myraa.';
  }

  async recheckSidecarAndMic(): Promise<string> {
    const status = await checkSidecarMicStatus();
    if (status.reachable) {
      const devNote =
        status.hasInputDevice === true
          ? `Detected input: ${status.inputDevices[0] || 'ready'}.`
          : status.hasInputDevice === false
            ? 'No audio input device reported by macOS.'
            : 'Sidecar reachable.';
      return `Local sidecar (127.0.0.1:8766) OK. ${devNote} Ensure Myraa is enabled in System Settings → Privacy & Security → Microphone, then tap Try again.`;
    }
    return `Local sidecar (127.0.0.1:8766) is unreachable (${status.error || 'offline'}). Start it via "npm run sidecar:dev" and allow Myraa in System Settings → Privacy & Security → Microphone.`;
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatInterval = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 25000);
  }

  private stopHeartbeat() {
    if (this.heartbeatInterval !== null) {
      window.clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private cleanupResources() {
    this.stopHeartbeat();
    this.stopPresenceLoop();
    this.presenceEngine.onSessionEnded();
    this.audioStreamer.stop();
    this.audioPlayer.interrupt();
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(1000, 'Client disconnected');
      }
    }
  }

  dispose() {
    this.manualDisconnect = true;
    this.cleanupResources();
    this.audioPlayer.dispose();
  }
}
