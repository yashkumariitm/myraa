#!/usr/bin/env python3
"""Unit tests for modular Python sidecar (`scripts/main.py`) and `scripts/voice_bus.py`."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import main as sidecar_main
import voice_bus


class FakeProc:
    def __init__(self, pid: int = 12345) -> None:
        self.pid = pid
        self.terminated = False
        self._rc: int | None = None

    def poll(self) -> int | None:
        return self._rc

    def terminate(self) -> None:
        self.terminated = True
        self._rc = 0

    def kill(self) -> None:
        self.terminated = True
        self._rc = -9

    def wait(self, timeout: float | None = None) -> int:
        self._rc = 0 if self._rc is None else self._rc
        return self._rc


class VoiceBusAndSidecarTests(unittest.TestCase):
    def test_single_voice_bus_terminates_previous_utterance_and_sanitizes_normal(self) -> None:
        procs: list[FakeProc] = []

        def fake_runner(_cmd: list[str]) -> FakeProc:
            p = FakeProc(pid=100 + len(procs))
            procs.append(p)
            return p

        bus = voice_bus.MayraVoiceBus(say_runner=fake_runner)  # type: ignore[arg-type]
        r1 = bus.speak("Haan baby, kaam start kar rahi hoon", owner="narrator", mode="normal")
        self.assertTrue(r1["ok"])
        self.assertIn("Boss", r1["text"])
        self.assertNotIn("baby", r1["text"].lower())
        self.assertFalse(procs[0].terminated)

        # Second utterance immediately kills first so two voices never overlap
        r2 = bus.speak("Focus warning countdown", owner="focus_guard", mode="gf", focus_locked=True)
        self.assertTrue(r2["ok"])
        self.assertTrue(procs[0].terminated)
        self.assertEqual(r2["effective_mode"], "normal")
        self.assertTrue(r2["focus_lock_enforced"])

        bus.stop()
        self.assertTrue(procs[1].terminated)
        self.assertIsNone(bus.get_active())

    def test_resolve_mode_alias_rejects_legacy_modes(self) -> None:
        self.assertEqual(sidecar_main.resolve_mode_alias("normal"), "normal")
        self.assertEqual(sidecar_main.resolve_mode_alias("boss mode"), "normal")
        self.assertEqual(sidecar_main.resolve_mode_alias("gf"), "gf")
        self.assertIsNone(sidecar_main.resolve_mode_alias("friend"))
        self.assertIsNone(sidecar_main.resolve_mode_alias("mentor"))
        self.assertIsNone(sidecar_main.resolve_mode_alias("companion"))

    def test_shopper_add_requires_explicit_confirmation(self) -> None:
        res = asyncio.run(sidecar_main.run_shopper_add_async("https://www.amazon.in/dp/B0TEST1234", confirmed=False))
        self.assertFalse(res["ok"])
        self.assertEqual(res["status"], "awaiting_confirmation")
        self.assertEqual(res["httpStatus"], 409)

    def test_sidecar_http_health_and_persona_validation(self) -> None:
        evt = threading.Event()
        ref: dict[str, ThreadingHTTPServer] = {}
        server = ThreadingHTTPServer(("127.0.0.1", 0), sidecar_main.build_http_handler(evt, ref))
        ref["server"] = server
        port = server.server_address[1]
        th = threading.Thread(target=server.serve_forever, daemon=True)
        th.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=3) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(data["ok"])
                self.assertEqual(data["service"], "mayra-backend")
                self.assertFalse(data["system_events_keystrokes"])
                self.assertIn("focus_lock", data["modules"])
                self.assertIn("macos_shopper", data["modules"])

            # Mic status endpoint reports readiness without System Events
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/mic/status", timeout=3) as resp:
                mdata = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(mdata["ok"])
                self.assertTrue(mdata["reachable"])
                self.assertIn("native_capture_available", mdata)
                self.assertEqual(mdata["voice_bus"], "MayraVoiceBus")
                self.assertIn("Microphone", mdata["system_settings_hint"])

            # Stop endpoint is always safe even when idle
            req_stop = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/mic/capture/stop",
                data=b"{}",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req_stop, timeout=3) as resp:
                stop_data = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(stop_data["ok"])
                self.assertFalse(stop_data["active"])

            # Legacy mode must return HTTP 400
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/persona",
                data=json.dumps({"mode": "mentor"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req, timeout=3)
            self.assertEqual(ctx.exception.code, 400)

            # Dry-run voice speak route enforces single MayraVoiceBus
            req_v = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/voice/speak",
                data=json.dumps({"text": "Hello jaan", "mode": "normal", "dry_run": True}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req_v, timeout=3) as resp:
                vdata = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(vdata["ok"])
                self.assertEqual(vdata["voice_bus"], "MayraVoiceBus")
                self.assertIn("Boss", vdata["text"])
                self.assertNotIn("jaan", vdata["text"].lower())

            # Clean shutdown endpoint
            req_s = urllib.request.Request(
                f"http://127.0.0.1:{port}/shutdown",
                data=b"{}",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req_s, timeout=3) as resp:
                sdata = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(sdata["ok"])
                self.assertTrue(evt.is_set())
        finally:
            server.shutdown()
            server.server_close()

    def test_persona_migration_drops_legacy_key(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "persona.json"
            p.write_text(json.dumps({"active_persona": "companion"}), encoding="utf-8")
            state = sidecar_main.read_persona_state(p)
            self.assertEqual(state["active_mode"], "normal")
            saved = json.loads(p.read_text(encoding="utf-8"))
            self.assertEqual(saved["active_mode"], "normal")
            self.assertNotIn("active_persona", saved)


if __name__ == "__main__":
    unittest.main()
