#!/usr/bin/env python3
"""
Myraa macOS Native Launcher & Local Bridge

Executes safe, validated open commands on macOS without shell=True:
  - URLs:  subprocess.run(["open", url], check=True) with webbrowser.open(url) fallback
  - Files: subprocess.run(["open", resolved_path], check=True)
  - Apps:  subprocess.run(["open", "-a", app_name], check=True)

Usage:
  1) One-shot CLI (used automatically when Myraa's server runs locally on macOS):
       python3 scripts/macos_launcher.py --kind app --target "Google Chrome"
       python3 scripts/macos_launcher.py --kind url --target "https://youtube.com"
       python3 scripts/macos_launcher.py --kind file --target "~/Downloads/report.pdf"

  2) Local MacBook Bridge (used when opening Myraa from a hosted browser URL):
       python3 myraa_mac_bridge.py --serve
     Listens strictly on 127.0.0.1:4789 (loopback only).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 4789
MAX_BODY_BYTES = 8192

SAFE_APP_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._+&-]{0,79}$")
CONTROL_OR_NULL_RE = re.compile(r"[\x00-\x1f\x7f]")
SHELL_META_RE = re.compile(r"[;&|`$<>(){}\[\]\r\n]")
ALLOWED_ORIGIN_RE = re.compile(
    r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|https://[a-z0-9-]+\.[a-z0-9.-]+\.run\.app)$",
    re.IGNORECASE,
)

MACOS_APP_ALIASES: dict[str, str] = {
    "chrome": "Google Chrome",
    "google chrome": "Google Chrome",
    "safari": "Safari",
    "firefox": "Firefox",
    "arc": "Arc",
    "brave": "Brave Browser",
    "edge": "Microsoft Edge",
    "finder": "Finder",
    "notes": "Notes",
    "apple notes": "Notes",
    "mail": "Mail",
    "apple mail": "Mail",
    "calendar": "Calendar",
    "apple calendar": "Calendar",
    "reminders": "Reminders",
    "messages": "Messages",
    "imessage": "Messages",
    "facetime": "FaceTime",
    "music": "Music",
    "apple music": "Music",
    "spotify": "Spotify",
    "slack": "Slack",
    "discord": "Discord",
    "zoom": "zoom.us",
    "vscode": "Visual Studio Code",
    "vs code": "Visual Studio Code",
    "code": "Visual Studio Code",
    "visual studio code": "Visual Studio Code",
    "cursor": "Cursor",
    "terminal": "Terminal",
    "iterm": "iTerm",
    "iterm2": "iTerm",
    "calculator": "Calculator",
    "settings": "System Settings",
    "system settings": "System Settings",
    "system preferences": "System Settings",
    "preview": "Preview",
    "photos": "Photos",
    "maps": "Maps",
    "shortcuts": "Shortcuts",
    "app store": "App Store",
    "notion": "Notion",
    "figma": "Figma",
    "whatsapp": "WhatsApp",
    "telegram": "Telegram",
}

SENSITIVE_SEGMENTS = {
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    ".npmrc",
    ".netrc",
    ".git",
    "keychains",
}

SENSITIVE_FILE_PATTERNS = [
    re.compile(r"^\.env(\..+)?$", re.IGNORECASE),
    re.compile(r"^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$", re.IGNORECASE),
    re.compile(r"\.(pem|key|p12|pfx|jks|kdbx|keystore)$", re.IGNORECASE),
    re.compile(r"^(authorized_keys|known_hosts|shadow|sudoers)$", re.IGNORECASE),
]

COMMON_SEARCH_DIRS = ("Downloads", "Desktop", "Documents")


def validate_url(raw_url: str, title: str | None = None) -> tuple[str, str]:
    trimmed = raw_url.strip()
    if not trimmed:
        raise ValueError("Website URL cannot be empty.")
    if CONTROL_OR_NULL_RE.search(trimmed) or any(ch.isspace() for ch in trimmed):
        raise ValueError("Website URL contains invalid characters.")
    if trimmed.startswith("-"):
        raise ValueError("Invalid website URL.")

    lower = trimmed.lower()
    if lower.startswith(("javascript:", "data:", "vbscript:", "file:", "blob:", "about:")):
        raise ValueError("Unsupported or unsafe URL protocol.")

    normalized = trimmed if re.match(r"^https?://", trimmed, re.IGNORECASE) else f"https://{trimmed}"
    parsed = urlparse(normalized)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Only http and https URLs are supported.")
    if not parsed.hostname or ("." not in parsed.hostname and parsed.hostname != "localhost"):
        raise ValueError("Invalid website domain.")

    hostname = re.sub(r"^www\.", "", parsed.hostname, flags=re.IGNORECASE)
    display_name = title.strip()[:64] if isinstance(title, str) and title.strip() else hostname
    return parsed.geturl(), display_name


def validate_app_name(raw_name: str) -> str:
    trimmed = re.sub(r"\.app$", "", raw_name.strip(), flags=re.IGNORECASE)
    if not trimmed:
        raise ValueError("Application name cannot be empty.")
    if CONTROL_OR_NULL_RE.search(trimmed) or SHELL_META_RE.search(trimmed):
        raise ValueError("Application name contains disallowed characters.")
    if trimmed.startswith("-") or "/" in trimmed or "\\" in trimmed or ".." in trimmed:
        raise ValueError("Application name must be a plain app name without paths or flags.")

    key = re.sub(r"\s+", " ", trimmed.lower())
    resolved = MACOS_APP_ALIASES.get(key, trimmed)
    if not SAFE_APP_NAME_RE.match(resolved):
        raise ValueError("Invalid macOS application name.")
    return resolved


def _is_within_allowed_roots(resolved: Path, home_dir: Path) -> bool:
    allowed_roots = [home_dir.resolve(), Path("/Applications").resolve()]
    volumes = Path("/Volumes")
    if volumes.exists():
        allowed_roots.append(volumes.resolve())

    resolved_str = str(resolved)
    for root in allowed_roots:
        root_str = str(root)
        if resolved_str == root_str or resolved_str.startswith(root_str + os.sep):
            return True
    return False


def _assert_not_sensitive_path(path_obj: Path) -> None:
    for part in path_obj.parts:
        lower = part.lower()
        if lower in SENSITIVE_SEGMENTS:
            raise ValueError("Opening sensitive system or credential directories is blocked.")
        for pattern in SENSITIVE_FILE_PATTERNS:
            if pattern.match(part):
                raise ValueError("Opening private keys or credential files is blocked.")


def resolve_safe_file_path(raw_target: str, home_dir: Path | None = None) -> tuple[Path, str]:
    trimmed = raw_target.strip()
    if not trimmed:
        raise ValueError("File or folder path cannot be empty.")
    if CONTROL_OR_NULL_RE.search(trimmed) or SHELL_META_RE.search(trimmed):
        raise ValueError("File path contains disallowed characters.")
    if trimmed.startswith("-"):
        raise ValueError("Invalid file path.")
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", trimmed):
        raise ValueError("Use url mode for web links.")

    normalized = trimmed.replace("\\", "/")
    raw_parts = [p for p in normalized.split("/") if p]
    if any(part == ".." for part in raw_parts):
        raise ValueError("Parent directory traversal is not allowed.")

    base_home = (home_dir or Path.home()).resolve()

    candidates: list[Path] = []
    if normalized == "~":
        candidates.append(base_home)
    elif normalized.startswith("~/"):
        candidates.append(base_home / normalized[2:])
    elif normalized.startswith("/"):
        candidates.append(Path(normalized))
    else:
        # Check direct home path first (e.g. "Downloads/report.pdf" or "Desktop"),
        # then search common user folders for bare filenames (e.g. "invoice.pdf")
        candidates.append(base_home / normalized)
        for folder in COMMON_SEARCH_DIRS:
            candidates.append(base_home / folder / normalized)

    resolved_candidate: Path | None = None
    for candidate in candidates:
        _assert_not_sensitive_path(candidate)
        resolved = candidate.resolve()
        _assert_not_sensitive_path(resolved)
        if not _is_within_allowed_roots(resolved, base_home):
            raise ValueError("Path is outside allowed user folders.")
        if resolved.exists():
            resolved_candidate = resolved
            break

    if resolved_candidate is None:
        friendly = raw_parts[-1] if raw_parts else trimmed
        raise FileNotFoundError(f'File or folder "{friendly}" was not found on this Mac.')

    display_name = "Home folder" if resolved_candidate == base_home else resolved_candidate.name
    return resolved_candidate, display_name


def launch_target(
    kind: str,
    target: str,
    title: str | None = None,
    *,
    platform: str | None = None,
    runner: Any = subprocess.run,
    browser_opener: Any = webbrowser.open,
    home_dir: Path | None = None,
) -> dict[str, Any]:
    active_platform = platform if platform is not None else sys.platform

    if kind == "url":
        safe_url, display_name = validate_url(target, title)
        if active_platform == "darwin":
            try:
                runner(["open", safe_url], check=True, capture_output=True, text=True)
                return {
                    "ok": True,
                    "launched": True,
                    "kind": "url",
                    "target": safe_url,
                    "displayName": display_name,
                    "launchedVia": "macos_open",
                    "confirmation": f"Opening {display_name}",
                }
            except (subprocess.CalledProcessError, FileNotFoundError, OSError):
                # Fallback to Python webbrowser.open(url)
                opened = bool(browser_opener(safe_url))
                if opened:
                    return {
                        "ok": True,
                        "launched": True,
                        "kind": "url",
                        "target": safe_url,
                        "displayName": display_name,
                        "launchedVia": "webbrowser_fallback",
                        "confirmation": f"Opening {display_name}",
                    }
                return {
                    "ok": False,
                    "launched": False,
                    "error": f"Could not open {display_name} in your browser.",
                }

        opened = bool(browser_opener(safe_url))
        if opened:
            return {
                "ok": True,
                "launched": True,
                "kind": "url",
                "target": safe_url,
                "displayName": display_name,
                "launchedVia": "webbrowser_fallback",
                "confirmation": f"Opening {display_name}",
            }
        return {
            "ok": False,
            "launched": False,
            "error": "Native macOS open is unavailable on this host.",
        }

    if kind == "app":
        app_name = validate_app_name(target)
        if active_platform != "darwin":
            return {
                "ok": False,
                "launched": False,
                "error": f'Launching macOS apps requires macOS (current platform: {active_platform}).',
            }
        try:
            runner(["open", "-a", app_name], check=True, capture_output=True, text=True)
            return {
                "ok": True,
                "launched": True,
                "kind": "app",
                "target": app_name,
                "displayName": app_name,
                "launchedVia": "macos_open",
                "confirmation": f"Opening {app_name}",
            }
        except subprocess.CalledProcessError as exc:
            stderr_msg = (exc.stderr or "").strip()
            return {
                "ok": False,
                "launched": False,
                "error": stderr_msg or f'Application "{app_name}" was not found on this Mac.',
            }
        except FileNotFoundError:
            return {
                "ok": False,
                "launched": False,
                "error": "macOS open command is not available.",
            }

    if kind == "file":
        resolved_path, display_name = resolve_safe_file_path(target, home_dir=home_dir)
        if active_platform != "darwin":
            return {
                "ok": False,
                "launched": False,
                "error": f'Launching local files requires macOS (current platform: {active_platform}).',
            }
        try:
            runner(["open", str(resolved_path)], check=True, capture_output=True, text=True)
            return {
                "ok": True,
                "launched": True,
                "kind": "file",
                "target": str(resolved_path),
                "displayName": display_name,
                "launchedVia": "macos_open",
                "confirmation": f"Opened {display_name}",
            }
        except subprocess.CalledProcessError as exc:
            stderr_msg = (exc.stderr or "").strip()
            return {
                "ok": False,
                "launched": False,
                "error": stderr_msg or f'Could not open "{display_name}".',
            }
        except FileNotFoundError:
            return {
                "ok": False,
                "launched": False,
                "error": "macOS open command is not available.",
            }

    raise ValueError('Open target kind must be "url", "app", or "file".')


class MacBridgeHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _apply_cors(self) -> None:
        origin = self.headers.get("Origin", "")
        if origin and ALLOWED_ORIGIN_RE.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self._apply_cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._apply_cors()
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._send_json(
                200,
                {
                    "ok": True,
                    "service": "myraa-mac-bridge",
                    "platform": sys.platform,
                },
            )
            return
        if self.path == "/setup-check":
            from scripts import macos_backend

            self._send_json(200, macos_backend.check_macos_setup())
            return
        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path not in ("/open", "/search", "/read-pdf", "/organize", "/undo-organize"):
            self._send_json(404, {"ok": False, "error": "Not found"})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"ok": False, "error": "Invalid Content-Length header."})
            return

        if content_length <= 0 or content_length > MAX_BODY_BYTES:
            self._send_json(400, {"ok": False, "error": "Request body size is invalid."})
            return

        raw = self.rfile.read(content_length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"ok": False, "error": "Invalid JSON body."})
            return

        if self.path == "/organize":
            from scripts import macos_backend

            root_dir = payload.get("root_dir")
            if not isinstance(root_dir, str) or not root_dir.strip():
                self._send_json(400, {"ok": False, "error": "root_dir string is required."})
                return
            res = macos_backend.organize_folder(
                root_dir=root_dir,
                rules=payload.get("rules", "by_type"),
                dry_run=bool(payload.get("dry_run", True)),
            )
            status = 200 if res.get("ok") else (403 if res.get("errorCode") == "PERMISSION_DENIED" else 400)
            self._send_json(status, res)
            return

        if self.path == "/undo-organize":
            from scripts import macos_backend

            res = macos_backend.undo_organize(log_id=payload.get("log_id"))
            self._send_json(200 if res.get("ok") else 404, res)
            return

        if self.path == "/search":
            from scripts import macos_backend

            res = macos_backend.list_or_search_files(
                root_dir=payload.get("root_dir"),
                query=payload.get("query"),
                extensions=payload.get("extensions"),
                full_disk_access_granted=bool(payload.get("full_disk_access_granted", False)),
                explicitly_approved=bool(payload.get("explicitly_approved", False)),
                max_results=int(payload.get("max_results", 40)),
            )
            status = 200 if res.get("ok") else (403 if res.get("errorCode") == "PERMISSION_DENIED" else 400)
            self._send_json(status, res)
            return

        if self.path == "/read-pdf":
            from scripts import macos_backend

            file_path = payload.get("file_path")
            if not isinstance(file_path, str) or not file_path.strip():
                self._send_json(400, {"ok": False, "error": "file_path string is required."})
                return
            res = macos_backend.read_pdf_text(
                file_path=file_path,
                max_pages=int(payload.get("max_pages", 20)),
                explicitly_approved=bool(payload.get("explicitly_approved", False)),
                trigger_ocr_fallback=bool(payload.get("trigger_ocr_fallback", False)),
            )
            status = 200 if res.get("ok") else (403 if res.get("errorCode") == "PERMISSION_DENIED" else 404)
            self._send_json(status, res)
            return

        kind = payload.get("kind")
        target = payload.get("target")
        title = payload.get("title")
        if not isinstance(kind, str) or not isinstance(target, str):
            self._send_json(400, {"ok": False, "error": "Both kind and target strings are required."})
            return

        try:
            result = launch_target(kind, target, title if isinstance(title, str) else None)
            self._send_json(200 if result.get("ok") else 404, result)
        except FileNotFoundError as exc:
            self._send_json(404, {"ok": False, "launched": False, "error": str(exc)})
        except ValueError as exc:
            self._send_json(400, {"ok": False, "launched": False, "error": str(exc)})


def run_bridge_server(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT) -> None:
    server = ThreadingHTTPServer((host, port), MacBridgeHandler)
    print(f"Myraa MacBook Launcher Bridge listening on http://{host}:{port} (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nMyraa MacBook Launcher Bridge stopped.")
    finally:
        server.server_close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa safe macOS launcher & local bridge.")
    parser.add_argument("--serve", action="store_true", help="Run the loopback-only MacBook bridge HTTP server.")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Port for --serve mode (default: 4789).")
    parser.add_argument("--kind", choices=("url", "app", "file"), help="Target type for one-shot launch.")
    parser.add_argument("--target", help="URL, macOS app name, or local file path to open.")
    parser.add_argument("--title", default=None, help="Optional display name for confirmation message.")
    args = parser.parse_args()

    if args.serve:
        run_bridge_server(DEFAULT_HOST, args.port)
        return 0

    if not args.kind or not args.target:
        parser.error("Provide either --serve or both --kind and --target.")

    try:
        result = launch_target(args.kind, args.target, args.title)
        print(json.dumps(result))
        return 0 if result.get("ok") else 1
    except (ValueError, FileNotFoundError) as exc:
        print(json.dumps({"ok": False, "launched": False, "error": str(exc)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
