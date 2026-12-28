# Myraa — Android App

Standalone Kotlin / Jetpack Compose Android project with:
- **Call Dialing, Receiving & End Call** (`CallManager.kt`, `MyraaInCallService.kt`)
- **SMS / Texting** (`SmsHelper.kt`, `SmsReceiver.kt`) with confirmation guard
- **Complete Mobile Control** (`MyraaAccessibilityService.kt`, `DeviceControlManager.kt`)
- **Groq Intent Router** (`openai/gpt-oss-120b` via `GroqClient.kt`)
- **Cross-Device Ecosystem Sync** (`EcosystemClient.kt` connecting to `../ecosystem-hub` so Android ↔ Mac ↔ Windows can command each other!)

> **Honest Android OS limitation (in-call AI voice):** Standard non-root Android blocks apps from injecting synthetic audio directly into the cellular **call uplink microphone stream** during GSM calls. `MyraaInCallService` handles call state, caller announcement via TTS, speakerphone toggle, and hands-free voice answers cleanly — direct two-way AI-on-call requires speakerphone acoustic routing or a VoIP/SIP bridge (e.g. Twilio/LiveKit).

## Build APK

### Option 1: Android Studio (Recommended)
1. Open `android/` folder in **Android Studio**.
2. Let Gradle sync (JDK 17, compileSdk 35).
3. Run on your phone via USB/Wi-Fi debugging, or **Build → Build APK(s)**.

### Option 2: GitHub Actions Cloud APK
Push `android/` to GitHub and run **Actions → Build Myraa Android APK**.

## First-Time Phone Permissions
Inside the app Settings:
1. Grant **Phone, Contacts, SMS, Microphone, Camera** permissions.
2. Enable **Settings → Accessibility → Myraa** for complete UI control (tap, type, scroll, open apps).
3. Optional: Set Myraa as default **Phone/Dialer app** for full `MyraaInCallService` call screen control.
4. Enter your **Ecosystem Hub URL** (`ws://<hub-ip>:8790/ws`), **Pairing Token** (from `~/.mayra/ecosystem_hub.json`), and **Groq API Key** (`gsk_...`).
