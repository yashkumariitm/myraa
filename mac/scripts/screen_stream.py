#!/usr/bin/env python3
"""
Myraa Live Screen Streamer for macOS (~/.mayra/screen/latest_frame.jpg).

Captures display frames via macOS `screencapture -x -t jpg` (no shell=True),
resizes max width to 1024-1280px (default 1280px), computes a fast perceptual
difference hash + SHA-256 content hash, and skips unchanged/duplicate frames.

Privacy Controls:
  - `pause_on_sensitive_app=True` skips capturing whenever a password manager,
    banking/checkout/payment page, or private/incognito browser window is frontmost.
  - Emits NDJSON events (`share_started`, `frame_update`, `share_paused`,
    `share_resumed`, `share_stopped`, `capture_error`) on stdout.
  - Never calls any LLM per frame; vision models are invoked strictly on demand.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None  # type: ignore[assignment]

SENSITIVE_APP_NAMES: tuple[str, ...] = (
    "1password",
    "bitwarden",
    "keepass",
    "keepassxc",
    "dashlane",
    "lastpass",
    "keychain access",
    "passwords",
    "nordpass",
    "enpass",
    "roboform",
    "proton pass",
    "wallet",
)

SENSITIVE_TITLE_RE = re.compile(
    r"(?:\b(incognito|inprivate|private\s+browsing|private\s+window|password\s*manager|1password|bitwarden|keychain|netbanking|online\s+banking|internet\s+banking|checkout|payment\s+page|card\s+number|cvv|otp\s+verification|hdfc\s*bank|icici\s*bank|sbi\s*online|axis\s*bank|kotak\s*bank|chase\s+bank|paypal|stripe\s+checkout|razorpay|zerodha|kite\s+order|upstox|groww\s+order|coinbase|binance)\b|\(private\))",
    re.IGNORECASE,
)


def now_iso() -> str:
    return dt.datetime.now(tz=dt.timezone.utc).isoformat()


def default_screen_dir() -> Path:
    return Path.home() / ".mayra" / "screen"


def detect_sensitive_context(app_name: str, window_title: str) -> tuple[bool, str | None]:
    """
    Checks whether the frontmost app or window title belongs to a password manager,
    banking/payment screen, or private/incognito browser tab.
    """
    lower_app = (app_name or "").strip().lower()
    title = (window_title or "").strip()

    for sensitive in SENSITIVE_APP_NAMES:
        if sensitive in lower_app:
            return True, f'Password manager / sensitive app "{app_name}" is active'

    match = SENSITIVE_TITLE_RE.search(title)
    if match:
        matched_term = match.group(0)
        return True, f'Sensitive window/tab detected ("{matched_term}")'

    return False, None


def get_frontmost_app_and_title() -> tuple[str, str]:
    if sys.platform != "darwin":
        return "", ""
    script = "\n".join(
        [
            'tell application "System Events"',
            "  set frontProc to first application process whose frontmost is true",
            "  set appName to name of frontProc",
            '  set winTitle to ""',
            "  try",
            "    if (count of windows of frontProc) > 0 then",
            "      set winTitle to name of front window of frontProc",
            "    end if",
            "  end try",
            '  return appName & "|||" & winTitle',
            "end tell",
        ]
    )
    try:
        proc = subprocess.run(
            ["/usr/bin/osascript", "-e", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        if proc.returncode != 0 or not proc.stdout:
            return "", ""
        parts = proc.stdout.strip().split("|||", 1)
        return parts[0].strip(), (parts[1].strip() if len(parts) > 1 else "")
    except (subprocess.SubprocessError, OSError):
        return "", ""


def compute_frame_hash(image_bytes: bytes) -> str:
    """
    Computes a fast perceptual thumbnail hash (64x36 grayscale quantized + SHA-256 prefix)
    so visually identical JPEG captures with tiny codec noise are skipped cleanly.
    """
    if Image is None:
        return hashlib.sha256(image_bytes).hexdigest()[:20]

    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            thumb = img.convert("L").resize((64, 36))
            raw = thumb.tobytes()
            # Quantize by 8 to ignore negligible JPEG compression jitter
            quantized = bytes((b >> 3) for b in raw)
            return hashlib.sha256(quantized).hexdigest()[:20]
    except Exception:
        return hashlib.sha256(image_bytes).hexdigest()[:20]


def resize_frame_jpeg(
    raw_bytes: bytes,
    max_width: int = 1280,
    quality: int = 72,
) -> tuple[bytes, int, int]:
    """Resizes image down to max_width (clamped 640-1280) and returns (jpeg_bytes, width, height)."""
    clamped_max_w = max(640, min(1280, int(max_width)))
    if Image is None:
        return raw_bytes, clamped_max_w, 0

    with Image.open(io.BytesIO(raw_bytes)) as img:
        rgb = img.convert("RGB")
        w, h = rgb.size
        if w > clamped_max_w:
            new_h = max(1, int(round(h * (clamped_max_w / float(w)))))
            rgb = rgb.resize((clamped_max_w, new_h), Image.Resampling.LANCZOS)
            w, h = rgb.size
        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=max(40, min(90, int(quality))), optimize=True)
        return buf.getvalue(), w, h


def has_screen_recording_permission() -> bool:
    """
    Non-prompting check via CoreGraphics CGPreflightScreenCaptureAccess().
    NEVER triggers a popup dialog — safe to call before invoking screencapture.
    """
    if sys.platform != "darwin":
        return True
    try:
        import ctypes
        cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
        if hasattr(cg, "CGPreflightScreenCaptureAccess"):
            cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
            return bool(cg.CGPreflightScreenCaptureAccess())
    except Exception:
        pass
    return True


def is_permission_error(msg: str | None) -> bool:
    low = (msg or "").lower()
    return any(
        needle in low
        for needle in (
            "screen recording",
            "could not create image from display",
            "permission",
            "not permitted",
            "denied",
            "not authorized",
        )
    )


def capture_screen_bytes(timeout_s: float = 4.0) -> tuple[bytes | None, str | None]:
    """Captures the active macOS display silently via `screencapture -x -t jpg` (preflight-guarded)."""
    if sys.platform != "darwin":
        return None, "Screen capture requires macOS."
    if not has_screen_recording_permission():
        return None, (
            "Screen Recording permission is not granted for Myraa. "
            "Remove old Myraa entry and re-enable /Applications/Myraa.app in "
            "System Settings → Privacy & Security → Screen Recording, then relaunch Myraa."
        )
    tmp_path: str | None = None
    try:
        fd, tmp_path = tempfile.mkstemp(prefix="myraa_scr_", suffix=".jpg")
        os.close(fd)
        proc = subprocess.run(
            ["/usr/sbin/screencapture", "-x", "-t", "jpg", tmp_path],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
        if proc.returncode != 0:
            detail = (proc.stderr or "").strip() or "screencapture failed"
            return None, (
                f"{detail}. Grant Screen Recording permission in "
                "System Settings → Privacy & Security → Screen Recording."
            )
        data = Path(tmp_path).read_bytes()
        if not data:
            return None, "screencapture returned empty image data."
        return data, None
    except subprocess.TimeoutExpired:
        return None, f"screencapture timed out after {timeout_s:.1f}s."
    except OSError as exc:
        return None, f"screencapture OS error: {exc}"
    finally:
        if tmp_path:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass


def write_frame_atomic(out_path: Path, jpeg_bytes: bytes) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_target = out_path.with_suffix(".tmp.jpg")
    tmp_target.write_bytes(jpeg_bytes)
    tmp_target.replace(out_path)


class ScreenStreamer:
    def __init__(
        self,
        *,
        out_dir: Path | None = None,
        max_width: int = 1280,
        fps: float = 1.0,
        quality: int = 72,
        pause_on_sensitive_app: bool = True,
        capture_fn: Callable[[], tuple[bytes | None, str | None]] = capture_screen_bytes,
        context_fn: Callable[[], tuple[str, str]] = get_frontmost_app_and_title,
        emit_fn: Callable[[dict[str, Any]], None] | None = None,
    ):
        self.out_dir = out_dir or default_screen_dir()
        self.latest_frame_path = self.out_dir / "latest_frame.jpg"
        self.max_width = max(1024, min(1280, int(max_width)))
        self.interval_s = 1.0 / max(0.25, min(3.0, float(fps)))
        self.quality = quality
        self.pause_on_sensitive_app = pause_on_sensitive_app
        self.capture_fn = capture_fn
        self.context_fn = context_fn
        self.emit_fn = emit_fn or self._default_emit

        self.last_hash: str | None = None
        self.frames_sent = 0
        self.duplicates_skipped = 0
        self.privacy_paused = False
        self.last_pause_reason: str | None = None

    @staticmethod
    def _default_emit(event: dict[str, Any]) -> None:
        sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    def capture_once(self) -> dict[str, Any]:
        app_name, win_title = self.context_fn()

        if self.pause_on_sensitive_app:
            is_sensitive, reason = detect_sensitive_context(app_name, win_title)
            if is_sensitive:
                if not self.privacy_paused or reason != self.last_pause_reason:
                    self.privacy_paused = True
                    self.last_pause_reason = reason
                    # Remove previous cached frame when entering sensitive app for privacy
                    self.latest_frame_path.unlink(missing_ok=True)
                    self.last_hash = None
                    self.emit_fn(
                        {
                            "event": "share_paused",
                            "reason": reason,
                            "activeApp": app_name,
                            "windowTitle": win_title,
                            "sensitiveApp": True,
                            "ts": now_iso(),
                        }
                    )
                return {
                    "ok": True,
                    "skipped": True,
                    "reason": "sensitive_app",
                    "detail": reason,
                    "activeApp": app_name,
                }

        if self.privacy_paused:
            self.privacy_paused = False
            self.last_pause_reason = None
            self.emit_fn(
                {
                    "event": "share_resumed",
                    "activeApp": app_name,
                    "windowTitle": win_title,
                    "ts": now_iso(),
                }
            )

        raw_bytes, err = self.capture_fn()
        if err or not raw_bytes:
            err_msg = err or "Unknown capture failure."
            self.emit_fn(
                {
                    "event": "capture_error",
                    "error": err_msg,
                    "ts": now_iso(),
                }
            )
            return {"ok": False, "error": err_msg}

        try:
            resized_jpeg, width, height = resize_frame_jpeg(
                raw_bytes,
                max_width=self.max_width,
                quality=self.quality,
            )
        except Exception as exc:
            err_msg = f"Frame resize failed: {exc}"
            self.emit_fn({"event": "capture_error", "error": err_msg, "ts": now_iso()})
            return {"ok": False, "error": err_msg}

        frame_hash = compute_frame_hash(resized_jpeg)
        if frame_hash == self.last_hash:
            self.duplicates_skipped += 1
            return {
                "ok": True,
                "skipped": True,
                "reason": "duplicate_frame",
                "frameHash": frame_hash,
                "duplicatesSkipped": self.duplicates_skipped,
            }

        self.last_hash = frame_hash
        self.frames_sent += 1
        write_frame_atomic(self.latest_frame_path, resized_jpeg)

        event = {
            "event": "frame_update",
            "frameHash": frame_hash,
            "width": width,
            "height": height,
            "bytes": len(resized_jpeg),
            "activeApp": app_name,
            "windowTitle": win_title,
            "framesSent": self.frames_sent,
            "duplicatesSkipped": self.duplicates_skipped,
            "snapshotUrl": "/api/macos/screen/latest_frame.jpg",
            "framePath": str(self.latest_frame_path),
            "ts": now_iso(),
        }
        self.emit_fn(event)
        return {"ok": True, "skipped": False, **event}

    def run_forever(self) -> int:
        stop_flag = {"stop": False}

        def _handle_stop(_sig: int, _frame: Any) -> None:
            stop_flag["stop"] = True

        signal.signal(signal.SIGTERM, _handle_stop)
        signal.signal(signal.SIGINT, _handle_stop)

        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.emit_fn(
            {
                "event": "share_started",
                "maxWidth": self.max_width,
                "fps": round(1.0 / self.interval_s, 2),
                "pauseOnSensitiveApp": self.pause_on_sensitive_app,
                "latestFramePath": str(self.latest_frame_path),
                "ts": now_iso(),
            }
        )

        # Non-prompting preflight BEFORE entering loop — prevents repeated macOS popup spam
        if self.capture_fn is capture_screen_bytes and not has_screen_recording_permission():
            self.emit_fn(
                {
                    "event": "capture_error",
                    "permissionRequired": True,
                    "error": (
                        "Screen Recording permission is not active for this Myraa build. "
                        "In System Settings → Privacy & Security → Screen Recording, remove the old Myraa entry (−), "
                        "re-add & enable /Applications/Myraa.app (+), then quit & relaunch Myraa."
                    ),
                    "ts": now_iso(),
                }
            )
            return 1

        try:
            consecutive_errors = 0
            while not stop_flag["stop"]:
                loop_start = time.monotonic()
                res = self.capture_once()
                if not res.get("ok"):
                    consecutive_errors += 1
                    err_text = str(res.get("error") or "")
                    # Stop immediately on permission denial or repeated errors (never spam macOS popups)
                    if is_permission_error(err_text) or consecutive_errors >= 2:
                        break
                else:
                    consecutive_errors = 0
                elapsed = time.monotonic() - loop_start
                sleep_for = max(0.05, self.interval_s - elapsed)
                # Sleep in short slices for responsive SIGTERM stop
                slept = 0.0
                while slept < sleep_for and not stop_flag["stop"]:
                    step = min(0.1, sleep_for - slept)
                    time.sleep(step)
                    slept += step
        finally:
            self.latest_frame_path.unlink(missing_ok=True)
            self.emit_fn(
                {
                    "event": "share_stopped",
                    "framesSent": self.frames_sent,
                    "duplicatesSkipped": self.duplicates_skipped,
                    "ts": now_iso(),
                }
            )
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa macOS live screen streamer.")
    parser.add_argument("--once", action="store_true", help="Capture a single frame and exit.")
    parser.add_argument("--max-width", type=int, default=1280)
    parser.add_argument("--fps", type=float, default=1.0)
    parser.add_argument("--quality", type=int, default=72)
    parser.add_argument("--no-privacy-pause", action="store_true")
    parser.add_argument("--out-dir", default=None)
    args = parser.parse_args()

    streamer = ScreenStreamer(
        out_dir=Path(args.out_dir) if args.out_dir else None,
        max_width=args.max_width,
        fps=args.fps,
        quality=args.quality,
        pause_on_sensitive_app=not args.no_privacy_pause,
    )
    if args.once:
        res = streamer.capture_once()
        return 0 if res.get("ok") else 1
    return streamer.run_forever()


if __name__ == "__main__":
    raise SystemExit(main())
