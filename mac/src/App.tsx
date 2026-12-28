import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Hand, Mic, MicOff, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { AvatarNarrator, type NarrationSnapshot } from './core/AvatarNarrator';
import { LiveSession } from './core/LiveSession';
import { formatDuration } from './core/pcmUtils';
import { supabaseSettingsClient } from './core/supabaseClient';
import { StateManager, type AssistantSnapshot, type AssistantState } from './core/StateManager';
import { ToolManager } from './core/ToolManager';
import {
  WorkspaceManager,
  type PdfSummaryResult,
  type WorkspaceSnapshot,
} from './core/WorkspaceManager';
import { AvatarLipSyncOverlay } from './components/AvatarLipSyncOverlay';
import { CentralOrbButton } from './components/CentralOrbButton';
import { CodeEditorHud } from './components/CodeEditorHud';
import { FocusGuardHud } from './components/FocusGuardHud';
import { ImageGenHud } from './components/ImageGenHud';
import { ShopperHud } from './components/ShopperHud';
import { TelemetryHud } from './components/TelemetryHud';
import { VoiceVisualizerCanvas } from './components/VoiceVisualizerCanvas';
import { ActionOverlay } from './components/ActionOverlay';
import { ApiKeyGate } from './components/ApiKeyGate';
import { CompanionDrawer, type ApiKeyInfo, type MayraMode } from './components/CompanionDrawer';
import { SystemStatsBar } from './components/SystemStatsBar';
import { WorkspaceDrawer } from './components/WorkspaceDrawer';
import { ApprovalGateModal } from './components/ApprovalGateModal';
import { PdfSummaryModal } from './components/PdfSummaryModal';
import type { AmbientMood, ConversationMode, VoiceOptionId } from './shared/myraaConfig';

const STATE_COPY: Record<AssistantState, { label: string; cue: string }> = {
  disconnected: {
    label: 'Disconnected',
    cue: 'Tap the orb to start a live voice conversation',
  },
  connecting: {
    label: 'Connecting',
    cue: 'Opening a live audio link with Myraa…',
  },
  listening: {
    label: 'Listening',
    cue: 'Speak naturally — Myraa is all ears',
  },
  speaking: {
    label: 'Speaking',
    cue: 'Myraa is talking · Jump in anytime to interrupt',
  },
};

