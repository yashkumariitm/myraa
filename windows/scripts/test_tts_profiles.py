import tempfile
import unittest
from pathlib import Path

from scripts import tts_profiles


class TestTtsProfilesAndCalibration(unittest.TestCase):
    def test_calibration_and_normal_presets(self):
        cal = tts_profiles.get_voice_profile("calibration")
        self.assertAlmostEqual(cal.rate, 0.82, places=2)
        self.assertLess(cal.pitch, 0.0)
        self.assertEqual(cal.pulse, "gentle")

        normal = tts_profiles.get_voice_profile("normal")
        self.assertAlmostEqual(normal.rate, 1.0, places=2)
        self.assertEqual(normal.pitch, 0.0)

        # Unknown profile safely resolves to normal
        self.assertEqual(tts_profiles.get_voice_profile("nonexistent").name, "normal")

    def test_config_persistence_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = Path(tmp) / "config.json"
            self.assertFalse(tts_profiles.is_calibrated(cfg_path))
            tts_profiles.save_config({"customFlag": "keep-me"}, config_path=cfg_path)
            saved = tts_profiles.set_calibrated(True, config_path=cfg_path)
            self.assertTrue(saved["calibrated"])
            self.assertTrue(tts_profiles.is_calibrated(cfg_path))
            self.assertEqual(saved["customFlag"], "keep-me")

    def test_safe_fallback_from_calibration_to_normal_and_captions(self):
        # Falls back from calibration -> normal when engine rejects rate/pitch override
        calls = []

        def flaky_synth(text, profile):
            calls.append(profile.name)
            if profile.name == "calibration":
                raise RuntimeError("Rate/pitch override unsupported")
            return {"ok": True, "engine": "mock"}

        res = tts_profiles.synthesize_with_profile_fallback(
            "Hello galaxy",
            profile_name="calibration",
            synthesizer=flaky_synth,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(calls, ["calibration", "normal"])
        self.assertTrue(res["fallbackUsed"])
        self.assertEqual(res["profileUsed"], "normal")
        self.assertEqual(res["pulse"], "gentle")

        # When both fail, degrades gracefully to live captions instead of raising
        cap = tts_profiles.synthesize_with_profile_fallback(
            "Fallback caption line",
            profile_name="calibration",
            synthesizer=lambda _t, _p: {"ok": False, "error": "TTS offline"},
        )
        self.assertFalse(cap["ok"])
        self.assertTrue(cap["fallbackToCaptions"])
        self.assertEqual(cap["text"], "Fallback caption line")


if __name__ == "__main__":
    unittest.main()
