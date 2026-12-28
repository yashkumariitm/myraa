# Myraa Ecosystem Hub (Mac + Windows + Android)

Zero-dependency Node.js WebSocket + HTTP relay that links your **Mac**, **Windows PC**, and **Android phone** so any device can send voice/text commands to any other device.

## Start Locally (Same Wi-Fi)

```bash
cd ecosystem-hub
npm start
```

- Listens on `http://0.0.0.0:8790` (WebSocket: `ws://<your-ip>:8790/ws`)
- Auto-generates a pairing token in `~/.mayra/ecosystem_hub.json` (`0600`)
- To use **anywhere in the world** (mobile data ↔ home PC/Mac), deploy `hub.mjs` on Render/Railway/Fly.io with `ECOSYSTEM_TOKEN=<your-strong-secret>` and point all 3 devices to `wss://<your-hub-domain>/ws`.

## Run Tests

```bash
npm test
```

## Security
- Every HTTP & WebSocket connection requires the pairing token (`Authorization: Bearer <token>` or `?token=<token>`).
- Sensitive actions (`dial_call`, `send_sms`, `delete_file`, `payment`, `submit`, `confirm_order`) require explicit `confirmed: true` — otherwise the hub returns `409 CONFIRMATION_REQUIRED`.
- Every routed command is logged to `~/.mayra/ecosystem_audit.jsonl` (tokens are never logged).
