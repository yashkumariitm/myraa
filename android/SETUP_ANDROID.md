# Myraa — Android App

Standalone Kotlin / Jetpack Compose Android project with:
- **24/7 Background Personal Assistant** (`MyraaAssistantService.kt`, `BootReceiver.kt`) — persistent foreground service + `PARTIAL_WAKE_LOCK` + `START_STICKY` + reboot auto-start + WebSocket auto-reconnect so Myraa stays active when swiped away or screen is off / locked!
- **Call Dialing, Receiving & End Call** (`CallManager.kt`, `MyraaInCallService.kt`)
- **SMS / Texting** (`SmsHelper.kt`, `SmsReceiver.kt`) with confirmation guard
- **Complete Mobile Control** (`MyraaAccessibilityService.kt`, `DeviceControlManager.kt`)
- **Groq Intent Router** (`openai/gpt-oss-120b` via `GroqClient.kt`)
- **Cross-Device Ecosystem Sync** (`EcosystemClient.kt` connecting to `../ecosystem-hub` so Android ↔ Mac ↔ Windows can command each other!)

> **Honest Android OS limits:**
> 1. **Screen off / locked:** `MyraaAssistantService` keeps Ecosystem Hub WebSocket, incoming calls, SMS alerts, flashlight/alarm/volume/media, and TTS active 24/7.
> 2. **Phone completely switched off:** No software can run while hardware power is off; `BootReceiver` restarts Myraa automatically on boot.
> 3. **Lock-screen UI clicks:** Android blocks Accessibility UI clicks/typing behind a PIN/fingerprint lockscreen (non-UI actions keep working).
> 4. **In-call cellular audio uplink:** Standard non-root Android blocks injecting synthetic AI audio directly into the cellular GSM uplink stream. `MyraaInCallService` handles caller TTS announcement + speakerphone toggle for hands-free mode.
> 5. **OEM battery killers (Xiaomi/Samsung/OnePlus/Vivo):** Tap **Allow Unrestricted** inside Myraa Settings (and enable *Autostart* in phone settings) so Android Doze mode doesn't stop the service.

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
