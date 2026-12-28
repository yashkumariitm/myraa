import io
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from scripts import screen_stream


def _make_jpeg(color: tuple[int, int, int], size: tuple[int, int] = (1920, 1080)) -> bytes:
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return buf.getvalue()


class TestScreenStream(unittest.TestCase):
    def test_resize_deduplicate_and_privacy_pause(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            frame_a = _make_jpeg((20, 40, 80), (1920, 1080))
            frame_b = _make_jpeg((180, 60, 120), (1920, 1080))
            events: list[dict] = []
            state = {"app": "Visual Studio Code", "title": "App.tsx", "bytes": frame_a}

            streamer = screen_stream.ScreenStreamer(
                out_dir=out_dir,
                max_width=1280,
                fps=1.0,
                pause_on_sensitive_app=True,
                capture_fn=lambda: (state["bytes"], None),
                context_fn=lambda: (state["app"], state["title"]),
                emit_fn=events.append,
            )

            # 1. First frame resized <= 1280px and written to latest_frame.jpg
            r1 = streamer.capture_once()
            self.assertTrue(r1["ok"])
            self.assertFalse(r1["skipped"])
            self.assertEqual(r1["width"], 1280)
            self.assertEqual(r1["height"], 720)
            self.assertTrue(streamer.latest_frame_path.exists())

            # 2. Identical frame skipped via hash deduplication
            r2 = streamer.capture_once()
            self.assertTrue(r2["ok"])
            self.assertTrue(r2["skipped"])
            self.assertEqual(r2["reason"], "duplicate_frame")
            self.assertEqual(streamer.duplicates_skipped, 1)

            # 3. Switching to a password manager pauses and deletes latest_frame.jpg
            state["app"] = "1Password"
            state["title"] = "Vault"
            r3 = streamer.capture_once()
            self.assertTrue(r3["skipped"])
            self.assertEqual(r3["reason"], "sensitive_app")
            self.assertFalse(streamer.latest_frame_path.exists())
            self.assertTrue(any(e["event"] == "share_paused" for e in events))

            # 4. Private browser tab also pauses capture
            state["app"] = "Brave Browser"
            state["title"] = "New Incognito Tab"
            r4 = streamer.capture_once()
            self.assertTrue(r4["skipped"])
            self.assertEqual(r4["reason"], "sensitive_app")

            # 5. Returning to safe app resumes and emits new frame_update
            state["app"] = "Visual Studio Code"
            state["title"] = "index.ts"
            state["bytes"] = frame_b
            r5 = streamer.capture_once()
            self.assertTrue(r5["ok"])
            self.assertFalse(r5["skipped"])
            self.assertTrue(any(e["event"] == "share_resumed" for e in events))
            self.assertEqual(streamer.frames_sent, 2)


if __name__ == "__main__":
    unittest.main()
