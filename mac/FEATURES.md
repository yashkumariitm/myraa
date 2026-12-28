# Myraa — Complete Feature Reference

Myraa is a native macOS AI voice assistant built with **React + Vite (Galaxy HUD)**, **Tauri v2 (`src-tauri/`)**, a **Node/Express + Gemini Live bridge (`server.ts`)**, and a **standalone Python sidecar (`scripts/main.py`)**.

---

## 1. Native macOS App & HUD

- **Tauri v2 Desktop Shell (`src-tauri/`)**:
  - Wraps the Galaxy HUD with a macOS menu-bar tray icon (`Show Myraa`, `Hide to Tray`, `Accessibility Permission…`, `Restart Sidecar`, `Quit Myraa`).
  - Single-instance lock (`tauri_plugin_single_instance`) focuses the existing window on duplicate launch.
  - Bundled `externalBin` sidecar (`binaries/mayra-backend-aarch64-apple-darwin`) with automatic dev-mode fallback (`scripts/dev_sidecar_fallback.sh`).
  - Clean shutdown on exit (`POST /shutdown` + child termination) so zero orphan processes remain.
  - Official macOS `NSMicrophoneUsageDescription` in `src-tauri/Info.plist` and `AXIsProcessTrustedWithOptions` Accessibility registration in `src-tauri/src/lib.rs`.
  - Transparent origin shim (`src/core/apiBase.ts`) + local CORS so packaged `tauri://localhost` builds talk seamlessly to `127.0.0.1:3001` and `127.0.0.1:8766`.
- **First-Launch Gemini API Key Gate (`src/components/ApiKeyGate.tsx`)**:
  - Blocks HUD entry on first launch until a valid Gemini API key is configured.
  - Saves locally only to `~/.mayra/secrets.json` (file mode `0600`), masked in all API responses (`AIza••••1234`), and editable/clearable inside **Settings → Keys**.
- **Live System Telemetry Bar (`src/components/SystemStatsBar.tsx`)**:
  - Live **CPU %** + color-coded mini bar.
  - Activity-Monitor-style **RAM** (`used/total GB`) via `vm_stat`.
  - **Battery %**, charging status, remaining time, and low-battery indicator via `pmset`.
  - Interactive macOS **Volume control** (mute toggle + slider via Apple Event `osascript`, with graceful `BT` fallback for external Bluetooth audio devices).
- **Redesigned Tabbed Settings Drawer (`src/components/CompanionDrawer.tsx`)**:
  - **General**: Persona Mode (`Normal / Boss` | `GF`), Focus Lock (`locked_until`) & YT Gate, Workspace & Editor (`VS Code` | `Antigravity`), Live Screen Share.
  - **Voice**: `MayraVoiceBus` single-channel status, Human Rhythm, Voice Timbre (`Aoede`, `Kore`, `Zephyr`), Galaxy Calibration / Re-calibrate.
  - **Keys**: Gemini API Key management + Supabase Auth (`user_settings` RLS).
  - **Look**: Ambient Aura swatches (`Aurora`, `Rose`, `Celestial`, `Amber`), Local Memory & Privacy (`/forget` + Pause/Resume), collapsible **Hands-Free Actions (57)**, and Recent Actions.
- **Native Sidecar Mic Capture Fallback (`127.0.0.1:8766`)**:
  - Automatically falls back to `sounddevice` 16kHz mono PCM16 capture (`/api/mic/capture/*`) if bundled WKWebView blocks `getUserMedia`.
  - Actionable `ActionOverlay` banner with non-overlapping **Check sidecar** and **Try again** buttons.
- **Single Shared SSE Multiplexer (`src/core/EventBus.ts`)**:
  - All HUD cards share one `EventSource('/api/macos/telemetry/stream')` to avoid browser HTTP/1.1 6-socket starvation.

---

## 2. Voice Pipeline & Safety Guardrails

- **Single Voice Channel (`MayraVoiceBus`)**:
  - Centralized in both TypeScript (`src/core/MayraVoiceBus.ts`) and Python (`scripts/voice_bus.py`).
  - Arbitrates Gemini Live PCM, `AvatarNarrator`, `<audio>`, `speechSynthesis`, and `/usr/bin/say` with unique `voice_owner` / `utterance_id` leases so two voices never overlap.
