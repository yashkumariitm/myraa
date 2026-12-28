#!/usr/bin/env python3
"""
Async voice-driven Image Generation tool for Myraa.

Implements:
    async def generate_image(prompt: str, size: str = "1024x1024", model: str = "auto") -> dict

Configuration (via environment / .env.local):
  - GEMINI_API_KEY + GEMINI_IMAGE_MODEL: Primary Gemini image model (no hardcoded legacy Imagen ID).
    Supports both Imagen `:predict` models and Gemini `:generateContent` image models.
  - OPENAI_API_KEY (+ optional OPENAI_IMAGE_MODEL): OpenAI Images / DALL-E fallback.
  - LOCAL_SD_URL: Local Stable Diffusion WebUI fallback (e.g. http://127.0.0.1:7860).
  - Pollinations.ai: Zero-key HTTP fallback with strict HTTP 200 + content-type + magic-byte validation.

Resilience & Safety:
  - Uses `httpx.AsyncClient` when installed, else `asyncio.to_thread` over stdlib `urllib`.
  - Retries ONLY transient HTTP 429 / 503 errors with short backoff.
  - Maps HTTP 404 strictly to `MODEL_NOT_FOUND` (never `RATE_LIMITED`).
  - Never dumps raw image bytes / JFIF / binary garbage into HUD error messages.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

# Ensure repo root is importable even when invoked as `python3 scripts/image_gen.py`
_REPO_ROOT = str(Path(__file__).resolve().parent.parent)
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

DEFAULT_OUTPUT_DIR = Path.home() / ".mayra" / "generated_images"
ALLOWED_SIZES: dict[str, tuple[int, int]] = {
    "512x512": (512, 512),
    "768x768": (768, 768),
    "1024x1024": (1024, 1024),
    "1792x1024": (1792, 1024),
    "1024x1792": (1024, 1792),
    "1536x1024": (1536, 1024),
    "1024x1536": (1024, 1536),
}
SIZE_TO_ASPECT_RATIO: dict[str, str] = {
    "1024x1024": "1:1",
    "1792x1024": "16:9",
    "1024x1792": "9:16",
    "1536x1024": "3:2",
    "1024x1536": "2:3",
}

TRANSIENT_RETRY_CODES = frozenset({429, 503})
RETRY_BACKOFF_SECONDS: tuple[float, ...] = (0.6, 1.2)
BINARY_MARKERS = ("jfif", "exif", "\ufffd", "\x00", "%pdf-", "ihdr")

EventEmitter = Callable[[dict[str, Any]], None]
ProviderFunc = Callable[[str, str, int, int, float], Awaitable[tuple[bytes, str, str]]]


class ImageGenHttpError(RuntimeError):
    """Structured HTTP error preserving numeric status_code and sanitized message."""

    def __init__(self, status_code: int, message: str, error_code: str | None = None) -> None:
        self.status_code = int(status_code)
        self.error_code = error_code or map_http_status_to_error_code(self.status_code)
        clean = sanitize_error_message(message, fallback=f"HTTP {self.status_code} error.")
        self.clean_message = clean
        super().__init__(f"HTTP {self.status_code}: {clean}")


class ImageGenError(RuntimeError):
    """Non-HTTP structured image generation error."""

    def __init__(self, error_code: str, message: str) -> None:
        self.error_code = error_code
        self.clean_message = sanitize_error_message(message, fallback="Image generation failed.")
        super().__init__(self.clean_message)


def map_http_status_to_error_code(status_code: int | None) -> str:
    if status_code == 404:
        return "MODEL_NOT_FOUND"
    if status_code == 429:
        return "RATE_LIMITED"
    if status_code == 503:
        return "SERVICE_UNAVAILABLE"
    if status_code in (401, 403):
        return "AUTH_ERROR"
    if status_code == 400:
        return "INVALID_REQUEST"
    if status_code is not None and status_code >= 500:
        return "PROVIDER_ERROR"
    return "GENERATION_FAILED"


def load_env_files() -> None:
    """Loads unset env vars from .env.local / .env without logging values."""
    for directory in (Path.cwd(), Path(__file__).resolve().parent.parent):
        for name in (".env.local", ".env"):
            env_path = directory / name
            if not env_path.is_file():
                continue
            try:
                for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                    s = raw_line.strip()
                    if not s or s.startswith("#") or "=" not in s:
                        continue
                    k, v = s.split("=", 1)
                    k = k.strip()
                    if k and k not in os.environ:
                        os.environ[k] = v.strip().strip('"').strip("'")
            except OSError:
                continue


def sanitize_prompt(raw: str) -> str:
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+", " ", raw or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        raise ValueError("Image prompt cannot be empty.")
    return cleaned[:2000]


def _slugify(text: str, max_len: int = 28) -> str:
    return re.sub(r"[^a-zA-Z0-9]+", "_", text.lower()).strip("_")[:max_len].strip("_") or "image"


def _probe_image_size(data: bytes) -> tuple[int | None, int | None]:
    try:
        from io import BytesIO
        from PIL import Image

        with Image.open(BytesIO(data)) as img:
            return img.width, img.height
    except Exception:
        return None, None


def detect_image_format_from_magic(data: bytes) -> str | None:
    """Validates actual image file magic bytes before saving or serving."""
    if not data or len(data) < 12:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return None


def looks_like_binary_text(raw: str) -> bool:
    if not raw:
        return False
    low = raw[:256].lower()
    if any(marker in low for marker in BINARY_MARKERS):
        return True
    sample = raw[:300]
    non_printable = sum(1 for ch in sample if (ord(ch) < 32 and ch not in "\n\r\t") or ord(ch) > 126)
    return len(sample) > 16 and (non_printable / len(sample)) > 0.15


def sanitize_error_message(raw: str | bytes | None, *, fallback: str = "Image request failed.") -> str:
    """
    Produces a clean, readable single-line error message.
    Extracts JSON `.error.message` when present and NEVER lets raw image/JFIF bytes leak into the HUD.
    """
    if raw is None:
        return fallback
    if isinstance(raw, bytes):
        if detect_image_format_from_magic(raw) is not None:
            return fallback
        text = raw.decode("utf-8", errors="replace").strip()
    else:
        text = str(raw).strip()

    if not text:
        return fallback
    if looks_like_binary_text(text):
        return fallback

    if text.startswith("{"):
        try:
            data = json.loads(text)
            if isinstance(data, dict):
                err = data.get("error")
                if isinstance(err, dict) and err.get("message"):
                    text = str(err["message"]).strip()
                elif isinstance(err, str) and err.strip():
                    text = err.strip()
                elif isinstance(data.get("errors"), list) and data["errors"]:
                    text = "; ".join(str(x) for x in data["errors"][:2])
                elif data.get("message"):
                    text = str(data["message"]).strip()
        except json.JSONDecodeError:
            # Truncated JSON from an error response — still try extracting `"message": "..."`
            m = re.search(r'"message"\s*:\s*"([^"]+)"', text)
            if m:
                text = m.group(1).strip()

    if looks_like_binary_text(text):
        return fallback
    text = re.sub(r"\s+", " ", text).strip()
    return text[:260] or fallback


def parse_size(size: str) -> tuple[str, int, int, str]:
    norm = (size or "1024x1024").strip().lower().replace("×", "x").replace(" ", "")
    if norm in ALLOWED_SIZES:
        w, h = ALLOWED_SIZES[norm]
        return norm, w, h, SIZE_TO_ASPECT_RATIO.get(norm, "1:1")
    m = re.match(r"^(\d{3,4})x(\d{3,4})$", norm)
    if m:
        w = max(256, min(2048, int(m.group(1))))
        h = max(256, min(2048, int(m.group(2))))
        ratio = "16:9" if w > h * 1.25 else ("9:16" if h > w * 1.25 else "1:1")
        return f"{w}x{h}", w, h, ratio
    return "1024x1024", 1024, 1024, "1:1"


def validate_image_response(
    status_code: int,
    headers: dict[str, str],
    body: bytes,
    *,
    provider: str,
) -> str:
    """
    Strictly validates HTTP 200, image/* content-type, and real image magic bytes.
    Returns normalized MIME type or raises a clean ImageGenHttpError / ImageGenError.
    """
    if status_code != 200:
        raise ImageGenHttpError(
            status_code,
            sanitize_error_message(body, fallback=f"{provider} returned HTTP {status_code}."),
        )
    ctype = (headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    detected = detect_image_format_from_magic(body)
    if ctype and not ctype.startswith("image/"):
        raise ImageGenError(
            "INVALID_IMAGE_RESPONSE",
            f'{provider} returned non-image content-type "{ctype}".',
        )
    if detected is None:
        raise ImageGenError(
            "INVALID_IMAGE_RESPONSE",
            f"{provider} returned invalid or corrupted image bytes.",
        )
    return detected


async def _http_request_async(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    timeout_s: float = 45.0,
) -> tuple[int, bytes, dict[str, str]]:
    """
    Performs an async HTTP request returning `(status_code, body_bytes, lower_headers)`.
    Uses `httpx.AsyncClient` when installed, else `asyncio.to_thread` over stdlib `urllib`.
    Raises `ImageGenHttpError` on HTTP >= 400 with sanitized error text.
    """
    try:
        import httpx  # type: ignore

        async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
            resp = await client.request(method, url, headers=headers, json=json_body)
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            if resp.status_code >= 400:
                raise ImageGenHttpError(
                    resp.status_code,
                    sanitize_error_message(resp.content, fallback=resp.reason_phrase or f"HTTP {resp.status_code}"),
                )
            return resp.status_code, resp.content, resp_headers
    except ImportError:
        pass

    def _sync_call() -> tuple[int, bytes, dict[str, str]]:
        data = json.dumps(json_body).encode("utf-8") if json_body is not None else None
        req_headers = dict(headers or {})
        if json_body is not None and "Content-Type" not in req_headers:
            req_headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                resp_headers = {k.lower(): v for k, v in resp.headers.items()}
                return int(getattr(resp, "status", 200)), resp.read(), resp_headers
        except urllib.error.HTTPError as exc:
            raw_err = exc.read()
            raise ImageGenHttpError(
                int(exc.code),
                sanitize_error_message(raw_err, fallback=str(exc.reason or f"HTTP {exc.code}")),
            ) from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise ImageGenError("NETWORK_ERROR", f"Network error: {exc}") from exc

    return await asyncio.to_thread(_sync_call)


async def _call_gemini_image(
    prompt: str,
    aspect_ratio: str,
    _w: int,
    _h: int,
    timeout_s: float,
) -> tuple[bytes, str, str]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise ImageGenError("API_KEY_MISSING", "GEMINI_API_KEY is not set.")

    model_name = os.environ.get("GEMINI_IMAGE_MODEL", "").strip()
    if not model_name:
        raise ImageGenError(
            "MODEL_NOT_FOUND",
            "GEMINI_IMAGE_MODEL is not configured in .env.local (set a valid image model ID for your key).",
        )

    is_imagen = model_name.lower().startswith("imagen")
    if is_imagen:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:predict"
        body: dict[str, Any] = {
            "instances": [{"prompt": prompt}],
            "parameters": {"sampleCount": 1, "aspectRatio": aspect_ratio},
        }
    else:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
        body = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseModalities": ["IMAGE", "TEXT"]},
        }

    status, raw, _headers = await _http_request_async(
        url,
        method="POST",
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
        json_body=body,
        timeout_s=timeout_s,
    )
    if status != 200:
        raise ImageGenHttpError(status, sanitize_error_message(raw))

    payload = json.loads(raw.decode("utf-8"))
    img_bytes: bytes | None = None
    if is_imagen:
        preds = payload.get("predictions") or []
        if preds and preds[0].get("bytesBase64Encoded"):
            img_bytes = base64.b64decode(preds[0]["bytesBase64Encoded"])
    else:
        for cand in payload.get("candidates") or []:
            for part in (cand.get("content") or {}).get("parts") or []:
                inline = part.get("inlineData") or {}
                if inline.get("data"):
                    img_bytes = base64.b64decode(inline["data"])
                    break
            if img_bytes:
                break

    if not img_bytes:
        raise ImageGenError("INVALID_IMAGE_RESPONSE", f'Gemini model "{model_name}" returned no image data.')

    detected = detect_image_format_from_magic(img_bytes)
    if detected is None:
        raise ImageGenError("INVALID_IMAGE_RESPONSE", f'Gemini model "{model_name}" returned invalid image bytes.')
    return img_bytes, detected, model_name


async def _call_openai_dalle(
    prompt: str,
    _aspect_ratio: str,
    w: int,
    h: int,
    timeout_s: float,
) -> tuple[bytes, str, str]:
    api_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not api_key:
        raise ImageGenError("API_KEY_MISSING", "OPENAI_API_KEY is not set.")
    model_name = os.environ.get("OPENAI_IMAGE_MODEL", "dall-e-3").strip()
    size_str = f"{w}x{h}"
    if size_str not in ("1024x1024", "1792x1024", "1024x1792"):
        size_str = "1792x1024" if w > h else ("1024x1792" if h > w else "1024x1024")
    body: dict[str, Any] = {
        "model": model_name,
        "prompt": prompt,
        "n": 1,
        "size": size_str,
    }
    if model_name.startswith("dall-e"):
        body["response_format"] = "b64_json"
    status, raw, _headers = await _http_request_async(
        "https://api.openai.com/v1/images/generations",
        method="POST",
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json_body=body,
        timeout_s=timeout_s,
    )
    if status != 200:
        raise ImageGenHttpError(status, sanitize_error_message(raw))
    payload = json.loads(raw.decode("utf-8"))
    items = payload.get("data") or []
    if not items:
        raise ImageGenError("INVALID_IMAGE_RESPONSE", "OpenAI returned no image data.")
    first = items[0]
    if first.get("b64_json"):
        img_bytes = base64.b64decode(first["b64_json"])
    elif first.get("url"):
        dl_status, img_bytes, dl_headers = await _http_request_async(str(first["url"]), method="GET", timeout_s=timeout_s)
        detected = validate_image_response(dl_status, dl_headers, img_bytes, provider="openai")
        return img_bytes, detected, model_name
    else:
        raise ImageGenError("INVALID_IMAGE_RESPONSE", "OpenAI response missing b64_json and url.")

    detected = detect_image_format_from_magic(img_bytes)
    if detected is None:
        raise ImageGenError("INVALID_IMAGE_RESPONSE", "OpenAI returned invalid image bytes.")
    return img_bytes, detected, model_name


async def _call_local_sd(
    prompt: str,
    _aspect_ratio: str,
    w: int,
    h: int,
    timeout_s: float,
) -> tuple[bytes, str, str]:
    base_url = os.environ.get("LOCAL_SD_URL", "").strip().rstrip("/")
    if not base_url:
        raise ImageGenError("API_KEY_MISSING", "LOCAL_SD_URL is not configured.")
    endpoint = f"{base_url}/sdapi/v1/txt2img"
    status, raw, _headers = await _http_request_async(
        endpoint,
        method="POST",
        headers={"Content-Type": "application/json"},
        json_body={"prompt": prompt, "width": w, "height": h, "steps": 24},
        timeout_s=timeout_s,
    )
    if status != 200:
        raise ImageGenHttpError(status, sanitize_error_message(raw))
    payload = json.loads(raw.decode("utf-8"))
    images = payload.get("images") or []
    if not images:
        raise ImageGenError("INVALID_IMAGE_RESPONSE", "Local Stable Diffusion returned no images.")
    b64 = str(images[0]).split(",", 1)[-1]
    img_bytes = base64.b64decode(b64)
    detected = detect_image_format_from_magic(img_bytes)
    if detected is None:
        raise ImageGenError("INVALID_IMAGE_RESPONSE", "Local Stable Diffusion returned invalid image bytes.")
    return img_bytes, detected, "local-stable-diffusion"


async def _call_pollinations(
    prompt: str,
    _aspect_ratio: str,
    w: int,
    h: int,
    timeout_s: float,
) -> tuple[bytes, str, str]:
    encoded = urllib.parse.quote(prompt, safe="")
    url = (
        f"https://image.pollinations.ai/prompt/{encoded}"
        f"?width={w}&height={h}&nologo=true&seed={int(time.time()) % 999999}"
    )
    status, img_bytes, headers = await _http_request_async(
        url,
        method="GET",
        headers={"Accept": "image/png,image/jpeg,image/webp"},
        timeout_s=timeout_s,
    )
    mime = validate_image_response(status, headers, img_bytes, provider="pollinations")
    return img_bytes, mime, "pollinations-flux"


async def _invoke_with_transient_retry(
    fn: ProviderFunc,
    prompt: str,
    aspect_ratio: str,
    w: int,
    h: int,
    timeout_s: float,
    *,
    backoff_schedule: tuple[float, ...] = RETRY_BACKOFF_SECONDS,
    sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> tuple[bytes, str, str]:
    """
    Retries ONLY transient HTTP 429 / 503 errors with short backoff.
    404 (MODEL_NOT_FOUND), auth errors, and invalid responses fail fast.
    """
    attempt = 0
    while True:
        try:
            return await fn(prompt, aspect_ratio, w, h, timeout_s)
        except ImageGenHttpError as exc:
            if exc.status_code in TRANSIENT_RETRY_CODES and attempt < len(backoff_schedule):
                await sleep_fn(backoff_schedule[attempt])
                attempt += 1
                continue
            raise


def _save_timestamped_image(
    img_bytes: bytes,
    out_dir: Path,
    prompt: str,
    provider: str,
    mime_type: str,
) -> tuple[str, Path]:
    ext = "png"
    low = (mime_type or "").lower()
    if "jpeg" in low or "jpg" in low:
        ext = "jpg"
    elif "webp" in low:
        ext = "webp"
    elif "gif" in low:
        ext = "gif"

    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S", time.gmtime())
    short = uuid.uuid4().hex[:6]
    filename = f"myraa_{provider}_{stamp}_{_slugify(prompt, 28)}_{short}.{ext}"
    dest = out_dir / filename
    tmp = dest.with_suffix(f".{ext}.tmp")
    tmp.write_bytes(img_bytes)
    tmp.replace(dest)
    return filename, dest


def list_recent_images(out_dir: Path = DEFAULT_OUTPUT_DIR, limit: int = 4) -> list[dict[str, Any]]:
    if not out_dir.exists():
        return []
    files = [
        p
        for p in out_dir.iterdir()
        if p.is_file() and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp", ".gif")
    ]
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    out: list[dict[str, Any]] = []
    for p in files[: max(1, min(20, limit))]:
        stat = p.stat()
        out.append(
            {
                "filename": p.name,
                "url": f"/images/{p.name}",
                "file_path": str(p),
                "size_bytes": stat.st_size,
                "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(stat.st_mtime)),
            }
        )
    return out


def _pick_final_error_code(attempts: list[dict[str, str]]) -> str:
    codes = [a.get("error_code", "") for a in attempts]
    # Explicit priority: never mislabel MODEL_NOT_FOUND (404) as RATE_LIMITED
    for priority in (
        "MODEL_NOT_FOUND",
        "RATE_LIMITED",
        "SERVICE_UNAVAILABLE",
        "AUTH_ERROR",
        "INVALID_IMAGE_RESPONSE",
        "API_KEY_MISSING",
        "NETWORK_ERROR",
    ):
        if priority in codes:
            return priority
    return "GENERATION_FAILED"


async def generate_image(
    prompt: str,
    size: str = "1024x1024",
    model: str = "auto",
    *,
    run_id: str | None = None,
    out_dir: Path = DEFAULT_OUTPUT_DIR,
    timeout_s: float = 45.0,
    emit_fn: EventEmitter | None = None,
    providers_override: list[tuple[str, ProviderFunc]] | None = None,
    enable_pollinations_fallback: bool = True,
    backoff_schedule: tuple[float, ...] = RETRY_BACKOFF_SECONDS,
    sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> dict[str, Any]:
    rid = run_id or f"img_{uuid.uuid4().hex[:8]}"

    def emit(phase: str, detail: str, status: str = "ok") -> None:
        if emit_fn is not None:
            emit_fn(
                {
                    "event": "image_gen_step",
                    "run_id": rid,
                    "phase": phase,
                    "detail": sanitize_error_message(detail, fallback=phase),
                    "status": status,
                }
            )

    try:
        clean_prompt = sanitize_prompt(prompt)
    except ValueError as exc:
        emit("error", str(exc), "error")
        return {
            "status": "error",
            "run_id": rid,
            "prompt": prompt,
            "error_code": "INVALID_PROMPT",
            "error": str(exc),
        }

    norm_size, w, h, aspect_ratio = parse_size(size)
    emit("intent", f'Prompt: "{clean_prompt[:90]}" ({norm_size})', "ok")

    if providers_override is not None:
        chain = providers_override
    else:
        req_model = (model or "auto").strip().lower()
        all_providers: dict[str, ProviderFunc] = {
            "gemini": _call_gemini_image,
            "openai": _call_openai_dalle,
            "local_sd": _call_local_sd,
            "pollinations": _call_pollinations,
        }
        if req_model in all_providers:
            chain = [(req_model, all_providers[req_model])]
        elif req_model != "auto":
            err = f'Unsupported model/provider "{model}". Use auto, gemini, openai, local_sd, or pollinations.'
            emit("error", err, "error")
            return {
                "status": "error",
                "run_id": rid,
                "prompt": clean_prompt,
                "error_code": "INVALID_MODEL",
                "error": err,
            }
        else:
            chain = []
            if os.environ.get("GEMINI_API_KEY", "").strip() and os.environ.get("GEMINI_IMAGE_MODEL", "").strip():
                chain.append(("gemini", _call_gemini_image))
            if os.environ.get("OPENAI_API_KEY", "").strip():
                chain.append(("openai", _call_openai_dalle))
            if os.environ.get("LOCAL_SD_URL", "").strip():
                chain.append(("local_sd", _call_local_sd))
            if enable_pollinations_fallback:
                chain.append(("pollinations", _call_pollinations))

    if not chain:
        err = "No image provider configured. Set GEMINI_IMAGE_MODEL (+ GEMINI_API_KEY), OPENAI_API_KEY, or LOCAL_SD_URL."
        emit("error", err, "error")
        return {
            "status": "error",
            "run_id": rid,
            "prompt": clean_prompt,
            "error_code": "API_KEY_MISSING",
            "error": err,
        }

    planned_names = ", ".join(name for name, _ in chain)
    emit("resolve", f"Selected model chain: {planned_names} ({norm_size})", "ok")

    attempts: list[dict[str, str]] = []
    chosen_provider = ""
    chosen_model = ""
    img_bytes: bytes | None = None
    mime_type = "image/png"

    for idx, (name, fn) in enumerate(chain):
        emit("launch", f"Calling {name} image API...", "running")
        try:
            img_bytes, mime_type, chosen_model = await _invoke_with_transient_retry(
                fn,
                clean_prompt,
                aspect_ratio,
                w,
                h,
                timeout_s,
                backoff_schedule=backoff_schedule,
                sleep_fn=sleep_fn,
            )
            detected = detect_image_format_from_magic(img_bytes)
            if detected is None:
                raise ImageGenError("INVALID_IMAGE_RESPONSE", f"{name} returned invalid image bytes.")
            mime_type = detected
            chosen_provider = name
            emit("launch", f"Received image from {name} ({chosen_model})", "ok")
            break
        except ImageGenHttpError as exc:
            attempts.append(
                {
                    "provider": name,
                    "error_code": exc.error_code,
                    "error": exc.clean_message,
                }
            )
            if idx < len(chain) - 1:
                emit("resolve", f"{name} failed ({exc.error_code}) — trying fallback", "skipped")
        except ImageGenError as exc:
            attempts.append(
                {
                    "provider": name,
                    "error_code": exc.error_code,
                    "error": exc.clean_message,
                }
            )
            if idx < len(chain) - 1:
                emit("resolve", f"{name} failed ({exc.error_code}) — trying fallback", "skipped")
        except Exception as exc:
            clean_msg = sanitize_error_message(str(exc), fallback=f"{name} request failed.")
            attempts.append(
                {
                    "provider": name,
                    "error_code": "GENERATION_FAILED",
                    "error": clean_msg,
                }
            )
            if idx < len(chain) - 1:
                emit("resolve", f"{name} failed — trying fallback", "skipped")

    if not img_bytes:
        final_code = _pick_final_error_code(attempts)
        combined = " | ".join(f"{a['provider']}: {a['error']}" for a in attempts)
        err = sanitize_error_message(combined, fallback="All image generation providers failed.")
        emit("error", err, "error")
        return {
            "status": "error",
            "run_id": rid,
            "prompt": clean_prompt,
            "size": norm_size,
            "error_code": final_code,
            "error": err,
            "attempts": attempts,
        }

    emit("rendering", "Saving image & updating HUD preview...", "running")
    filename, saved_path = await asyncio.to_thread(
        _save_timestamped_image, img_bytes, out_dir, clean_prompt, chosen_provider, mime_type
    )
    actual_w, actual_h = await asyncio.to_thread(_probe_image_size, img_bytes)
    emit("rendering", f"Saved {filename} ({max(1, len(img_bytes) // 1024)} KB)", "ok")
    emit("done", f"Image ready via {chosen_provider} ({chosen_model})", "ok")

    return {
        "status": "ok",
        "run_id": rid,
        "prompt": clean_prompt,
        "size": norm_size,
        "provider": chosen_provider,
        "model": chosen_model,
        "filename": filename,
        "file_path": str(saved_path),
        "url": f"/images/{filename}",
        "mime_type": mime_type,
        "size_bytes": len(img_bytes),
        "width": actual_w or w,
        "height": actual_h or h,
        "fallback_used": len(attempts) > 0,
        "attempts": attempts,
    }


def _cli_emit(evt: dict[str, Any]) -> None:
    print(json.dumps(evt, ensure_ascii=False), flush=True)


def main() -> int:
    load_env_files()

    parser = argparse.ArgumentParser(description="Myraa async image generation CLI.")
    sub = parser.add_subparsers(dest="command", required=True)

    gen = sub.add_parser("generate")
    gen.add_argument("--prompt", required=True)
    gen.add_argument("--size", default="1024x1024")
    gen.add_argument("--model", default="auto")
    gen.add_argument("--run-id", default=None)
    gen.add_argument("--no-pollinations", action="store_true")

    hist = sub.add_parser("history")
    hist.add_argument("--limit", type=int, default=4)

    args = parser.parse_args()

    if args.command == "history":
        print(json.dumps({"ok": True, "images": list_recent_images(limit=args.limit)}, ensure_ascii=False))
        return 0

    result = asyncio.run(
        generate_image(
            args.prompt,
            size=args.size,
            model=args.model,
            run_id=args.run_id,
            emit_fn=_cli_emit,
            enable_pollinations_fallback=not args.no_pollinations,
        )
    )
    print(json.dumps({"event": "image_gen_result", "data": result}, ensure_ascii=False), flush=True)
    return 0 if result.get("status") == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())
