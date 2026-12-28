#!/usr/bin/env python3
"""
Modular standalone Python sidecar entrypoint (`main.py`) for Myraa (Tauri v2).

Keeps every capability cleanly separated in its own module:
  - focus_guard   : Distraction blocking & graceful Apple Event app quits (no 1002)
  - focus_lock    : Hard time-based Focus Lock (`locked_until`, CONFIRM_EMERGENCY_UNLOCK)
  - yt_guard      : Pre-open YouTube Study Gate (ALLOWED / BLOCKED / HOLD_FOR_REVIEW)
  - code_editor   : Direct filesystem write/patch/undo + VS Code / Antigravity CLI
  - macos_shopper : Async-safe Playwright cart helper (never Buy Now / checkout)
  - voice_bus     : Single-channel MayraVoiceBus (zero overlapping 2nd voice)
  - tts_profiles  : Calibration (~0.82x), Normal / Boss, GF voice presets + config.json

Zero System Events keystrokes (macOS error 1002 free).
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import collections
import json
import math
import os
import signal
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

# Ensure sibling modules resolve cleanly both from source and inside PyInstaller bundle
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))
if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    _MEIPASS = str(Path(sys._MEIPASS))  # type: ignore[attr-defined]
    if _MEIPASS not in sys.path:
        sys.path.insert(0, _MEIPASS)

import code_editor
import focus_guard
import focus_lock
import macos_shopper
import tts_profiles
import voice_bus
import yt_guard

SIDECAR_VERSION = "1.0.0"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8766
PERSONA_PATH = Path.home() / ".mayra" / "persona.json"

ALLOWED_MODES = ("normal", "gf")
NORMAL_ALIASES = {"normal", "normal mode", "boss", "boss mode", "work", "focus", "default"}
GF_ALIASES = {"gf", "gf mode", "girlfriend", "girlfriend mode", "romantic"}

# Optional native macOS mic capture (used when bundled WKWebView blocks getUserMedia)
try:
    import sounddevice as _sd  # type: ignore[import-untyped]
except Exception:
    _sd = None


class SidecarMicCapture:
    """Thread-safe 16kHz mono PCM16 native mic capture fallback for Tauri WKWebView."""

    SAMPLE_RATE = 16000
    CHANNELS = 1
    BLOCKSIZE = 512

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stream: Any = None
        self._seq = 0
        self._active = False
        self._device_name: str | None = None
        self._last_error: str | None = None
        self._chunks: collections.deque[dict[str, Any]] = collections.deque(maxlen=80)

    def is_available(self) -> bool:
        return _sd is not None

    def is_active(self) -> bool:
        with self._lock:
            return self._active

    def start(self) -> dict[str, Any]:
        if _sd is None:
            return {
                "ok": False,
                "errorCode": "NATIVE_MIC_UNAVAILABLE",
                "error": "sounddevice is not installed in this Python sidecar.",
            }
        with self._lock:
            if self._active and self._stream is not None:
                return {
                    "ok": True,
                    "active": True,
                    "sampleRate": self.SAMPLE_RATE,
                    "device": self._device_name,
                    "seq": self._seq,
                }
            self._chunks.clear()
            self._last_error = None

        def _callback(indata: Any, _frames: int, _time_info: Any, status: Any) -> None:
            if status:
                with self._lock:
                    self._last_error = str(status)
            try:
                raw_bytes = indata.tobytes() if hasattr(indata, "tobytes") else bytes(indata)
                count = len(raw_bytes) // 2
                if count <= 0:
                    return
                samples = struct.unpack(f"<{count}h", raw_bytes)
                rms = math.sqrt(sum((s / 32768.0) ** 2 for s in samples) / count)
                energy = min(1.0, rms * 2.5)
                b64 = base64.b64encode(raw_bytes).decode("ascii")
                with self._lock:
                    if not self._active:
                        return
                    self._seq += 1
                    self._chunks.append({"seq": self._seq, "pcm16": b64, "energy": round(energy, 4)})
            except Exception as exc:
                with self._lock:
                    self._last_error = str(exc)

        try:
            dev_info = _sd.query_devices(kind="input")
            dev_name = str(dev_info.get("name") or "Default Input") if isinstance(dev_info, dict) else "Default Input"
            stream = _sd.RawInputStream(
                samplerate=self.SAMPLE_RATE,
                channels=self.CHANNELS,
                dtype="int16",
                blocksize=self.BLOCKSIZE,
                callback=_callback,
            )
            with self._lock:
                self._active = True
                self._stream = stream
                self._device_name = dev_name
            stream.start()
            return {
                "ok": True,
                "active": True,
                "sampleRate": self.SAMPLE_RATE,
                "device": dev_name,
                "seq": self._seq,
            }
        except Exception as exc:
            with self._lock:
                self._active = False
                self._stream = None
                self._last_error = str(exc)
            return {
                "ok": False,
                "errorCode": "NATIVE_MIC_START_FAILED",
                "error": f"Native mic capture failed: {exc}. Check System Settings > Privacy & Security > Microphone > enable Myraa.",
            }

    def read_chunks(self, since_seq: int = 0) -> dict[str, Any]:
        with self._lock:
            items = [c for c in self._chunks if c["seq"] > since_seq]
            return {
                "ok": True,
                "active": self._active,
                "seq": self._seq,
                "device": self._device_name,
                "error": self._last_error,
                "chunks": items,
            }

    def stop(self) -> dict[str, Any]:
        with self._lock:
            stream = self._stream
            self._stream = None
            was_active = self._active
            self._active = False
            self._chunks.clear()
        if stream is not None:
            try:
                stream.stop()
            except Exception:
                pass
            try:
                stream.close()
            except Exception:
                pass
        return {"ok": True, "stopped": was_active, "active": False}


_mic_capture = SidecarMicCapture()


# Lazy persistent shopper worker so Playwright is only launched on demand
_shopper_lock = threading.Lock()
_shopper_worker: macos_shopper.ShopperWorker | None = None


def _get_shopper_worker() -> macos_shopper.ShopperWorker:
    global _shopper_worker
    with _shopper_lock:
        if _shopper_worker is None:
            _shopper_worker = macos_shopper.ShopperWorker(
                emit_fn=lambda evt: None,
                headless=False,
            )
        return _shopper_worker


def _close_shopper_worker() -> None:
    global _shopper_worker
    with _shopper_lock:
        worker = _shopper_worker
        _shopper_worker = None
    if worker is not None:
        try:
            worker.close()
        except Exception:
            pass


def resolve_mode_alias(raw: str | None) -> str | None:
    cleaned = (raw or "").strip().lower()
    if not cleaned:
        return None
    if cleaned in NORMAL_ALIASES or any(a in cleaned for a in ("normal", "boss")):
        return "normal"
    if cleaned in GF_ALIASES or cleaned == "gf":
        return "gf"
    return None


def read_persona_state(persona_path: Path = PERSONA_PATH) -> dict[str, Any]:
    lock_status = focus_lock.get_lock_status()
    locked = bool(lock_status.get("locked"))
    stored = "normal"
    if persona_path.exists():
        try:
            parsed = json.loads(persona_path.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                raw = parsed.get("active_mode") or parsed.get("active_persona")
                resolved = resolve_mode_alias(str(raw)) if isinstance(raw, str) else None
                stored = resolved or "normal"
                # Migrate legacy active_persona schema automatically
                if "active_persona" in parsed or parsed.get("active_mode") != stored:
                    write_persona_mode(stored, source="migrate", persona_path=persona_path)
        except (OSError, json.JSONDecodeError):
            stored = "normal"
    else:
        write_persona_mode("normal", source="init", persona_path=persona_path)

    effective = "normal" if locked else stored
    profile = tts_profiles.get_voice_profile(effective)
    return {
        "ok": True,
        "active_mode": effective,
        "stored_mode": stored,
        "focus_lock_enforced": locked,
        "prosody": profile.to_dict(),
        "modes": [
            {"id": "normal", "label": "Normal / Boss"},
            {"id": "gf", "label": "GF"},
        ],
        "filePath": str(persona_path),
    }


def write_persona_mode(mode: str, *, source: str = "settings", persona_path: Path = PERSONA_PATH) -> dict[str, Any]:
    valid = "gf" if mode == "gf" else "normal"
    payload = {
        "active_mode": valid,
        "source": source,
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    persona_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = persona_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(persona_path)
    return payload


def mic_status_payload() -> dict[str, Any]:
    """Reports local macOS audio input availability without triggering System Events (1002)."""
    devices: list[str] = []
    source = "none"
    # Fast, non-intrusive probe via system_profiler (no microphone recording or AX prompt)
    try:
        import subprocess
        out = subprocess.check_output(
            ["/usr/sbin/system_profiler", "SPAudioDataType", "-json"],
            stderr=subprocess.DEVNULL,
            timeout=3.0,
        )
        data = json.loads(out.decode("utf-8", errors="replace"))
        for group in data.get("SPAudioDataType", []) if isinstance(data, dict) else []:
            for item in group.get("_items", []) if isinstance(group, dict) else []:
                if not isinstance(item, dict):
                    continue
                in_ch = item.get("coreaudio_device_input") or item.get("coreaudio_input_source")
                name = str(item.get("_name") or "").strip()
                if in_ch and name and name not in devices:
                    devices.append(name)
        if devices:
            source = "system_profiler"
    except Exception:
        pass
    return {
        "ok": True,
        "reachable": True,
        "has_input_device": len(devices) > 0,
        "input_devices": devices,
        "native_capture_available": _mic_capture.is_available(),
        "capturing": _mic_capture.is_active(),
        "probe_source": source,
        "voice_bus": "MayraVoiceBus",
        "system_settings_hint": "System Settings > Privacy & Security > Microphone > enable Myraa",
    }


def health_payload() -> dict[str, Any]:
    lock_status = focus_lock.get_lock_status()
    return {
        "ok": True,
        "service": "mayra-backend",
        "version": SIDECAR_VERSION,
        "pid": os.getpid(),
        "frozen": bool(getattr(sys, "frozen", False)),
        "python": sys.version.split()[0],
        "voice_bus": "MayraVoiceBus",
        "system_events_keystrokes": False,
        "focus_locked": bool(lock_status.get("locked")),
        "modules": [
            "focus_guard",
            "focus_lock",
            "yt_guard",
            "code_editor",
            "macos_shopper",
            "voice_bus",
            "tts_profiles",
        ],
    }


async def run_shopper_search_async(site: str, query: str, max_results: int = 3) -> dict[str, Any]:
    """Runs Playwright shopper search off the event loop so voice remains non-blocking."""
    worker = _get_shopper_worker()
    return await asyncio.to_thread(worker.search_and_stage_cart, site, query, max_results)


async def run_shopper_add_async(url: str, confirmed: bool = False) -> dict[str, Any]:
    """Enforces explicit confirmation gate before Add to Cart (never Buy Now / checkout)."""
    if not confirmed:
        return {
            "ok": False,
            "status": "awaiting_confirmation",
            "httpStatus": 409,
            "error": "Explicit user confirmation is required before Add to Cart.",
        }
    worker = _get_shopper_worker()
    return await asyncio.to_thread(worker.confirm_add_to_cart, url, confirmed=True)


def _json_response(handler: BaseHTTPRequestHandler, code: int, payload: dict[str, Any]) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(code)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
    handler.end_headers()
    handler.wfile.write(body)


def _read_json_body(handler: BaseHTTPRequestHandler) -> dict[str, Any]:
    length = int(handler.headers.get("Content-Length") or "0")
    if length <= 0:
        return {}
    raw = handler.rfile.read(min(length, 2 * 1024 * 1024))
    if not raw:
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}


def build_http_handler(shutdown_event: threading.Event, server_ref: dict[str, ThreadingHTTPServer]):
    class MayraSidecarHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            # Keep stdout quiet except structured startup/shutdown logs
            return

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.end_headers()

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path in ("/health", "/api/health"):
                _json_response(self, 200, health_payload())
                return
            if path == "/api/mic/status":
                _json_response(self, 200, mic_status_payload())
                return
            if path == "/api/mic/capture/chunks":
                qs = parse_qs(urlparse(self.path).query)
                try:
                    since = int((qs.get("since") or ["0"])[0])
                except ValueError:
                    since = 0
                _json_response(self, 200, _mic_capture.read_chunks(since))
                return
            if path == "/api/config":
                cfg = tts_profiles.load_config()
                _json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "calibrated": bool(cfg.get("calibrated")),
                        "config": cfg,
                        "profiles": tts_profiles.list_voice_profiles(),
                    },
                )
                return
            if path == "/api/persona":
                _json_response(self, 200, read_persona_state())
                return
            if path == "/api/focus/status":
                cfg = focus_guard.load_focus_config()
                lock = focus_lock.get_lock_status()
                win = focus_guard.active_study_window(cfg)
                _json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "enabled": bool(cfg.get("focus_enabled") or cfg.get("enabled") or lock.get("locked")),
                        "active_window": win,
                        **lock,
                    },
                )
                return
            if path == "/api/voice/status":
                _json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "voice_bus": "MayraVoiceBus",
                        "active": voice_bus.get_voice_bus().get_active(),
                    },
                )
                return
            _json_response(self, 404, {"ok": False, "error": f"Unknown endpoint: {path}"})

        def do_POST(self) -> None:
            path = urlparse(self.path).path
            body = _read_json_body(self)

            if path == "/shutdown":
                _mic_capture.stop()
                voice_bus.get_voice_bus().stop()
                _close_shopper_worker()
                shutdown_event.set()
                _json_response(self, 200, {"ok": True, "status": "shutting_down"})
                srv = server_ref.get("server")
                if srv is not None:
                    threading.Thread(target=srv.shutdown, daemon=True).start()
                return

            if path == "/api/mic/capture/start":
                res = _mic_capture.start()
                _json_response(self, 200 if res.get("ok") else 503, res)
                return

            if path == "/api/mic/capture/stop":
                _json_response(self, 200, _mic_capture.stop())
                return

            if path == "/api/config/calibration":
                cfg = tts_profiles.set_calibrated(bool(body.get("calibrated", True)))
                _json_response(self, 200, {"ok": True, "calibrated": bool(cfg.get("calibrated")), "config": cfg})
                return

            if path == "/api/persona":
                requested = resolve_mode_alias(str(body.get("mode") or ""))
                if requested not in ALLOWED_MODES:
                    _json_response(
                        self,
                        400,
                        {"ok": False, "error": 'Unsupported mode. Use "normal" (Normal / Boss) or "gf".'},
                    )
                    return
                lock = focus_lock.get_lock_status()
                if lock.get("locked") and requested == "gf":
                    # Enforce Normal / Boss during active focus_lock
                    _json_response(
                        self,
                        200,
                        {**read_persona_state(), "note": "focus_lock active — staying in Normal / Boss mode."},
                    )
                    return
                write_persona_mode(requested, source=str(body.get("source") or "settings"))
                _json_response(self, 200, read_persona_state())
                return

            if path == "/api/focus/toggle":
                enabled = bool(body.get("enabled", True))
                lock = focus_lock.get_lock_status()
                if not enabled and lock.get("locked"):
                    msg = f"Focus Mode locked for {lock.get('remaining_human')}. Early disable is blocked."
                    voice_bus.get_voice_bus().speak(
                        msg,
                        owner="focus_guard",
                        mode="normal",
                        focus_locked=True,
                        dry_run=bool(body.get("dry_run", False)),
                    )
                    _json_response(
                        self,
                        423,
                        {"ok": False, "errorCode": "FOCUS_LOCKED", "error": msg, "speechText": msg, **lock},
                    )
                    return
                focus_guard.save_focus_config({"enabled": enabled, "focus_enabled": enabled})
                _json_response(self, 200, {"ok": True, "enabled": enabled, **focus_lock.get_lock_status()})
                return

            if path == "/api/focus/lock":
                expr = str(body.get("until") or body.get("duration") or "1 hour")
                try:
                    res = focus_lock.lock_focus(expr, source=str(body.get("source") or "sidecar"))
                    # Auto-switch persona to Normal / Boss when focus_lock engages
                    write_persona_mode("normal", source="focus_lock")
                    _json_response(self, 200, {**res, "active_mode": "normal"})
                except ValueError as exc:
                    _json_response(self, 400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/focus/emergency-unlock":
                token = str(body.get("confirm_token") or body.get("token") or "")
                reason = str(body.get("reason") or "sidecar override")
                res = focus_lock.emergency_override_unlock(token, reason=reason)
                _json_response(self, 200 if res.get("ok") else 403, res)
                return

            if path == "/api/focus/yt-check":
                url = str(body.get("url") or "")
                if not url:
                    _json_response(self, 400, {"ok": False, "error": "Missing YouTube url."})
                    return
                cfg = focus_guard.load_focus_config()
                res = yt_guard.check_youtube_video(url, config=cfg)
                _json_response(self, 200, {"ok": True, **res})
                return

            if path == "/api/editor/write":
                res = code_editor.write_code_file(
                    str(body.get("path") or ""),
                    str(body.get("content") or ""),
                    editor=str(body.get("editor") or "vscode"),
                    line=int(body.get("line") or 1),
                    open_editor=bool(body.get("open_editor", True)),
                )
                _json_response(self, 200 if res.get("ok") else 400, res)
                return

            if path == "/api/editor/patch":
                res = code_editor.patch_code_file(
                    str(body.get("path") or ""),
                    str(body.get("old_snippet") or ""),
                    str(body.get("new_snippet") or ""),
                    editor=str(body.get("editor") or "vscode"),
                    open_editor=bool(body.get("open_editor", True)),
                )
                _json_response(self, 200 if res.get("ok") else 400, res)
                return

            if path == "/api/editor/undo":
                res = code_editor.undo_code_backup(str(body.get("path") or ""))
                _json_response(self, 200 if res.get("ok") else 400, res)
                return

            if path == "/api/shopper/search":
                site = str(body.get("site") or "amazon")
                query = str(body.get("query") or "")
                max_results = int(body.get("max_results") or 3)
                res = asyncio.run(run_shopper_search_async(site, query, max_results))
                _json_response(self, 200 if res.get("ok") else 400, res)
                return

            if path == "/api/shopper/add":
                url = str(body.get("url") or "")
                confirmed = bool(body.get("confirmed", False))
                res = asyncio.run(run_shopper_add_async(url, confirmed=confirmed))
                code = int(res.pop("httpStatus", 200 if res.get("ok") else 400))
                _json_response(self, code, res)
                return

            if path == "/api/voice/speak":
                lock = focus_lock.get_lock_status()
                persona = read_persona_state()
                mode = str(body.get("mode") or persona.get("active_mode") or "normal")
                res = voice_bus.get_voice_bus().speak(
                    str(body.get("text") or ""),
                    owner=str(body.get("owner") or "narrator"),
                    profile_name=str(body.get("profile") or mode),
                    mode=mode,
                    focus_locked=bool(lock.get("locked")),
                    utterance_id=body.get("utterance_id"),
                    wait=bool(body.get("wait", False)),
                    dry_run=bool(body.get("dry_run", False)),
                )
                _json_response(self, 200 if res.get("ok") or res.get("fallbackToCaptions") else 400, res)
                return

            if path == "/api/voice/stop":
                res = voice_bus.get_voice_bus().stop(body.get("utterance_id"))
                _json_response(self, 200, res)
                return

            _json_response(self, 404, {"ok": False, "error": f"Unknown endpoint: {path}"})

    return MayraSidecarHandler


def serve_http(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT) -> int:
    shutdown_event = threading.Event()
    server_ref: dict[str, ThreadingHTTPServer] = {}
    handler_cls = build_http_handler(shutdown_event, server_ref)
    server = ThreadingHTTPServer((host, port), handler_cls)
    server_ref["server"] = server

    def _handle_signal(signum: int, _frame: Any) -> None:
        if not shutdown_event.is_set():
            shutdown_event.set()
            _mic_capture.stop()
            voice_bus.get_voice_bus().stop()
            _close_shopper_worker()
            threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    print(
        json.dumps(
            {
                "event": "sidecar_ready",
                "host": host,
                "port": port,
                "url": f"http://{host}:{port}",
                **health_payload(),
            }
        ),
        flush=True,
    )
    try:
        server.serve_forever(poll_interval=0.25)
    finally:
        _mic_capture.stop()
        voice_bus.get_voice_bus().stop()
        _close_shopper_worker()
        server.server_close()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Myraa modular Python sidecar for Tauri v2.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("health")

    serve_p = sub.add_parser("serve")
    serve_p.add_argument("--host", default=DEFAULT_HOST)
    serve_p.add_argument("--port", type=int, default=DEFAULT_PORT)

    yt_p = sub.add_parser("yt-check")
    yt_p.add_argument("--url", required=True)

    voice_p = sub.add_parser("speak")
    voice_p.add_argument("--text", required=True)
    voice_p.add_argument("--owner", default="narrator")
    voice_p.add_argument("--mode", default="normal", choices=ALLOWED_MODES)
    voice_p.add_argument("--dry-run", action="store_true")

    sub.add_parser("persona")
    sub.add_parser("config")

    args = parser.parse_args(argv)
    if args.command == "health":
        print(json.dumps(health_payload(), indent=2))
        return 0
    if args.command == "persona":
        print(json.dumps(read_persona_state(), indent=2))
        return 0
    if args.command == "config":
        cfg = tts_profiles.load_config()
        print(json.dumps({"ok": True, "calibrated": bool(cfg.get("calibrated")), "config": cfg}, indent=2))
        return 0
    if args.command == "yt-check":
        res = yt_guard.check_youtube_video(args.url, config=focus_guard.load_focus_config())
        print(json.dumps({"ok": True, **res}, indent=2))
        return 0
    if args.command == "speak":
        lock = focus_lock.get_lock_status()
        res = voice_bus.get_voice_bus().speak(
            args.text,
            owner=args.owner,
            mode=args.mode,
            focus_locked=bool(lock.get("locked")),
            dry_run=args.dry_run,
        )
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0 if res.get("ok") else 1
    return serve_http(host=args.host, port=args.port)


if __name__ == "__main__":
    raise SystemExit(main())
