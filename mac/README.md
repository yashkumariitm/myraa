# Myraa — Native macOS AI Voice Assistant

Myraa is a Hindi/Hinglish-first, real-time AI voice assistant for macOS featuring a **Galaxy HUD**, **Tauri v2 desktop shell**, **Gemini Live bidirectional audio (57 tools)**, a **standalone Python sidecar**, **Focus Guard / Hard Focus Lock / YouTube Study Gate**, and a **single-channel `MayraVoiceBus`**.

> See **[FEATURES.md](./FEATURES.md)** for the full catalog of all 57 voice tools, modules, endpoints, and local `~/.mayra/` files.

---

## Architecture

```mermaid
flowchart LR
  UI["React + Vite Galaxy HUD<br/>(Tauri v2 WKWebView)"] -->|"WS /live + REST /api/*<br/>(127.0.0.1:3001)"| SRV["Node/Express Bridge<br/>(server.ts)"]
  UI -->|"Native Mic Fallback<br/>(127.0.0.1:8766)"| SC["Python Sidecar<br/>(scripts/main.py)"]
  SRV -->|"Live Audio + 57 Tools"| GEM["Gemini Live API"]
  SRV -->|"Files / PDF / Editor /<br/>Focus / Screen / Shopper"| PY["Modular Python Tools<br/>(scripts/*.py)"]
  UI <-->|"RLS user_settings"| SB["Supabase Auth<br/>(optional)"]
```

- **Minimal Galaxy HUD**: Top bar holds `Myraa`, live **System Stats Bar** (`CPU`, `RAM`, `Battery`, `Volume`), and `Settings`.
- **First-Launch API Key Gate**: Prompts once for a Gemini API key if not already present in `~/.mayra/secrets.json` (mode `0600`) or `.env.local`.
- **Tabbed Settings Drawer**: `General` (2-mode switcher `Normal / Boss` | `GF`, Focus Lock, YT Gate, VS Code / Antigravity, Screen Share), `Voice` (`MayraVoiceBus`, Timbre, Calibration), `Keys` (Gemini API Key + Supabase Auth), and `Look` (Ambient Aura, Local Memory, Actions).
- **Single Voice Channel**: All TTS, warnings, countdowns, and replies route through `MayraVoiceBus` (no overlapping second voice).
- **Single SSE Bus**: All HUD cards share one `EventSource('/api/macos/telemetry/stream')`.

---

## Prerequisites

- **macOS (Apple Silicon `arm64`)**
- **Node.js 22+** & `npm`
- **Python 3.12+** (or `.venv` with `pyinstaller`, `playwright`, `sounddevice`, `pypdf`, `pdfplumber`, `pillow`, `yt-dlp`)
- **Rust / Cargo** (for building the Tauri v2 `.app`/`.dmg`)

---

## Quick Start (Dev Mode)

1. **Install Node dependencies**
   ```bash
   npm install
   ```

2. **Configure environment (optional — you can also paste your key on first launch!)**
   ```bash
   cp .env.example .env.local
   # Set GEMINI_API_KEY (and optional VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)
   ```

3. **Start the voice & tool bridge server**
   ```bash
   PORT=3001 npm run dev
   ```

4. **Start the Python sidecar fallback (optional in browser dev, automatic inside Tauri)**
   ```bash
   npm run sidecar:dev
   ```

5. Open `http://localhost:3001` in your browser, or launch the native macOS app below.

---

## Build Standalone macOS App (`Myraa.app`)

1. **Build the standalone Python sidecar binary (`src-tauri/binaries/mayra-backend-aarch64-apple-darwin`)**
   ```bash
   # Recommended: Python 3.12 virtual environment
   uv venv --python 3.12 .venv-py312
   .venv-py312/bin/python -m pip install pyinstaller playwright sounddevice pypdf pdfplumber pillow yt-dlp certifi
   STRICT_PY312=1 npm run sidecar:build

   # Or use the active .venv directly:
   npm run sidecar:build
   ```

2. **Build the Tauri v2 macOS app bundle**
   ```bash
   npm run tauri:build
   open "src-tauri/target/release/bundle/macos/Myraa.app"
   ```

*(Keep `PORT=3001 npm run dev` running for the Gemini Live `/live` bridge and `/api/*` backend routes.)*

---

## macOS Permissions

- **Microphone**: Prompted automatically via `NSMicrophoneUsageDescription` in `src-tauri/Info.plist`. Toggle under **System Settings → Privacy & Security → Microphone → Myraa**. If WKWebView blocks `getUserMedia`, Myraa automatically falls back to native `sounddevice` 16kHz PCM16 capture on `127.0.0.1:8766`.
- **Accessibility**: Triggered on launch (and anytime from tray menu → **Accessibility Permission…**) via Apple's official `AXIsProcessTrustedWithOptions`. Enable **Myraa** under **System Settings → Privacy & Security → Accessibility**.
- **Full Disk Access** *(optional)*: Enable for cross-folder file search / PDF reading across protected home folders.

---

## Supabase Sync (Optional)

Apply [supabase/migrations/001_user_settings.sql](./supabase/migrations/001_user_settings.sql) to your Supabase project and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.local`.

- Enforces strict Row Level Security (`auth.uid() = user_id`).
- Syncs `calibrated`, `active_mode` (`'normal' | 'gf'`), `default_editor` (`'vscode' | 'antigravity'`), and `focus_locked_until`.
- Falls back cleanly to local cache (`~/.mayra/config.json` + `localStorage`) when unconfigured or signed out.

---

## Verification & Tests

```bash
# Type check & production frontend build
npm run lint
npm run build

# TypeScript unit tests (core, shared, server)
npx tsx --test src/core/*.test.ts src/shared/*.test.ts server/*.test.ts

# Python unit tests
.venv/bin/python3 -m unittest discover -s scripts -p "test_*.py"
```

---

## Safety & Privacy Notes

- Never commit `.env.local`, `~/.mayra/secrets.json`, or API keys to Git.
- Focus Lock emergency override requires explicit CLI/file token `CONFIRM_EMERGENCY_UNLOCK` (logged to `~/.mayra/focus_audit.log`).
- E-commerce Add to Cart requires explicit confirmation (`409 awaiting_confirmation`) and never clicks Buy Now / Checkout.
- `Normal / Boss` mode runs a regex pet-name sanitizer and is automatically enforced during active `focus_lock`.
