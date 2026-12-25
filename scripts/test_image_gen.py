import asyncio
import base64
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import image_gen

TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
TINY_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x01\x00H\x00H\x00\x00\xff\xd9"


class TestImageGenAsync(unittest.TestCase):
    def test_generate_image_primary_success_and_emits_phases(self):
        events = []

        async def fake_gemini(prompt, ratio, w, h, timeout_s):
            await asyncio.sleep(0)
            return TINY_PNG, "image/png", "configured-gemini-model"

        with tempfile.TemporaryDirectory() as tmp:
            res = asyncio.run(
                image_gen.generate_image(
                    "neon cyberpunk mumbai street",
                    size="1024x1024",
                    out_dir=Path(tmp),
                    emit_fn=events.append,
                    providers_override=[("gemini", fake_gemini)],
                )
            )
            self.assertEqual(res["status"], "ok")
            self.assertTrue(res["url"].startswith("/images/"))
            self.assertTrue(Path(res["file_path"]).exists())
            self.assertFalse(res["fallback_used"])
            phases = [e["phase"] for e in events]
            for expected in ("intent", "resolve", "launch", "rendering", "done"):
                self.assertIn(expected, phases)

    def test_404_maps_to_model_not_found_and_does_not_retry(self):
        calls = {"n": 0}

        async def fail_404(prompt, ratio, w, h, timeout_s):
            calls["n"] += 1
            raise image_gen.ImageGenHttpError(
                404,
                '{"error":{"code":404,"message":"models/bad-model is not found"}}',
            )

        with tempfile.TemporaryDirectory() as tmp:
            res = asyncio.run(
                image_gen.generate_image(
                    "space cat",
                    out_dir=Path(tmp),
                    providers_override=[("gemini", fail_404)],
                    backoff_schedule=(0.0, 0.0),
                )
            )
            self.assertEqual(res["status"], "error")
            self.assertEqual(res["error_code"], "MODEL_NOT_FOUND")
            self.assertEqual(calls["n"], 1)
            self.assertIn("models/bad-model is not found", res["error"])
            self.assertNotIn("{", res["error"])

    def test_transient_429_and_503_retry_with_short_backoff(self):
        calls = {"n": 0}
        sleeps = []

        async def fake_sleep(dt: float):
            sleeps.append(dt)

        async def flaky_provider(prompt, ratio, w, h, timeout_s):
            calls["n"] += 1
            if calls["n"] == 1:
                raise image_gen.ImageGenHttpError(429, "Rate limited")
            if calls["n"] == 2:
                raise image_gen.ImageGenHttpError(503, "Service temporarily unavailable")
            return TINY_JPEG, "image/jpeg", "flaky-ok"

        with tempfile.TemporaryDirectory() as tmp:
            res = asyncio.run(
                image_gen.generate_image(
                    "golden hour beach",
                    out_dir=Path(tmp),
                    providers_override=[("gemini", flaky_provider)],
                    backoff_schedule=(0.1, 0.2),
                    sleep_fn=fake_sleep,
                )
            )
            self.assertEqual(res["status"], "ok")
            self.assertEqual(calls["n"], 3)
            self.assertEqual(sleeps, [0.1, 0.2])
            self.assertTrue(res["url"].endswith(".jpg"))

    def test_validate_image_response_checks_status_ctype_and_magic_bytes(self):
        self.assertEqual(
            image_gen.validate_image_response(200, {"content-type": "image/jpeg"}, TINY_JPEG, provider="pollinations"),
            "image/jpeg",
        )
        with self.assertRaises(image_gen.ImageGenHttpError) as ctx_502:
            image_gen.validate_image_response(502, {"content-type": "image/jpeg"}, TINY_JPEG, provider="pollinations")
        self.assertEqual(ctx_502.exception.status_code, 502)

        with self.assertRaises(image_gen.ImageGenError):
            image_gen.validate_image_response(200, {"content-type": "text/html"}, b"<html>err</html>", provider="pollinations")

        with self.assertRaises(image_gen.ImageGenError):
            image_gen.validate_image_response(200, {"content-type": "image/png"}, b"not really a png!", provider="pollinations")

    def test_sanitize_error_message_blocks_jfif_and_binary_dump(self):
        clean = image_gen.sanitize_error_message(TINY_JPEG, fallback="Invalid image response.")
        self.assertEqual(clean, "Invalid image response.")
        clean_str = image_gen.sanitize_error_message("\ufffd\ufffd\ufffd\x00JFIF\x00\x01binary garbage", fallback="Clean fallback.")
        self.assertEqual(clean_str, "Clean fallback.")

    def test_gemini_uses_env_var_model_and_never_hardcodes_imagen_3(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-key", "GEMINI_IMAGE_MODEL": ""}, clear=False):
            with self.assertRaises(image_gen.ImageGenError) as ctx:
                asyncio.run(image_gen._call_gemini_image("hi", "1:1", 1024, 1024, 5.0))
            self.assertEqual(ctx.exception.error_code, "MODEL_NOT_FOUND")
            self.assertIn("GEMINI_IMAGE_MODEL", ctx.exception.clean_message)


if __name__ == "__main__":
    unittest.main()
