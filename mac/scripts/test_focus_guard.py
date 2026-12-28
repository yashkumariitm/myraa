import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path

from scripts import focus_guard as fg


class TestFocusGuard(unittest.TestCase):
    def test_domain_allowlist_protects_iitm_dsa_and_docs(self):
        cfg = fg.DEFAULT_FOCUS_CONFIG
        for url in (
            "https://study.iitm.ac.in/ds/course_pages/BSCS1001.html",
            "https://discourse.onlinedegree.iitm.ac.in/t/week-4/123",
            "https://leetcode.com/problems/two-sum/",
            "https://docs.python.org/3/library/asyncio.html",
            "https://github.com/google/gemini",
        ):
            self.assertEqual(fg.evaluate_url_access(url, cfg)["status"], "allowed", url)

        for url in (
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://www.instagram.com/reels/",
            "https://www.reddit.com/r/memes/",
        ):
            self.assertEqual(fg.evaluate_url_access(url, cfg)["status"], "blocked", url)

    def test_study_window_schedule_detection(self):
        cfg = fg.DEFAULT_FOCUS_CONFIG
        # 10:15 AM falls inside Morning Study (09:00-12:00)
        in_win = fg.active_study_window(cfg, dt.datetime(2026, 12, 24, 10, 15))
        self.assertIsNotNone(in_win)
        self.assertEqual(in_win["label"], "Morning Study")
        # 15:00 is outside windows
        self.assertIsNone(fg.active_study_window(cfg, dt.datetime(2026, 12, 24, 15, 0)))

    def test_10s_countdown_graceful_quit_and_cancel_on_switch(self):
        events = []
        quits = []
        with tempfile.TemporaryDirectory() as tmp:
            engine = fg.FocusGuardEngine(
                config_path=Path(tmp) / "focus_config.json",
                log_path=Path(tmp) / "focus_events.jsonl",
                emit_fn=events.append,
                quit_fn=lambda app: (quits.append(app), {"ok": True, "app": app, "method": "apple_event_quit"})[1],
            )
            engine.set_enabled(True)

            # Start warning on blocked app Discord at t=0
            e0 = engine.tick(0.0, "Discord")
            self.assertEqual(e0["event"], "focus_warning")
            self.assertEqual(e0["secondsLeft"], 10)
            self.assertEqual(quits, [])

            # Switching back to Code cancels pending quit cleanly
            engine.tick(4.0, "Visual Studio Code")
            self.assertIsNone(engine.pending)
            self.assertEqual(quits, [])

            # Re-open Discord and let 10s expire -> graceful quit invoked
            engine.tick(10.0, "Discord")
            self.assertEqual(quits, [])
            engine.tick(15.0, "Discord")
            self.assertEqual(quits, [])
            ef = engine.tick(20.1, "Discord")
            self.assertEqual(ef["event"], "focus_enforced")
            self.assertEqual(quits, ["Discord"])

            # Verify audit log persisted
            lines = (Path(tmp) / "focus_events.jsonl").read_text(encoding="utf-8").splitlines()
            self.assertTrue(any("app_quit_enforced" in l for l in lines))

    def test_break_slot_and_emergency_unlock_cooldown(self):
        with tempfile.TemporaryDirectory() as tmp:
            log_file = Path(tmp) / "focus_events.jsonl"
            engine = fg.FocusGuardEngine(
                config_path=Path(tmp) / "focus_config.json",
                log_path=log_file,
                emit_fn=lambda _e: None,
            )
            engine.set_enabled(True)

            # Break slot pauses enforcement
            brk = engine.start_break(100.0, minutes=10)
            self.assertTrue(brk["ok"])
            self.assertFalse(engine.is_enforcing(200.0)[0])
            self.assertTrue(engine.is_enforcing(800.0)[0])

            # Emergency unlock succeeds once and enforces cooldown afterward
            u1 = engine.request_emergency_unlock(900.0, reason="urgent prod fix")
            self.assertTrue(u1["ok"])
            self.assertFalse(engine.is_enforcing(1000.0)[0])

            u2 = engine.request_emergency_unlock(1100.0, reason="second try")
            self.assertFalse(u2["ok"])
            self.assertEqual(u2["errorCode"], "COOLDOWN_ACTIVE")
            self.assertGreater(u2["cooldownRemainingSeconds"], 0)

            logged = [json.loads(line) for line in log_file.read_text(encoding="utf-8").splitlines()]
            self.assertTrue(any(r["event"] == "emergency_unlock" and r["reason"] == "urgent prod fix" for r in logged))

    def test_never_quits_protected_apps(self):
        for app in ("Finder", "Terminal", "Visual Studio Code", "Antigravity IDE", "Myraa"):
            res = fg.quit_app_gracefully(app, runner=lambda _c: (0, ""))
            self.assertFalse(res["ok"])
            self.assertTrue(res["skipped"])


if __name__ == "__main__":
    unittest.main()
