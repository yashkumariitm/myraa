# Myraa — Windows PC App

Standalone Windows project (`.exe` NSIS & `.msi`, Tauri v2 + Node bridge + Python sidecar).

## Option 1: Build `.exe` via GitHub Actions (No Windows Dev Tools Needed)
1. Push this `windows/` folder as a GitHub repo.
2. Open **GitHub → Actions → Build Windows PC App (Myraa) → Run workflow**.
3. Download **`Myraa-Windows-NSIS-Installer`** (`.exe`) or **`Myraa-Windows-MSI-Installer`** (`.msi`) from Artifacts.

## Option 2: Build Directly on Windows 10/11
Prerequisites: Node.js 22+, Python 3.12+, Rust (`rustup`), Visual Studio Build Tools (C++).

```powershell
.\build_windows.ps1
```

Outputs:
- `src-tauri\target\release\bundle\nsis\*.exe`
- `src-tauri\target\release\bundle\msi\*.msi`

## API Keys (Never hardcoded)
Enter **Gemini** (live voice) and **Groq** (`openai/gpt-oss-120b` + `qwen/qwen3.8-27b` vision) in **Settings → Keys** inside the app (saved locally to `%USERPROFILE%\.mayra\secrets.json`).
