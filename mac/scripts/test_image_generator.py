import base64
import json
import tempfile
import unittest
from pathlib import Path

from scripts import image_generator

# Minimal valid 1x1 PNG bytes
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


class TestImageGenerator(unittest.TestCase):
    def test_detect_image_intent_english_and_hinglish(self):
        self.assertEqual(
            image_generator.detect_image_intent("Generate an image of a cyberpunk Tokyo alley at night"),
            "a cyberpunk Tokyo alley at night",
        )
        self.assertEqual(
            image_generator.detect_image_intent("draw a cute golden retriever puppy"),
            "a cute golden retriever puppy",
        )
        self.assertEqual(
            image_generator.detect_image_intent("ek image banao sunset over Himalayas"),
            "sunset over Himalayas",
        )
        self.assertEqual(
            image_generator.detect_image_intent("neon car ka wallpaper bana do"),
            "neon car",
        )
        self.assertEqual(
            image_generator.detect_image_intent("/img minimalist coffee mug"),
            "minimalist coffee mug",
        )
        self.assertIsNone(image_generator.detect_image_intent("What is the weather today?"))
        self.assertIsNone(image_generator.detect_image_intent("Tell me a joke"))

    def test_openai_provider_saves_b64_image(self):
        captured = {}

        def fake_transport(req, timeout_s):
            captured["url"] = req.full_url
            captured["auth"] = req.headers.get("Authorization")
            captured["body"] = json.loads(req.data.decode("utf-8"))
            payload = {
                "data": [
                    {
                        "b64_json": base64.b64encode(TINY_PNG).decode("ascii"),
                        "revised_prompt": "A serene mountain lake at dawn.",
                    }
                ]
            }
            return json.dumps(payload).encode("utf-8"), {"content-type": "application/json"}

        with tempfile.TemporaryDirectory() as tmp:
            providers = {
                "openai": image_generator.OpenAIImageProvider(api_key="sk-test", transport=fake_transport),
                "stability": image_generator.StabilityImageProvider(api_key="", transport=fake_transport),
                "gemini": image_generator.GeminiImagenProvider(api_key="", transport=fake_transport),
            }
            res = image_generator.generate_image(
                "mountain lake at dawn",
                provider="auto",
                size="1792x1024",
                style="vivid",
                out_dir=Path(tmp),
                providers_override=providers,
            )
            self.assertTrue(res.ok)
            self.assertEqual(res.provider, "openai")
            self.assertEqual(res.revised_prompt, "A serene mountain lake at dawn.")
            self.assertEqual(res.width, 1)
            self.assertEqual(res.height, 1)
            self.assertTrue(Path(res.file_path).exists())
            self.assertEqual(Path(res.file_path).read_bytes(), TINY_PNG)
            self.assertEqual(captured["body"]["size"], "1792x1024")
            self.assertEqual(captured["body"]["style"], "vivid")

    def test_stability_provider_sends_multipart_and_saves_image(self):
        captured = {}

        def fake_transport(req, timeout_s):
            captured["url"] = req.full_url
            captured["content_type"] = req.headers.get("Content-type", "")
            captured["body"] = req.data.decode("utf-8")
            return TINY_PNG, {"content-type": "image/png"}

        with tempfile.TemporaryDirectory() as tmp:
            providers = {
                "openai": image_generator.OpenAIImageProvider(api_key="", transport=fake_transport),
                "stability": image_generator.StabilityImageProvider(api_key="sk-stab", transport=fake_transport),
                "gemini": image_generator.GeminiImagenProvider(api_key="", transport=fake_transport),
            }
            res = image_generator.generate_image(
                "astronaut riding a horse",
                provider="stability",
                aspect_ratio="16:9",
                negative_prompt="blurry, low quality",
                out_dir=Path(tmp),
                providers_override=providers,
            )
            self.assertTrue(res.ok)
            self.assertEqual(res.provider, "stability")
            self.assertIn("multipart/form-data; boundary=", captured["content_type"])
            self.assertIn("16:9", captured["body"])
            self.assertIn("blurry, low quality", captured["body"])
            self.assertTrue(Path(res.file_path).exists())

    def test_gemini_imagen_provider_saves_image(self):
        def fake_transport(req, timeout_s):
            payload = {
                "predictions": [
                    {
                        "bytesBase64Encoded": base64.b64encode(TINY_PNG).decode("ascii"),
                        "mimeType": "image/png",
                    }
                ]
            }
            return json.dumps(payload).encode("utf-8"), {"content-type": "application/json"}

        with tempfile.TemporaryDirectory() as tmp:
            providers = {
                "openai": image_generator.OpenAIImageProvider(api_key="", transport=fake_transport),
                "stability": image_generator.StabilityImageProvider(api_key="", transport=fake_transport),
                "gemini": image_generator.GeminiImagenProvider(api_key="gem-test", transport=fake_transport),
            }
            res = image_generator.generate_image(
                "isometric cozy reading nook",
                provider="gemini",
                aspect_ratio="1:1",
                out_dir=Path(tmp),
                providers_override=providers,
            )
            self.assertTrue(res.ok)
            self.assertEqual(res.provider, "gemini")
            self.assertTrue(Path(res.file_path).exists())

    def test_missing_api_key_and_adapter_chat_hook(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty = {
                "openai": image_generator.OpenAIImageProvider(api_key=""),
                "stability": image_generator.StabilityImageProvider(api_key=""),
                "gemini": image_generator.GeminiImagenProvider(api_key=""),
            }
            err_res = image_generator.generate_image(
                "a glowing lantern",
                provider="auto",
                out_dir=Path(tmp),
                providers_override=empty,
            )
            self.assertFalse(err_res.ok)
            self.assertEqual(err_res.error_code, "API_KEY_MISSING")

            # Adapter ignores non-image chat turns and exposes a clean schema
            adapter = image_generator.ImageToolAdapter(out_dir=Path(tmp), providers_override=empty)
            self.assertEqual(adapter.tool_schema()["name"], "generate_image")
            self.assertIsNone(adapter.maybe_handle_message("Hey, how are you?"))
            handled = adapter.maybe_handle_message("Draw a tiny robot watering a plant")
            self.assertIsNotNone(handled)
            self.assertFalse(handled["ok"])
            self.assertIn("Could not generate image", handled["reply"])

    def test_invalid_inputs_rejected_cleanly(self):
        empty_prompt = image_generator.generate_image("   ")
        self.assertFalse(empty_prompt.ok)
        self.assertEqual(empty_prompt.error_code, "INVALID_REQUEST")

        bad_size = image_generator.generate_image("cat", size="999x999")
        self.assertFalse(bad_size.ok)
        self.assertEqual(bad_size.error_code, "INVALID_REQUEST")


if __name__ == "__main__":
    unittest.main()
