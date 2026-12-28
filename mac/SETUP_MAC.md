# Myraa — macOS App

Standalone macOS project (`Myraa.app` / `.dmg`, Tauri v2 + Node bridge + Python sidecar).

## Quick Build (macOS Apple Silicon)

```bash
npm install
bash build_sidecar.sh
npx @tauri-apps/cli build --bundles app
```

Output: `src-tauri/target/release/bundle/macos/Myraa.app`

Copy to Applications:
```bash
rm -rf "/Applications/Myraa.app" && ditto "src-tauri/target/release/bundle/macos/Myraa.app" "/Applications/Myraa.app"
```

## API Keys (Never hardcoded)
Enter **Gemini** (live voice) and **Groq** (`openai/gpt-oss-120b` + `qwen/qwen3.8-27b` vision) in **Settings → Keys** inside the app (saved locally to `~/.mayra/secrets.json` with mode `0600`).
