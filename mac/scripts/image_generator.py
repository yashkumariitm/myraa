#!/usr/bin/env python3
"""
Image generation integration module for conversational agents.

Supports:
  - OpenAI Images / DALL-E (`OPENAI_API_KEY`)
  - Stability AI v2beta Stable Image Core (`STABILITY_API_KEY`)
  - Google Gemini Imagen (`GEMINI_API_KEY`) — optional bonus provider

Zero mandatory third-party SDK dependencies (uses Python stdlib urllib/json).
Works both as:
  1. An importable module (`generate_image`, `ImageToolAdapter`, `detect_image_intent`)
  2. A JSON-output CLI (`providers`, `schema`, `generate`)

Security & hygiene:
  - Never prints or logs API keys.
  - Uses `shell=False` when optionally previewing generated images on macOS.
  - Writes output atomically with sanitized filenames inside a safe output directory.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable

DEFAULT_OUTPUT_DIR = Path.home() / ".mayra" / "generated_images"
ALLOWED_OPENAI_SIZES = frozenset({"1024x1024", "1792x1024", "1024x1792", "1536x1024", "1024x1536"})
ALLOWED_ASPECT_RATIOS = frozenset({"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "9:21"})
ALLOWED_OUTPUT_FORMATS = frozenset({"png", "jpeg", "webp"})
MAX_PROMPT_CHARS = 2000

CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

# Natural English & Hinglish intent patterns for chat-loop hooks
IMAGE_INTENT_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"^\s*(?:please\s+)?(?:generate|create|make|render)\s+"
        r"(?:an?\s+|me\s+an?\s+)?(?:image|picture|photo|illustration|artwork|drawing|wallpaper|poster|icon|logo)"
        r"(?:\s+of|\s+showing|\s+for|\s*:)?\s+(?P<prompt>.+?)\s*$",
        re.IGNORECASE,
    ),
    re.compile(
        r"^\s*(?:please\s+)?(?:draw|paint|sketch|illustrate)"
        r"(?:\s+(?:an?\s+|me\s+an?\s+)?(?:image|picture|photo|illustration|artwork|drawing|wallpaper|poster|icon|logo)(?:\s+of|\s+showing|\s+for|\s*:))?"
        r"\s+(?P<prompt>.+?)\s*$",
        re.IGNORECASE,
    ),
    re.compile(
        r"^\s*(?:ek\s+)?(?:image|photo|picture|tasveer|wallpaper|poster|drawing)\s+"
        r"(?:bana(?:o|\s*do|\s*de)|generate\s+kar(?:o|\s*do|\s*de)|create\s+kar(?:o|\s*do|\s*de))"
        r"(?:\s+(?:of|ka|ki|ke|jis\s*mein|mein))?\s*[:\-]?\s*(?P<prompt>.+?)\s*$",
        re.IGNORECASE,
    ),
    re.compile(
        r"^\s*(?P<prompt>.+?)\s+(?:ka|ki|ke)\s+"
        r"(?:image|photo|picture|tasveer|wallpaper|poster|drawing)\s+"
        r"(?:bana(?:o|\s*do|\s*de)|generate\s+kar(?:o|\s*do|\s*de))\s*$",
        re.IGNORECASE,
    ),
    re.compile(r"^\s*/(?:img|image|draw)\s+(?P<prompt>.+?)\s*$", re.IGNORECASE),
)

SIZE_TO_ASPECT_RATIO: dict[str, str] = {
    "1024x1024": "1:1",
    "1792x1024": "16:9",
    "1024x1792": "9:16",
    "1536x1024": "3:2",
    "1024x1536": "2:3",
}

ASPECT_RATIO_TO_SIZE: dict[str, str] = {v: k for k, v in SIZE_TO_ASPECT_RATIO.items()}


@dataclass
class ImageGenerationRequest:
    prompt: str
    provider: str = "auto"
    size: str = "1024x1024"
    aspect_ratio: str | None = None
    output_format: str = "png"
    style: str | None = None
    negative_prompt: str | None = None
    model: str | None = None
    out_dir: Path = DEFAULT_OUTPUT_DIR
    timeout_s: float = 60.0


@dataclass
class ImageGenerationResult:
    ok: bool
    provider: str = ""
    model: str = ""
    prompt: str = ""
    revised_prompt: str | None = None
    file_path: str | None = None
    mime_type: str | None = None
    size_bytes: int = 0
    width: int | None = None
    height: int | None = None
    error: str | None = None
    error_code: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def load_env_files(search_dirs: tuple[Path, ...] | None = None) -> None:
    """
    Lightweight .env.local / .env loader that populates only unset env vars.
    Never logs values.
    """
    dirs = search_dirs or (Path.cwd(), Path(__file__).resolve().parent.parent)
    for directory in dirs:
        for name in (".env.local", ".env"):
            env_path = directory / name
            if not env_path.is_file():
                continue
            try:
                for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                    line = raw_line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    key, val = line.split("=", 1)
                    key = key.strip()
                    if not key or key in os.environ:
                        continue
                    cleaned = val.strip().strip('"').strip("'")
                    os.environ[key] = cleaned
            except OSError:
                continue


def sanitize_prompt(raw_prompt: str) -> str:
    cleaned = CONTROL_CHARS_RE.sub(" ", raw_prompt or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        raise ValueError("Image prompt cannot be empty.")
    if len(cleaned) > MAX_PROMPT_CHARS:
        raise ValueError(f"Image prompt exceeds maximum length of {MAX_PROMPT_CHARS} characters.")
    return cleaned


def resolve_dimensions(size: str, aspect_ratio: str | None) -> tuple[str, str]:
    """Normalizes (openai_size, stability_aspect_ratio)."""
    norm_size = (size or "1024x1024").strip().lower()
    norm_ratio = (aspect_ratio or "").strip()

    if norm_ratio:
        if norm_ratio not in ALLOWED_ASPECT_RATIOS:
            raise ValueError(f'Unsupported aspect_ratio "{norm_ratio}".')
        if norm_size not in ALLOWED_OPENAI_SIZES:
            norm_size = ASPECT_RATIO_TO_SIZE.get(norm_ratio, "1024x1024")
        elif SIZE_TO_ASPECT_RATIO.get(norm_size) != norm_ratio and norm_ratio in ASPECT_RATIO_TO_SIZE:
            norm_size = ASPECT_RATIO_TO_SIZE[norm_ratio]
        return norm_size, norm_ratio

    if norm_size not in ALLOWED_OPENAI_SIZES:
        raise ValueError(
            f'Unsupported size "{norm_size}". Choose one of: {", ".join(sorted(ALLOWED_OPENAI_SIZES))}.'
        )
    return norm_size, SIZE_TO_ASPECT_RATIO.get(norm_size, "1:1")


def detect_image_intent(user_message: str) -> str | None:
    """
    Extracts the visual prompt if `user_message` asks to generate/draw an image.
    Returns None for normal non-image conversation messages.
    """
    text = (user_message or "").strip()
    if not text:
        return None
    for pattern in IMAGE_INTENT_PATTERNS:
        match = pattern.match(text)
        if match:
            extracted = (match.group("prompt") or "").strip(" .!?,")
            if len(extracted) >= 2:
                return extracted
    return None


def _slugify(text: str, max_len: int = 36) -> str:
    slug = re.sub(r"[^a-zA-Z0-9]+", "_", text.lower()).strip("_")
    return (slug[:max_len].strip("_") or "image")


def _probe_image_size(image_bytes: bytes) -> tuple[int | None, int | None]:
    """Reads image (width, height) using Pillow if installed."""
    try:
        from io import BytesIO
        from PIL import Image

        with Image.open(BytesIO(image_bytes)) as img:
            return img.width, img.height
    except Exception:
        return None, None


def _save_image_atomic(
    image_bytes: bytes,
    out_dir: Path,
    prompt: str,
    provider: str,
    output_format: str,
) -> Path:
    fmt = "jpg" if output_format == "jpeg" else output_format
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S", time.gmtime())
    short_id = uuid.uuid4().hex[:6]
    file_name = f"{provider}_{stamp}_{_slugify(prompt)}_{short_id}.{fmt}"
    dest = out_dir / file_name
    tmp = dest.with_suffix(f".{fmt}.tmp")
    tmp.write_bytes(image_bytes)
    tmp.replace(dest)
    return dest


def _build_multipart_form(fields: dict[str, str]) -> tuple[bytes, str]:
    """Builds a multipart/form-data payload using stdlib only (for Stability AI v2beta)."""
    boundary = f"----MyraaFormBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for key, value in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode("utf-8"))
        chunks.append(value.encode("utf-8"))
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _read_http_error(exc: urllib.error.HTTPError) -> str:
    try:
        raw = exc.read().decode("utf-8", errors="replace").strip()
        if raw.startswith("{"):
            data = json.loads(raw)
            err = data.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])
            if isinstance(err, str):
                return err
            if isinstance(data.get("errors"), list) and data["errors"]:
                return "; ".join(str(item) for item in data["errors"][:3])
            if data.get("message"):
                return str(data["message"])
        return raw[:300] or str(exc.reason)
    except Exception:
        return str(exc.reason)


# Type alias for injectable HTTP transport (makes unit testing clean and offline)
HttpTransport = Callable[[urllib.request.Request, float], tuple[bytes, dict[str, str]]]


def default_http_transport(req: urllib.request.Request, timeout_s: float) -> tuple[bytes, dict[str, str]]:
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        headers = {k.lower(): v for k, v in resp.headers.items()}
        return resp.read(), headers


class ImageProvider(ABC):
    name: str
    env_key: str

    def __init__(self, api_key: str | None = None, transport: HttpTransport = default_http_transport) -> None:
        self.api_key = (api_key if api_key is not None else os.environ.get(self.env_key, "")).strip()
        self.transport = transport

    def is_configured(self) -> bool:
        return bool(self.api_key)

    @abstractmethod
    def generate(
        self,
        req: ImageGenerationRequest,
        size: str,
        aspect_ratio: str,
    ) -> tuple[bytes, str, str, str | None]:
        """Returns (image_bytes, mime_type, model_used, revised_prompt)."""


class OpenAIImageProvider(ImageProvider):
    name = "openai"
    env_key = "OPENAI_API_KEY"
    endpoint = "https://api.openai.com/v1/images/generations"

    def generate(
        self,
        req: ImageGenerationRequest,
        size: str,
        aspect_ratio: str,
    ) -> tuple[bytes, str, str, str | None]:
        model = (req.model or os.environ.get("OPENAI_IMAGE_MODEL") or "dall-e-3").strip()
        body: dict[str, Any] = {
            "model": model,
            "prompt": req.prompt,
            "n": 1,
            "size": size,
        }
        if model.startswith("dall-e"):
            body["response_format"] = "b64_json"
            if req.style in ("vivid", "natural"):
                body["style"] = req.style
        elif model.startswith("gpt-image"):
            body["output_format"] = req.output_format

        http_req = urllib.request.Request(
            self.endpoint,
            data=json.dumps(body).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        raw_bytes, _headers = self.transport(http_req, req.timeout_s)
        payload = json.loads(raw_bytes.decode("utf-8"))
        items = payload.get("data") or []
        if not items:
            raise RuntimeError("OpenAI returned no image data.")
        first = items[0]
        revised_prompt = first.get("revised_prompt")
        if first.get("b64_json"):
            img_bytes = base64.b64decode(first["b64_json"])
        elif first.get("url"):
            dl_req = urllib.request.Request(str(first["url"]), method="GET")
            img_bytes, _ = self.transport(dl_req, req.timeout_s)
        else:
            raise RuntimeError("OpenAI response did not include b64_json or url.")

        mime = f"image/{req.output_format}" if model.startswith("gpt-image") else "image/png"
        return img_bytes, mime, model, revised_prompt


class StabilityImageProvider(ImageProvider):
    name = "stability"
    env_key = "STABILITY_API_KEY"
    endpoint = "https://api.stability.ai/v2beta/stable-image/generate/core"

    def generate(
        self,
        req: ImageGenerationRequest,
        size: str,
        aspect_ratio: str,
    ) -> tuple[bytes, str, str, str | None]:
        model = (req.model or "stable-image-core").strip()
        fields: dict[str, str] = {
            "prompt": req.prompt,
            "aspect_ratio": aspect_ratio,
            "output_format": req.output_format,
        }
        if req.negative_prompt:
            fields["negative_prompt"] = req.negative_prompt.strip()
        if req.style:
            fields["style_preset"] = req.style.strip()

        form_bytes, content_type = _build_multipart_form(fields)
        http_req = urllib.request.Request(
            self.endpoint,
            data=form_bytes,
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Accept": "image/*",
                "Content-Type": content_type,
            },
            method="POST",
        )
        raw_bytes, headers = self.transport(http_req, req.timeout_s)
        ctype = (headers.get("content-type") or "").lower()
        if "application/json" in ctype:
            # Handle JSON-wrapped base64 responses cleanly as well
            data = json.loads(raw_bytes.decode("utf-8"))
            if data.get("image"):
                img_bytes = base64.b64decode(data["image"])
                return img_bytes, f"image/{req.output_format}", model, None
            raise RuntimeError(str(data.get("errors") or data.get("message") or "Stability AI returned JSON without image."))

        mime = ctype.split(";", 1)[0].strip() if ctype.startswith("image/") else f"image/{req.output_format}"
        return raw_bytes, mime, model, None


class GeminiImagenProvider(ImageProvider):
    name = "gemini"
    env_key = "GEMINI_API_KEY"

    def generate(
        self,
        req: ImageGenerationRequest,
        size: str,
        aspect_ratio: str,
    ) -> tuple[bytes, str, str, str | None]:
        model = (req.model or os.environ.get("GEMINI_IMAGEN_MODEL") or "imagen-3.0-generate-002").strip()
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:predict"
        body = {
            "instances": [{"prompt": req.prompt}],
            "parameters": {
                "sampleCount": 1,
                "aspectRatio": aspect_ratio,
            },
        }
        http_req = urllib.request.Request(
            endpoint,
            data=json.dumps(body).encode("utf-8"),
            headers={
                "x-goog-api-key": self.api_key,
                "Content-Type": "application/json",
            },
            method="POST",
        )
        raw_bytes, _ = self.transport(http_req, req.timeout_s)
        data = json.loads(raw_bytes.decode("utf-8"))
        preds = data.get("predictions") or []
        if not preds or not preds[0].get("bytesBase64Encoded"):
            raise RuntimeError("Gemini Imagen returned no image predictions.")
        img_bytes = base64.b64decode(preds[0]["bytesBase64Encoded"])
        mime = str(preds[0].get("mimeType") or "image/png")
        return img_bytes, mime, model, None


def get_providers(transport: HttpTransport = default_http_transport) -> dict[str, ImageProvider]:
    return {
        "openai": OpenAIImageProvider(transport=transport),
        "stability": StabilityImageProvider(transport=transport),
        "gemini": GeminiImagenProvider(transport=transport),
    }


def list_provider_status() -> list[dict[str, Any]]:
    providers = get_providers()
    return [
        {
            "name": p.name,
            "envKey": p.env_key,
            "configured": p.is_configured(),
        }
        for p in providers.values()
    ]


def select_provider(
    requested: str,
    providers: dict[str, ImageProvider],
) -> ImageProvider:
    choice = (requested or "auto").strip().lower()
    if choice == "auto":
        for name in ("openai", "stability", "gemini"):
            if providers[name].is_configured():
                return providers[name]
        raise RuntimeError(
            "No image generation API key configured. Set OPENAI_API_KEY, STABILITY_API_KEY, or GEMINI_API_KEY."
        )
    if choice not in providers:
        raise ValueError(f'Unknown provider "{choice}". Use: auto, openai, stability, or gemini.')
    prov = providers[choice]
    if not prov.is_configured():
        raise RuntimeError(f'Provider "{choice}" requires {prov.env_key} to be set.')
    return prov


def generate_image(
    prompt: str,
    *,
    provider: str = "auto",
    size: str = "1024x1024",
    aspect_ratio: str | None = None,
    output_format: str = "png",
    style: str | None = None,
    negative_prompt: str | None = None,
    model: str | None = None,
    out_dir: Path | str = DEFAULT_OUTPUT_DIR,
    timeout_s: float = 60.0,
    transport: HttpTransport = default_http_transport,
    providers_override: dict[str, ImageProvider] | None = None,
) -> ImageGenerationResult:
    """Generates an image and saves it atomically to `out_dir`."""
    try:
        clean_prompt = sanitize_prompt(prompt)
        norm_fmt = (output_format or "png").strip().lower()
        if norm_fmt == "jpg":
            norm_fmt = "jpeg"
        if norm_fmt not in ALLOWED_OUTPUT_FORMATS:
            raise ValueError(f'Unsupported output_format "{norm_fmt}". Use png, jpeg, or webp.')
        norm_size, norm_ratio = resolve_dimensions(size, aspect_ratio)
    except ValueError as exc:
        return ImageGenerationResult(
            ok=False,
            prompt=prompt,
            error=str(exc),
            error_code="INVALID_REQUEST",
        )

    providers = providers_override if providers_override is not None else get_providers(transport=transport)
    try:
        selected = select_provider(provider, providers)
    except ValueError as exc:
        return ImageGenerationResult(ok=False, prompt=clean_prompt, error=str(exc), error_code="INVALID_PROVIDER")
    except RuntimeError as exc:
        return ImageGenerationResult(ok=False, prompt=clean_prompt, error=str(exc), error_code="API_KEY_MISSING")

    req = ImageGenerationRequest(
        prompt=clean_prompt,
        provider=selected.name,
        size=norm_size,
        aspect_ratio=norm_ratio,
        output_format=norm_fmt,
        style=style,
        negative_prompt=negative_prompt,
        model=model,
        out_dir=Path(out_dir).expanduser(),
        timeout_s=timeout_s,
    )

    try:
        img_bytes, mime_type, model_used, revised_prompt = selected.generate(req, norm_size, norm_ratio)
        if not img_bytes:
            raise RuntimeError("Provider returned empty image bytes.")
        ext = mime_type.split("/", 1)[-1].split(";", 1)[0].strip().lower()
        if ext not in ("png", "jpeg", "jpg", "webp"):
            ext = norm_fmt
        saved_path = _save_image_atomic(img_bytes, req.out_dir, clean_prompt, selected.name, ext)
        width, height = _probe_image_size(img_bytes)
        return ImageGenerationResult(
            ok=True,
            provider=selected.name,
            model=model_used,
            prompt=clean_prompt,
            revised_prompt=revised_prompt,
            file_path=str(saved_path),
            mime_type=mime_type,
            size_bytes=len(img_bytes),
            width=width,
            height=height,
        )
    except urllib.error.HTTPError as exc:
        return ImageGenerationResult(
            ok=False,
            provider=selected.name,
            prompt=clean_prompt,
            error=f"{selected.name} API error (HTTP {exc.code}): {_read_http_error(exc)}",
            error_code=f"HTTP_{exc.code}",
        )
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return ImageGenerationResult(
            ok=False,
            provider=selected.name,
            prompt=clean_prompt,
            error=f"Network error calling {selected.name}: {exc}",
            error_code="NETWORK_ERROR",
        )
    except Exception as exc:
        return ImageGenerationResult(
            ok=False,
            provider=selected.name,
            prompt=clean_prompt,
            error=str(exc),
            error_code="GENERATION_FAILED",
        )


def open_image_preview(file_path: str) -> bool:
    """Opens the saved image with the OS default viewer (no shell=True)."""
    if sys.platform != "darwin":
        return False
    try:
        proc = subprocess.run(["/usr/bin/open", file_path], check=False, timeout=5.0)
        return proc.returncode == 0
    except (subprocess.SubprocessError, OSError):
        return False


class ImageToolAdapter:
    """
    Drop-in adapter for plugging image generation into any conversational agent loop.

    Example:
        adapter = ImageToolAdapter(default_provider="auto")
        # 1) Register adapter.tool_schema() with OpenAI / Gemini / Anthropic tool calling
        # 2) Dispatch tool calls to adapter.handle_tool_call(args)
        # 3) Or intercept raw chat messages via adapter.maybe_handle_message(user_text)
    """

    def __init__(
        self,
        *,
        default_provider: str = "auto",
        out_dir: Path | str = DEFAULT_OUTPUT_DIR,
        auto_open: bool = False,
        providers_override: dict[str, ImageProvider] | None = None,
    ) -> None:
        self.default_provider = default_provider
        self.out_dir = Path(out_dir).expanduser()
        self.auto_open = auto_open
        self.providers_override = providers_override

    @staticmethod
    def tool_schema() -> dict[str, Any]:
        """Returns a provider-agnostic function/tool schema ready for LLM registration."""
        return {
            "name": "generate_image",
            "description": (
                "Generates an image from a descriptive text prompt using OpenAI DALL-E, "
                "Stability AI, or Gemini Imagen, saves it locally, and returns its file path."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "prompt": {
                        "type": "string",
                        "description": "Detailed visual description of the image to generate.",
                    },
                    "provider": {
                        "type": "string",
                        "enum": ["auto", "openai", "stability", "gemini"],
                        "description": "Image generation backend (defaults to auto).",
                    },
                    "size": {
                        "type": "string",
                        "enum": sorted(ALLOWED_OPENAI_SIZES),
                        "description": "Pixel dimensions (e.g., 1024x1024, 1792x1024).",
                    },
                    "aspect_ratio": {
                        "type": "string",
                        "enum": sorted(ALLOWED_ASPECT_RATIOS),
                        "description": "Aspect ratio (e.g., 1:1, 16:9, 9:16).",
                    },
                    "style": {
                        "type": "string",
                        "description": "Optional style preset (e.g., vivid, natural, cinematic, anime).",
                    },
                    "negative_prompt": {
                        "type": "string",
                        "description": "Optional elements to exclude (supported by Stability AI).",
                    },
                },
                "required": ["prompt"],
            },
        }

    def handle_tool_call(self, args: dict[str, Any]) -> dict[str, Any]:
        result = generate_image(
            str(args.get("prompt", "")),
            provider=str(args.get("provider") or self.default_provider),
            size=str(args.get("size") or "1024x1024"),
            aspect_ratio=args.get("aspect_ratio"),
            output_format=str(args.get("output_format") or "png"),
            style=args.get("style"),
            negative_prompt=args.get("negative_prompt"),
            out_dir=self.out_dir,
            providers_override=self.providers_override,
        )
        payload = result.to_dict()
        if result.ok and self.auto_open and result.file_path:
            payload["opened"] = open_image_preview(result.file_path)
        return payload

    def maybe_handle_message(self, user_message: str) -> dict[str, Any] | None:
        """
        Inspects a raw chat turn and triggers image generation when intent matches.
        Returns None if the message is normal text conversation.
        """
        prompt = detect_image_intent(user_message)
        if not prompt:
            return None
        res = self.handle_tool_call({"prompt": prompt})
        if res.get("ok"):
            res["reply"] = f"Generated image saved to {res['file_path']}."
        else:
            res["reply"] = f"Could not generate image: {res.get('error')}"
        return res


def main() -> int:
    load_env_files()

    parser = argparse.ArgumentParser(description="Image generation integration for conversational agents.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("providers", help="Show configured image generation providers (keys hidden).")
    sub.add_parser("schema", help="Print JSON tool declaration schema for agent integration.")

    gen = sub.add_parser("generate", help="Generate an image from a text prompt.")
    gen.add_argument("--prompt", required=True, help="Visual prompt describing the image.")
    gen.add_argument("--provider", default="auto", choices=("auto", "openai", "stability", "gemini"))
    gen.add_argument("--size", default="1024x1024", help="Image size (e.g., 1024x1024, 1792x1024).")
    gen.add_argument("--aspect-ratio", default=None, help="Aspect ratio (e.g., 1:1, 16:9, 9:16).")
    gen.add_argument("--format", dest="output_format", default="png", choices=("png", "jpeg", "webp"))
    gen.add_argument("--style", default=None, help="Optional style preset.")
    gen.add_argument("--negative-prompt", default=None, help="Optional negative prompt (Stability AI).")
    gen.add_argument("--model", default=None, help="Optional model override.")
    gen.add_argument("--out-dir", default=str(DEFAULT_OUTPUT_DIR), help="Directory for saved images.")
    gen.add_argument("--open", dest="open_preview", action="store_true", help="Open image on macOS after saving.")

    args = parser.parse_args()

    if args.command == "providers":
        print(json.dumps({"ok": True, "providers": list_provider_status()}, indent=2))
        return 0

    if args.command == "schema":
        print(json.dumps(ImageToolAdapter.tool_schema(), indent=2))
        return 0

    result = generate_image(
        args.prompt,
        provider=args.provider,
        size=args.size,
        aspect_ratio=args.aspect_ratio,
        output_format=args.output_format,
        style=args.style,
        negative_prompt=args.negative_prompt,
        model=args.model,
        out_dir=args.out_dir,
    )
    payload = result.to_dict()
    if result.ok and args.open_preview and result.file_path:
        payload["opened"] = open_image_preview(result.file_path)

    print(json.dumps(payload, indent=2, ensure_ascii=False))
    return 0 if result.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