export default function App() {
  const { stateManager, workspaceManager, avatarNarrator, toolManager, liveSession } = useMemo(() => {
    const sm = new StateManager();
    const wm = new WorkspaceManager();
    const an = new AvatarNarrator();
    const tm = new ToolManager(sm, { workspaceManager: wm, avatarNarrator: an });
    const ls = new LiveSession(sm, tm, an);
    return {
      stateManager: sm,
      workspaceManager: wm,
      avatarNarrator: an,
      toolManager: tm,
      liveSession: ls,
    };
  }, []);

  const [snapshot, setSnapshot] = useState<AssistantSnapshot>(() => stateManager.getSnapshot());
  const [workspaceSnapshot, setWorkspaceSnapshot] = useState<WorkspaceSnapshot>(() =>
    workspaceManager.getSnapshot()
  );
  const [narrationSnapshot, setNarrationSnapshot] = useState<NarrationSnapshot>(() =>
    avatarNarrator.getSnapshot()
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [calibrated, setCalibrated] = useState<boolean>(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('myraa_calibrated') === 'true';
    } catch {
      return false;
    }
  });
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [activeMode, setActiveMode] = useState<MayraMode>('normal');
  const [apiKeyChecked, setApiKeyChecked] = useState(false);
  const [apiKeyInfo, setApiKeyInfo] = useState<ApiKeyInfo>({
    configured: false,
    source: 'none',
    masked: null,
  });
  const calibrationCheckedRef = useRef(false);
  const noticeTimeoutRef = useRef<number | null>(null);

  // Check Gemini API key on boot (first-launch gate if missing)
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/config/api-key');
        const data = (await res.json()) as Partial<ApiKeyInfo> & { ok?: boolean };
        if (data?.ok) {
          setApiKeyInfo({
            configured: Boolean(data.configured),
            source: data.source || 'none',
            masked: data.masked ?? null,
          });
        }
      } catch {
        // Keep gate visible if backend check fails cleanly
      } finally {
        setApiKeyChecked(true);
      }
    })();
  }, []);

  const persistCalibrated = useCallback(async (value: boolean) => {
    setCalibrated(value);
    await supabaseSettingsClient.persistCalibratedWithFallback(value);
  }, []);

  const runCalibrationVoice = useCallback(async () => {
    if (isCalibrating) return;
    setIsCalibrating(true);
    try {
      await avatarNarrator.speakWithAvatar(
        'नमस्ते... मैं मायरा हूँ। मेरे गैलेक्सी कोर को धीरे से सेट कर रही हूँ। सब कुछ तैयार है, अब मैं तुम्हें आराम से सुन रही हूँ।',
        {
          voice: stateManager.getSnapshot().voice,
          title: 'Galaxy Calibration (~0.82x)',
          profile: 'calibration',
        }
      );
      await persistCalibrated(true);
    } finally {
      setIsCalibrating(false);
    }
  }, [isCalibrating, avatarNarrator, stateManager, persistCalibrated]);

  useEffect(() => {
    toolManager.setRecalibrateListener(() => {
      void runCalibrationVoice();
    });
  }, [toolManager, runCalibrationVoice]);

  // Hydrate one-time calibration flag from Supabase `user_settings` (RLS) + local cache fallback
  useEffect(() => {
    if (calibrationCheckedRef.current) return;
    calibrationCheckedRef.current = true;
    void (async () => {
      const { calibrated: loaded } = await supabaseSettingsClient.loadCalibratedWithFallback();
      setCalibrated(loaded);
    })();
  }, []);

  useEffect(() => {
    const unsubscribeState = stateManager.subscribe((next) => {
      setSnapshot(next);
    });
    const unsubscribeWorkspace = workspaceManager.subscribe((next) => {
      setWorkspaceSnapshot(next);
    });
    const unsubscribeNarration = avatarNarrator.subscribe((next) => {
      setNarrationSnapshot(next);
    });
    return () => {
      unsubscribeState();
      unsubscribeWorkspace();
      unsubscribeNarration();
      avatarNarrator.stop();
      liveSession.dispose();
    };
  }, [stateManager, workspaceManager, avatarNarrator, liveSession]);

  // Live session elapsed timer (tabular readout)
  useEffect(() => {
    if (!snapshot.sessionStartedAt) {
      setElapsedSeconds(0);
      return;
    }

    const tick = () => {
      setElapsedSeconds(Math.floor((Date.now() - snapshot.sessionStartedAt!) / 1000));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [snapshot.sessionStartedAt]);

  // Auto-dismiss transient tool action notices after 9 seconds
  useEffect(() => {
    if (noticeTimeoutRef.current !== null) {
      window.clearTimeout(noticeTimeoutRef.current);
      noticeTimeoutRef.current = null;
    }
    if (!snapshot.activeToolAction) return;

    const currentId = snapshot.activeToolAction.id;
    noticeTimeoutRef.current = window.setTimeout(() => {
      stateManager.dismissToolAction(currentId);
    }, 9000);

    return () => {
      if (noticeTimeoutRef.current !== null) {
        window.clearTimeout(noticeTimeoutRef.current);
      }
    };
  }, [snapshot.activeToolAction, stateManager]);

  const handleOrbPress = useCallback(() => {
    const current = stateManager.getSnapshot().state;
    if (current === 'disconnected') {
      void liveSession.connect();
      // Only run slow calibration voice on first run (when calibrated is missing/false).
      // Normal launches skip it and go straight to listening + live captions.
      if (!calibrated) {
        void runCalibrationVoice();
      }
    } else {
      liveSession.disconnect();
    }
  }, [stateManager, liveSession, calibrated, runCalibrationVoice]);

  const handleSelectVoice = useCallback(
    (voice: VoiceOptionId) => {
      stateManager.setVoice(voice);
    },
    [stateManager]
  );

  const handleSelectConversationMode = useCallback(
    (mode: ConversationMode) => {
      liveSession.setConversationMode(mode);
    },
    [liveSession]
  );

  const handleSelectMood = useCallback(
    (mood: AmbientMood) => {
      stateManager.setAmbientMood(mood);
    },
    [stateManager]
  );

  const handleTimerComplete = useCallback(
    (label: string) => {
      liveSession.playTimerChime();
      stateManager.setActiveTimer(null);
      stateManager.pushToolAction({
        toolName: 'setTimer',
        title: `${label} finished`,
        subtitle: 'Time is up',
      });
    },
    [liveSession, stateManager]
  );

  const isLive = snapshot.state === 'listening' || snapshot.state === 'speaking';
  const stateInfo = STATE_COPY[snapshot.state];
  const isQuietHold = snapshot.state === 'listening' && snapshot.quietUntil !== null;
  const listeningCue =
    snapshot.state === 'listening' && snapshot.isMuted
      ? 'Microphone muted · Tap mic below to unmute'
      : isQuietHold
        ? `${snapshot.quietReason || 'Chilling quietly'} · Speak anytime`
        : stateInfo.cue;

  const ambientGradientClass =
    snapshot.state === 'speaking'
      ? 'from-pink-500/16 via-fuchsia-500/6 to-transparent'
      : snapshot.state === 'connecting'
        ? 'from-amber-400/15 via-rose-400/6 to-transparent'
        : snapshot.ambientMood === 'rose'
          ? 'from-pink-500/14 via-purple-500/6 to-transparent'
          : snapshot.ambientMood === 'celestial'
            ? 'from-sky-500/14 via-indigo-500/6 to-transparent'
            : snapshot.ambientMood === 'amber'
              ? 'from-amber-400/14 via-orange-500/6 to-transparent'
              : 'from-teal-400/13 via-sky-500/6 to-transparent';

  const handleDraftPdfMail = useCallback(
    (summary: PdfSummaryResult) => {
      workspaceManager.closePdfSummary();
      const bodyLines = [
        summary.summary,
        '',
        ...summary.keyPoints.map((pt) => `- ${pt}`),
      ].join('\n');
      workspaceManager.proposeCrossAppAction({
        app: 'mail',
        title: `Summary: ${summary.fileName}`,
        subject: `Summary: ${summary.fileName}`,
        body: bodyLines,
      });
    },
    [workspaceManager]
  );

  const anyModalOpen =
    drawerOpen ||
    workspaceOpen ||
    Boolean(workspaceSnapshot.pendingApproval) ||
    Boolean(workspaceSnapshot.activePdfSummary);

  return (
    <main
      data-assistant-state={snapshot.state}
      data-ambient-mood={snapshot.ambientMood}
      data-conversation-mode={snapshot.conversationMode}
      data-workspace-mode={workspaceSnapshot.accessMode}
      className="relative flex h-dvh w-screen flex-col justify-between overflow-hidden bg-[#06070B] text-[#F4F6FB]"
    >
      {/* Lightweight atmospheric radial backdrop (compositor-friendly) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_62%_52%_at_50%_42%,var(--tw-gradient-stops))] transition-colors duration-700 ${ambientGradientClass}`}
      />

      {/* Minimal Top Bar — Galaxy HUD stays clean; all controls live in Settings */}
      <header className="relative z-20 flex h-14 shrink-0 items-center justify-between px-5 sm:h-16 sm:px-8">
        <h1 className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight text-white whitespace-nowrap shrink-0">
          Myraa
        </h1>

        <div className="hidden md:flex">
          <SystemStatsBar />
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label="Open Settings"
          data-testid="myraa-settings-button"
          className="glass-surface flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-2xl px-3.5 text-white/85 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 cursor-pointer"
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          <span className="text-xs font-medium whitespace-nowrap">Settings</span>
        </button>
      </header>

      {/* Compact system telemetry strip for narrower windows */}
      <div className="relative z-10 px-4 pt-1 md:hidden">
        <SystemStatsBar />
      </div>

      {/* Hidden-trigger FocusGuardHud keeps 10s warning countdown & YT Gate review card active */}
      <FocusGuardHud
        hideTrigger
        onSpeakWarning={(text) => {
          void avatarNarrator.speakWithAvatar(text, {
            owner: 'focus_guard',
            voice: snapshot.voice,
            title: 'Study Focus Guard',
            profile: 'normal',
            mode: 'normal',
          });
        }}
      />

      {/* Center Voice Stage — Single Focal Anchor */}
      <section
        aria-label="Live voice interface"
        className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 pb-8 sm:pb-12"
      >
        <CentralOrbButton
          state={snapshot.state}
          isMuted={snapshot.isMuted}
          ambientMood={snapshot.ambientMood}
          isCalibrating={isCalibrating}
          onPress={handleOrbPress}
        />

        {/* Real-time State Readout */}
        <div className="mt-12 sm:mt-14 flex flex-col items-center text-center">
          <div className="flex items-center gap-2.5">
            {isLive && (
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${
                  snapshot.state === 'speaking' ? 'bg-pink-400' : 'bg-teal-300'
                }`}
              />
            )}
            <p
              data-testid="myraa-state-label"
              className="font-[family-name:var(--font-display)] text-2xl sm:text-3xl font-medium tracking-tight text-white"
            >
              {stateInfo.label}
            </p>
            {isLive && (
              <>
                <span aria-hidden="true" className="text-white/30">
                  ·
                </span>
                <span className="font-mono text-sm tabular-nums text-white/60">
                  {formatDuration(elapsedSeconds)}
                </span>
              </>
            )}
          </div>

          <p className="mt-2 max-w-xs sm:max-w-sm text-sm text-white/62 leading-relaxed">
            {listeningCue}
          </p>
        </div>

        {/* Dynamic Harmonic Waveform Strip */}
        <div className="mt-6 sm:mt-8 flex w-full items-center justify-center px-2">
          <VoiceVisualizerCanvas
            session={liveSession}
            state={snapshot.state}
            ambientMood={snapshot.ambientMood}
            isMuted={snapshot.isMuted}
            paused={anyModalOpen}
          />
        </div>
      </section>

      {/* Transient Tool Notices, Countdown Timer, and Error Banner */}
      <ActionOverlay
        error={snapshot.error}
        activeToolAction={snapshot.activeToolAction}
        activeTimer={snapshot.activeTimer}
        onDismissError={() => stateManager.setError(null)}
        onRetryConnect={() => void liveSession.connect()}
        onRecheckMicSidecar={async () => {
          const msg = await liveSession.recheckSidecarAndMic();
          stateManager.setError(msg);
        }}
        onDismissToolAction={() => stateManager.dismissToolAction()}
        onCancelTimer={() => stateManager.setActiveTimer(null)}
        onTimerComplete={handleTimerComplete}
      />

      {/* Ergonomic Bottom Thumb-Zone Voice Control Dock */}
      <footer className="relative z-20 flex shrink-0 items-center justify-center px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2">
        <div
          role="toolbar"
          aria-label="Voice session controls"
          className="glass-surface flex items-center gap-2 rounded-2xl p-1.5"
        >
          {/* Mute / Unmute Microphone */}
          <button
            type="button"
            disabled={!isLive}
            onClick={() => liveSession.toggleMute()}
            aria-label={snapshot.isMuted ? 'Unmute microphone' : 'Mute microphone'}
            aria-pressed={snapshot.isMuted}
            className={`flex min-h-[48px] min-w-[48px] items-center justify-center gap-2 rounded-xl px-4 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 ${
              !isLive
                ? 'text-white/30 cursor-not-allowed'
                : snapshot.isMuted
                  ? 'bg-rose-400/20 text-rose-200 hover:bg-rose-400/28 cursor-pointer'
                  : 'text-white/85 hover:bg-white/10 hover:text-white cursor-pointer'
            }`}
          >
            {snapshot.isMuted ? (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{snapshot.isMuted ? 'Muted' : 'Mic'}</span>
          </button>

          {/* Instant Interrupt Button (active while Myraa is speaking or narrating) */}
          <button
            type="button"
            disabled={snapshot.state !== 'speaking' && !narrationSnapshot.isNarrating}
            onClick={() => {
              avatarNarrator.stop();
              liveSession.interruptSpeaking();
            }}
            aria-label="Interrupt Myraa"
            className={`flex min-h-[48px] min-w-[48px] items-center justify-center gap-2 rounded-xl px-4 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 ${
              snapshot.state === 'speaking' || narrationSnapshot.isNarrating
                ? 'bg-pink-400/20 text-pink-100 hover:bg-pink-400/30 cursor-pointer'
                : 'text-white/30 cursor-not-allowed'
            }`}
          >
            <Hand className="h-4 w-4" aria-hidden="true" />
            <span>{narrationSnapshot.isNarrating ? 'Stop Reading' : 'Interrupt'}</span>
          </button>

          {/* Speaker Mute / Unmute */}
          <button
            type="button"
            onClick={() => liveSession.toggleSpeakerMute()}
            aria-label={snapshot.isSpeakerMuted ? 'Unmute Myraa audio' : 'Mute Myraa audio'}
            aria-pressed={snapshot.isSpeakerMuted}
            className={`flex min-h-[48px] min-w-[48px] items-center justify-center gap-2 rounded-xl px-4 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/75 cursor-pointer ${
              snapshot.isSpeakerMuted
                ? 'bg-amber-400/18 text-amber-200 hover:bg-amber-400/26'
                : 'text-white/85 hover:bg-white/10 hover:text-white'
            }`}
          >
            {snapshot.isSpeakerMuted ? (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{snapshot.isSpeakerMuted ? 'Silent' : 'Audio'}</span>
          </button>
        </div>
      </footer>

      {/* Settings Drawer (Mode, Focus Lock & YT Gate, Voice/Re-calibrate, Workspace & Editor, Screen Share) */}
      <CompanionDrawer
        open={drawerOpen}
        voice={snapshot.voice}
        conversationMode={snapshot.conversationMode}
        ambientMood={snapshot.ambientMood}
        activeMode={activeMode}
        calibrated={calibrated}
        isCalibrating={isCalibrating}
        isLive={isLive}
        workspaceLabel={workspaceSnapshot.folderName || undefined}
        apiKeyInfo={apiKeyInfo}
        recentActions={snapshot.recentActions}
        onSelectVoice={handleSelectVoice}
        onSelectConversationMode={handleSelectConversationMode}
        onSelectMood={handleSelectMood}
        onSelectMode={setActiveMode}
        onOpenWorkspace={() => setWorkspaceOpen(true)}
        onVisionAnswer={(answer) =>
          stateManager.pushToolAction({
            toolName: 'inspect_screen',
            title: 'Screen Vision',
            subtitle: answer,
          })
        }
        onRecalibrate={() => void runCalibrationVoice()}
        onApiKeyChange={setApiKeyInfo}
        onClose={() => setDrawerOpen(false)}
      />

      {/* First-Launch API Key Gate (shown only when no Gemini API key is configured) */}
      {apiKeyChecked && !apiKeyInfo.configured && (
        <ApiKeyGate
          onConfigured={(info) => {
            setApiKeyInfo(info);
          }}
        />
      )}

      {/* Live Step-by-Step Telemetry HUD + window.avatarAPI & Esc Cancel Hook */}
      <TelemetryHud
        onCancelAll={() => {
          avatarNarrator.stop();
          liveSession.interruptSpeaking();
        }}
      />

      {/* Voice-Driven E-Commerce Cart HUD (Playwright, never Buy Now) */}
      <ShopperHud />

      {/* Voice-Driven Image Generation HUD */}
      <ImageGenHud />

      {/* Code Editor Bridge HUD Card (VS Code / Antigravity) */}
      <CodeEditorHud />

      {/* 3D Lip-Sync Avatar & Streaming <audio> Narration Overlay */}
      <AvatarLipSyncOverlay
        narrator={avatarNarrator}
        ambientMood={snapshot.ambientMood}
        isLiveSpeaking={snapshot.state === 'speaking'}
      />

      {/* MacBook Sandboxed Workspace Drawer */}
      <WorkspaceDrawer
        open={workspaceOpen}
        snapshot={workspaceSnapshot}
        onConnectNativeFolder={() => workspaceManager.connectNativeFolder()}
        onImportReadOnlyFiles={(files) => void workspaceManager.importReadOnlyFileList(files)}
        onDisconnect={() => workspaceManager.disconnectWorkspace()}
        onOrganizeFolder={() => workspaceManager.proposeFolderOrganization()}
        onScanStorage={() => void workspaceManager.scanStorageAndProposeCleanup()}
        onSummarizePdfFile={(file) => void workspaceManager.summarizePdf(file)}
        onSummarizeWorkspacePdf={(name) => void workspaceManager.summarizePdf(name)}
        onNarrateMacPdf={(filePath, mode) => {
          void toolManager.execute({
            name: 'summarize_and_narrate',
            args: { file_path: filePath, mode },
          });
        }}
        onPreviewMacOrganize={(rootDir, rules) => {
          void toolManager.execute({
            name: 'organize_folder',
            args: { root_dir: rootDir, rules, auto_arrange: false, dry_run: true },
          });
        }}
        onDirectMacArrange={(rootDir, rules) => {
          void toolManager.execute({
            name: 'organize_folder',
            args: { root_dir: rootDir, rules, auto_arrange: true, show_overlay: true },
          });
        }}
        onUndoMacOrganize={(logId) => {
          void workspaceManager.undoMacOrganize(logId);
        }}
        onUndoLastBatch={() => void workspaceManager.undoLastBatch()}
        onPrepareCrossApp={(params) => workspaceManager.proposeCrossAppAction(params)}
        onClearNotice={() => workspaceManager.clearNotice()}
        onClose={() => setWorkspaceOpen(false)}
      />

      {/* Explicit Tier 1 / Tier 2 Safety Approval Gate */}
      <ApprovalGateModal
        approval={workspaceSnapshot.pendingApproval}
        accessMode={workspaceSnapshot.accessMode}
        isBusy={workspaceSnapshot.isBusy}
        onApprove={() => void workspaceManager.approvePendingAction()}
        onReject={() => workspaceManager.rejectPendingApproval()}
      />

      {/* PDF Executive Summary & Preview Sheet */}
      <PdfSummaryModal
        summary={workspaceSnapshot.activePdfSummary}
        isNarrating={narrationSnapshot.isNarrating}
        onNarrate={(summaryToRead, mode) => {
          if (mode === 'full' && summaryToRead.filePath) {
            void toolManager.execute({
              name: 'summarize_and_narrate',
              args: { file_path: summaryToRead.filePath, mode: 'full' },
            });
            return;
          }
          const scriptOrChunks =
            summaryToRead.narrationChunks && summaryToRead.narrationChunks.length > 0
              ? summaryToRead.narrationChunks
              : [summaryToRead.summary, ...summaryToRead.keyPoints].join('. ');
          void avatarNarrator.speakWithAvatar(scriptOrChunks, {
            voice: snapshot.voice,
            title: summaryToRead.headline,
          });
        }}
        onStopNarration={() => avatarNarrator.stop()}
        onClose={() => workspaceManager.closePdfSummary()}
        onDraftMail={handleDraftPdfMail}
      />
    </main>
  );
}