- **2-Mode Persona System (`server/personaStore.ts`)**:
  - Strictly **`normal` (`Normal / Boss`, default)** and **`gf` (`GF`)** — legacy modes (`friend`, `mentor`, `companion`) removed and rejected with HTTP `400`.
  - Regex pet-name sanitizer (`sanitizeNormalModeText`) blocks romantic pet-name leaks in `Normal / Boss` mode across English, Hinglish, and Devanagari.
  - Automatically enforces `Normal / Boss` while `focus_lock` is active.
- **One-Time Calibration Persistence (`scripts/tts_profiles.py`, `src/core/supabaseClient.ts`)**:
  - Slow calm calibration voice (`rate ~0.82`) runs only on first launch or manual **Re-calibrate**.
  - Persists `calibrated: true` to **Supabase `user_settings` (RLS)** when signed in, always mirrored to `~/.mayra/config.json` and `localStorage`.
- **Zero System Events Keystrokes (`1002`-safe core)**:
  - Focus Guard, Focus Lock, YT Gate, Code Editor, Playwright Shopper, Close App, and System Stats all avoid macOS System Events keystrokes.
  - `type_text_anywhere` falls back to keeping staged text in the clipboard (`"Copied — press Cmd+V"`) if macOS returns error `1002`.

---

## 3. Study Focus Guard, Hard Lock & YouTube Gate

- **Focus Guard (`scripts/focus_guard.py`)**: Schedule windows, allowed/blocked apps & domains in `~/.mayra/focus_config.json`, 10-second HUD countdown + TTS warning via `MayraVoiceBus`, graceful Apple Event quits (`tell application "<App>" to quit`), and `FocusGuardHud` alerts.
- **Hard Focus Lock (`scripts/focus_lock.py`)**: Stores `locked_until` (supports durations like `"2 ghante"` or clock times like `"10:30 pm"`). Rejects early disable from voice/HUD/API with HTTP `423 FOCUS_LOCKED`. Emergency escape requires CLI/file `CONFIRM_EMERGENCY_UNLOCK` logged to `~/.mayra/focus_audit.log`.
- **YouTube Study Gate (`scripts/yt_guard.py`)**: Pre-open metadata/transcript gate returning `ALLOWED`, `BLOCKED`, or `HOLD_FOR_REVIEW`. Blocks `/shorts/`, unverified feeds, gaming/music/entertainment; defaults failed fetches during study hours to `HOLD_FOR_REVIEW`.

---

## 4. All 57 Live Voice Tools

### Modes, Focus & Calibration
- `set_persona_mode` — Switch Mode (`Normal / Boss` | `GF`): Persists mode in `~/.mayra/persona.json`.
- `lock_focus_mode` — Hard Lock Focus Mode: Locks Focus Mode until a target time/duration and blocks early disable.
- `set_focus_mode` — Toggle Study Focus Mode: Starts/stops Focus Mode or a Break Slot directly by voice.
- `recalibrate` — Re-calibrate Voice & Galaxy Core: Runs the calm, slow calibration preset (`rate ~0.82`) on demand.

### Code Editor Bridge (VS Code / Antigravity)
- `write_code_file` — Write Code File: Writes UTF-8 code directly to disk with `.bak` backup and opens at line (no error `1002`).
- `patch_code_file` — Patch Code Snippet: Replaces a unique snippet safely with `.bak` backup and opens at the changed line.
- `undo_code_edit` — Undo Code Edit (`.bak`): Restores the last `.bak` backup for a code file.
- `open_code_file` — Open File in Editor: Opens/focuses a file at a specific line inside VS Code or Antigravity.

### Image Generation & E-Commerce Cart
- `generate_image` — Generate Image: Generates images via Gemini (`GEMINI_IMAGE_MODEL`, with OpenAI/Local SD/Pollinations fallbacks and binary/content-type validation) into `~/.mayra/generated_images/` and the HUD card.
- `search_and_stage_cart` — Search Amazon / Flipkart: Uses persistent Playwright Chromium (`amazon.in`/`flipkart.com` allowlist) to stage top 3 options.
- `confirm_add_to_cart` — Confirm Add to Cart: Clicks Add to Cart (never Buy Now / checkout) only after explicit confirmation (`409 awaiting_confirmation` gate).
- `add_to_cart` — Voice Add to Cart: Stages Amazon/Flipkart search options or queues Add to Cart confirmation safely.

