import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path

from scripts import focus_lock as fl


class TestFocusLock(unittest.TestCase):
    def test_parse_hindi_duration_and_clock_times(self):
        tz = dt.timezone(dt.timedelta(hours=5, minutes=30))
        now = dt.datetime(2026, 12, 24, 17, 0, 0, tzinfo=tz)

        # 2 ghante ke liye -> 19:00
        d1 = fl.parse_lock_until("2 ghante ke liye focus lock on", now=now)
        self.assertEqual(d1, now + dt.timedelta(hours=2))

        # 10:30 baje tak -> 22:30 (since 10:30 AM already passed, picks 10:30 PM same day)
        d2 = fl.parse_lock_until("10:30 baje tak focus mode lock kar do", now=now)
        self.assertEqual((d2.hour, d2.minute), (22, 30))

        # 90 minutes -> +90m
        d3 = fl.parse_lock_until("90 min", now=now)
        self.assertEqual(d3, now + dt.timedelta(minutes=90))

    def test_lock_persist_and_explicit_audit_escape_only(self):
        tz = dt.timezone(dt.timedelta(hours=5, minutes=30))
        now = dt.datetime(2026, 12, 24, 17, 0, 0, tzinfo=tz)

        with tempfile.TemporaryDirectory() as tmp:
            cfg_p = Path(tmp) / "focus_config.json"
            audit_p = Path(tmp) / "focus_audit.log"
            ovr_p = Path(tmp) / "EMERGENCY_UNLOCK"

            res = fl.lock_focus("2 hours", config_path=cfg_p, audit_path=audit_p, now=now)
            self.assertTrue(res["ok"])
            self.assertTrue(res["locked"])
            self.assertEqual(res["hudBadge"], "LOCKED")

            st = fl.get_lock_status(config_path=cfg_p, override_file=ovr_p, audit_path=audit_p, now=now + dt.timedelta(minutes=30))
            self.assertTrue(st["locked"])
            self.assertEqual(st["focus_enabled"], True)
            self.assertGreater(st["remaining_seconds"], 5000)

            # Wrong token rejected & audited
            bad = fl.emergency_override_unlock("WRONG", config_path=cfg_p, audit_path=audit_p)
            self.assertFalse(bad["ok"])
            self.assertEqual(bad["errorCode"], "INVALID_OVERRIDE_TOKEN")

            # Still locked
            self.assertTrue(fl.get_lock_status(config_path=cfg_p, override_file=ovr_p, audit_path=audit_p, now=now)["locked"])

            # Valid CLI override unlocks and writes audit log
            good = fl.emergency_override_unlock(
                fl.OVERRIDE_TOKEN,
                reason="urgent server outage",
                method="cli",
                config_path=cfg_p,
                audit_path=audit_p,
            )
            self.assertTrue(good["ok"])
            self.assertFalse(good["locked"])

            audit_lines = [json.loads(line) for line in audit_p.read_text(encoding="utf-8").splitlines()]
            self.assertTrue(any(l["event"] == "focus_locked" for l in audit_lines))
            self.assertTrue(any(l["event"] == "emergency_unlock_rejected" for l in audit_lines))
            self.assertTrue(any(l["event"] == "emergency_unlock_override" and l["reason"] == "urgent server outage" for l in audit_lines))

    def test_file_drop_override_unlocks_and_removes_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_p = Path(tmp) / "focus_config.json"
            audit_p = Path(tmp) / "focus_audit.log"
            ovr_p = Path(tmp) / "EMERGENCY_UNLOCK"

            fl.lock_focus("2 hours", config_path=cfg_p, audit_path=audit_p)
            ovr_p.write_text(fl.OVERRIDE_TOKEN, encoding="utf-8")
            st = fl.get_lock_status(config_path=cfg_p, override_file=ovr_p, audit_path=audit_p)
            self.assertFalse(st["locked"])
            self.assertFalse(ovr_p.exists())


if __name__ == "__main__":
    unittest.main()