### Live Screen Sharing (On-Demand Vision)
- `start_share` — Start Live Screen Share: Streams deduplicated macOS screen frames (`1024–1280px`) with privacy pause for sensitive apps.
- `stop_share` — Stop Live Screen Share: Stops capture and deletes temporary `latest_frame.jpg` immediately.
- `inspect_screen` — Inspect Current Screen: On-demand Vision call over the latest safe frame (no per-frame LLM cost).

### Active-App Typing, Search & Multi-Step Agent
- `type_text_anywhere` — Type Anywhere in Active App: Clipboard-paste Unicode/Hinglish/emojis into the active desktop app (`1002`-safe fallback).
- `search_in_active_app` — Search in Active App: Focuses `Cmd+F` / `Cmd+L` / Spotlight and searches inside the active app.
- `run_agent_task` — Multi-Step Mac Agent (max 6 steps): Opens target, waits for focus, inspects UI/screenshot, executes follow-up steps with safe action tiering.
- `focus_app` — Focus Mac App: Activates an app or bundle ID and waits until it holds focus.
- `hotkey` — Send Keyboard Shortcut: Sends a macOS keyboard shortcut after wait-for-focus guard.
- `type_text` — Type Text on Mac: Types Unicode/Hindi or ASCII text into the focused field.
- `click_element` — Click UI Element: Clicks a macOS Accessibility control with structured fallback on miss.
- `menu_action` — Trigger Menu Action: Clicks a macOS menu bar item (e.g., `File > New Tab`).

### Permanent Local Memory (`~/.mayra/memory/`)
- `recall_memory` — Recall Local Memory: Hybrid search across `facts.json`, recent turns, and SQLite FTS5.
- `remember_fact` — Remember Fact: Saves a durable preference or decision (secrets automatically redacted).
- `forget_memory` — Forget Topic (`/forget`): Deletes matching facts and turns from local memory and FTS5 index.
- `set_memory_paused` — Pause / Resume Memory: Toggles local memory recording on or off.

### Personal Profile & Workflow Macros
- `get_user_profile` — Read User Profile: Loads default browser, music app, editor, AI apps, key folders, and shortcuts.
- `update_user_profile` — Update User Profile: Saves updated preferences to `~/.mayra/user_profile.json`.
- `list_workflows` — List Saved Workflows: Lists repeatable routines in `~/.mayra/workflows/`.
- `save_workflow` — Save Workflow Macro: Saves an ordered routine into `~/.mayra/workflows/`.
- `run_workflow` — Run Workflow Macro: Executes a saved routine with live `ProcessTracer` telemetry.

### Web Search, Media & App Control
- `web_search` — Web Search: Launches URL-encoded Google, YouTube, or GitHub searches without `shell=True`.
- `play_song` — Play Song & Playback Controls: Resolves top playable tracks on YouTube, Spotify, or Apple Music with playback controls.
- `openWebsite` — Open Website: Launches any validated URL directly on your Mac.
- `openApp` — Open Mac App: Launches any macOS desktop app via `open` / alias resolver.
- `close_app` — Close App: Gracefully quits a running macOS app via Apple Event (`SIGTERM` fallback, protects system apps & Myraa).
- `openFile` — Open Local File: Opens a local file or folder with traversal/sensitive-path guards.

### Files, PDFs, Direct Folder Arrange & Avatar Narration
- `list_or_search_files` — Search Mac Files: Safely lists or searches files across Mac folders with `pathlib` validation.
- `organize_folder` — Direct Arrange & Scan Overlay: Focuses Finder, renders live sweeping scan overlay, sorts files safely, and writes JSON undo log (`~/.mayra/move_logs/`).
- `cancel_arrange` — Stop Scanner Overlay: Stops an active scan/arrange run mid-flight (same as `Esc`).
- `undo_organize` — Undo Mac Folder Sort: Reverts moves from `~/.mayra/move_logs/<id>.json`.
- `read_pdf_text` — Extract PDF Text: Extracts clean text via `pdfplumber`/`pypdf` with scanned-PDF detection.
- `summarize_and_narrate` — Summarize & Narrate PDF: Summarizes or scripts PDFs into ~400–600 char chunks for smooth TTS + lip-sync.
- `speak_with_avatar` — 3D Avatar Lip-Sync Read: Streams TTS chunks to `<audio>` and `window.avatarAPI` with real-time visemes.
- `stop_narration` — Stop Reading: Cancels active PDF or avatar narration mid-sentence.

### Workspace, Timers & Utility
- `listWorkspaceFiles` — Inspect MacBook Folder: Reads file names, types, and sizes inside your connected folder.
- `proposeFolderOrganization` — Organize Folder (Tier 1): Creates a reversible dry-run sorting plan with approval and undo.
- `undoLastWorkspaceAction` — Undo File Changes: Restores the last approved sort or cleanup batch.
- `summarizePdf` — Open & Summarize PDF: Opens a PDF and speaks a concise executive summary.
- `scanWorkspaceStorage` — Storage & Duplicate Scan (Tier 2): Flags exact duplicates and stale files for Trash-review staging.
- `prepareCrossAppAction` — Cross-App Handoff (Tier 2): Drafts Mail, Calendar invites, Notes, or Shortcuts with approval.
- `stayQuiet` — Natural Silence: Holds quiet space until spoken to again.
- `getCurrentTime` — Local Time & Date: Reads local clock, day of week, and timezone.
- `setAmbientMood` — Ambient Aura: Shifts the fullscreen Galaxy glow mood.
- `setTimer` — Voice Timer: Starts a live countdown with acoustic chime.
- `copyToClipboard` — Quick Copy: Copies text, code, or links to the clipboard.

---

## 5. Key Local Data Paths (`~/.mayra/`)

| Path | Purpose |
| --- | --- |
| `~/.mayra/secrets.json` | Local Gemini API key (`0600` permissions, never committed) |
| `~/.mayra/config.json` | Calibration flag (`{"calibrated": true}`) |
| `~/.mayra/persona.json` | Active 2-mode state (`{"active_mode": "normal" \| "gf"}`) |
| `~/.mayra/focus_config.json` | Focus windows, allow/block lists, `locked_until` |
| `~/.mayra/focus_audit.log` | Audit log for locks and `CONFIRM_EMERGENCY_UNLOCK` overrides |
| `~/.mayra/user_profile.json` | Personal default browser, editor, music app, key folders |
| `~/.mayra/workflows/` | Saved repeatable workflow macros |
| `~/.mayra/memory/` | Append-only `turns.jsonl`, `facts.json`, SQLite FTS5 index |
| `~/.mayra/move_logs/` | JSON undo logs for `organize_folder` |
| `~/.mayra/runs/` | Step-by-step `ProcessTracer` JSONL audit traces |
| `~/.mayra/generated_images/` | Saved generated images |
| `~/.mayra/browser_profile/` | Persistent Playwright Chromium session for Amazon/Flipkart |

---

## 6. Key HTTP / WebSocket Endpoints

- **Node/Express Bridge (`http://127.0.0.1:3001`)**:
  - `WS /live` — Gemini Live real-time audio + 57 tools
  - `GET / POST / PUT / PATCH /api/settings` — Unified settings snapshot & update (+ `/api/*` JSON 404 guard)
  - `GET / POST / DELETE /api/config/api-key` — Masked Gemini API key config
  - `GET /api/system/stats`, `POST /api/system/volume` — CPU, RAM, Battery, Volume
  - `POST /api/system/open`, `POST /api/system/close` — Safe macOS launch & graceful quit
  - `GET /api/macos/telemetry/stream` — Single shared SSE event bus
  - `/api/macos/{config,profile,persona,focus/*,editor/*,shopper/*,screen/*,memory/*,files/*,workflows/*,agent/*,pdf/*,tts}`
  - `/image/generate`, `/images/:filename`, `/image/history`
- **Python Sidecar (`http://127.0.0.1:8766`)**:
  - `GET /health`, `POST /shutdown`
  - `GET /api/mic/status`, `POST /api/mic/capture/start`, `GET /api/mic/capture/chunks`, `POST /api/mic/capture/stop`
  - `/api/config`, `/api/persona`, `/api/focus/*`, `/api/editor/*`, `/api/shopper/*`, `/api/voice/*`
