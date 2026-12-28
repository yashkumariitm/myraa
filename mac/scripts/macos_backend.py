#!/usr/bin/env python3
"""
Myraa macOS Filesystem, PDF Extraction, Narration Chunking & Setup Diagnostics Backend.

Provides safe pathlib-based macOS tools:
  - check_macos_setup(): Detects Full Disk Access (FDA) for Terminal/Electron/Python host
    and per-folder TCC permissions with actionable setup guidance.
  - list_or_search_files(root_dir, query, extensions, ...): Safe pathlib.Path directory
    listing/search defaulting to ~ when Full Disk Access is explicitly granted, while
    blocking system and credential paths (~/.ssh, keychains, /System, etc.) unless
    explicitly approved.
  - read_pdf_text(file_path, max_pages, ...): Clean PDF text extraction via pdfplumber/pypdf
    with scanned/image-only detection and native macOS Vision OCR fallback.
  - chunk_text_for_narration(text, min_chars=400, max_chars=600): Sentence-aware spoken
    script chunker keeping chunks ~400-600 characters so streaming TTS never lags.
"""

from __future__ import annotations

import argparse
import datetime as dt
import errno
import fnmatch
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

# Blocked system roots (unless explicitly_approved=True)
BLOCKED_SYSTEM_PATHS: tuple[str, ...] = (
    "/System",
    "/Library/Keychains",
    "/Library/Security",
    "/private",
    "/etc",
    "/var",
    "/sbin",
    "/bin",
    "/usr",
    "/dev",
    "/cores",
    "/net",
)

# Blocked credential/sensitive directory names anywhere in path (unless explicitly_approved=True)
BLOCKED_SENSITIVE_DIR_NAMES: frozenset[str] = frozenset(
    {
        ".ssh",
        ".aws",
        ".gnupg",
        ".kube",
        ".docker",
        "keychains",
        "cookies",
        "passwords",
    }
)

# Blocked home-relative subpaths (unless explicitly_approved=True)
BLOCKED_HOME_SUBPATHS: tuple[str, ...] = (
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    ".config/gcloud",
    "Library/Keychains",
    "Library/Cookies",
    "Library/Passwords",
    "Library/Messages",
    "Library/Mail",
    "Library/Safari",
    "Library/Application Support/Google/Chrome",
)

# Blocked credential file patterns (unless explicitly_approved=True)
BLOCKED_FILE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^\.env(\..+)?$", re.IGNORECASE),
    re.compile(r"^\.(npmrc|netrc|pypirc|git-credentials)$", re.IGNORECASE),
    re.compile(r"^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$", re.IGNORECASE),
    re.compile(r"\.(pem|key|p12|pfx|jks|kdbx|keystore|keychain|keychain-db)$", re.IGNORECASE),
    re.compile(r"^(authorized_keys|known_hosts|shadow|sudoers)$", re.IGNORECASE),
)

# Heavy / noisy directories skipped during broad recursive searches so `~` searches stay fast
SKIP_TRAVERSAL_DIRS: frozenset[str] = frozenset(
    {
        "node_modules",
        ".git",
        ".venv",
        "venv",
        "__pycache__",
        ".Trash",
        ".npm",
        ".cache",
        ".cargo",
        ".rustup",
        ".gradle",
        "Caches",
        "DerivedData",
        "Containers",
        "Group Containers",
        "CloudStorage",
        "Metadata",
    }
)

CONTROL_OR_NULL_RE = re.compile(r"[\x00-\x1f\x7f]")
DEFAULT_USER_SEARCH_FOLDERS: tuple[str, ...] = ("Downloads", "Documents", "Desktop")

FDA_SETTINGS_URL = (
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
)


def detect_host_application() -> str:
    """Identifies the parent host application (Terminal, iTerm, Electron, IDE, or Python)."""
    term_program = os.environ.get("TERM_PROGRAM", "").strip()
    bundle_id = os.environ.get("__CFBundleIdentifier", "").strip()

    if os.environ.get("ELECTRON_RUN_AS_NODE") or "electron" in sys.executable.lower():
        return "Electron"
    if term_program:
        friendly_map = {
            "Apple_Terminal": "Terminal",
            "iTerm.app": "iTerm2",
            "vscode": "Visual Studio Code / Cursor / Antigravity",
            "WarpTerminal": "Warp",
            "ghostty": "Ghostty",
        }
        return friendly_map.get(term_program, term_program)
    if bundle_id:
        return bundle_id.split(".")[-1].capitalize()

    if sys.platform == "darwin":
        try:
            proc = subprocess.run(
                ["ps", "-o", "comm=", "-p", str(os.getppid())],
                check=False,
                capture_output=True,
                text=True,
                timeout=1.5,
            )
            parent_comm = Path(proc.stdout.strip()).name
            if parent_comm:
                if "electron" in parent_comm.lower():
                    return "Electron"
                if "node" in parent_comm.lower():
                    return "Node / Terminal Host"
                return parent_comm
        except OSError:
            pass

    return Path(sys.executable).name or "Python"


def build_fda_instructions(host_app: str | None = None) -> str:
    host = host_app or detect_host_application()
    return (
        f"macOS blocked access due to Privacy & Security permissions. "
        f"Open System Settings → Privacy & Security → Full Disk Access, enable access for "
        f'"{host}" (and Terminal / Electron / Python if running via CLI), then restart the app.'
    )


def format_permission_error(target_path: Path | str, host_app: str | None = None) -> str:
    host = host_app or detect_host_application()
    return (
        f'Permission denied while accessing "{target_path}". '
        f"Grant Full Disk Access (or Files & Folders access) to {host} in "
        f"macOS System Settings → Privacy & Security → Full Disk Access, then retry."
    )


def _can_list_dir(dir_path: Path) -> bool | None:
    """
    Returns True if directory is readable, False if PermissionError, None if directory does not exist.
    Never reads any file contents.
    """
    try:
        if not dir_path.exists():
            return None
    except PermissionError:
        return False
    except OSError as exc:
        if exc.errno in (errno.EPERM, errno.EACCES):
            return False
        return None

    try:
        iterator = dir_path.iterdir()
        next(iterator, None)
        return True
    except PermissionError:
        return False
    except OSError as exc:
        if exc.errno in (errno.EPERM, errno.EACCES):
            return False
        return None


def check_macos_setup(home_dir: Path | None = None) -> dict[str, Any]:
    """
    Checks macOS Full Disk Access status, standard user folder permissions,
    and available PDF / OCR engines.
    """
    base_home = (home_dir or Path.home()).expanduser().resolve()
    host_app = detect_host_application()

    folder_permissions: dict[str, bool] = {}
    for folder_name in ("Downloads", "Documents", "Desktop"):
        status = _can_list_dir(base_home / folder_name)
        folder_permissions[folder_name.lower()] = status is not False

    # Probe macOS TCC Full Disk Access canary folders (read-only directory existence/listing probe)
    fda_granted = False
    if sys.platform == "darwin":
        tcc_canaries = [
            base_home / "Library" / "Safari",
            base_home / "Library" / "Mail",
            base_home / "Library" / "Messages",
            Path("/Library/Application Support/com.apple.TCC"),
        ]
        probe_results = [_can_list_dir(canary) for canary in tcc_canaries]
        if any(res is True for res in probe_results):
            fda_granted = True
        elif all(res is None for res in probe_results):
            # In synthetic test homes where Library/Safari doesn't exist, fall back to folder access
            fda_granted = all(folder_permissions.values())
    else:
        fda_granted = all(folder_permissions.values())

    has_pypdf = False
    has_pdfplumber = False
    try:
        import pypdf  # noqa: F401

        has_pypdf = True
    except ImportError:
        pass

    try:
        import pdfplumber  # noqa: F401

        has_pdfplumber = True
    except ImportError:
        pass

    has_swift_vision = sys.platform == "darwin" and Path("/usr/bin/swift").exists()

    return {
        "ok": True,
        "platform": sys.platform,
        "hostApp": host_app,
        "pythonExecutable": sys.executable,
        "fullDiskAccess": fda_granted,
        "folders": folder_permissions,
        "pdfEngines": {
            "pypdf": has_pypdf,
            "pdfplumber": has_pdfplumber,
            "macosVisionOcr": has_swift_vision,
        },
        "settingsUrl": FDA_SETTINGS_URL,
        "instructions": (
            f"Full Disk Access is active for {host_app}."
            if fda_granted
            else build_fda_instructions(host_app)
        ),
    }


def _is_subpath(path_obj: Path, parent_obj: Path) -> bool:
    try:
        path_obj.relative_to(parent_obj)
        return True
    except ValueError:
        return False


def is_blocked_path(
    candidate: Path,
    *,
    home_dir: Path | None = None,
    explicitly_approved: bool = False,
) -> tuple[bool, str | None]:
    """
    Checks whether a path points to a blocked system directory or credential/key file.
    Returns (is_blocked, reason).
    """
    if explicitly_approved:
        return False, None

    base_home = (home_dir or Path.home()).expanduser().resolve()

    # Check both raw expanded path and resolved path (catching symlinks to /private/etc, ~/.ssh, etc.)
    paths_to_check = [candidate]
    try:
        resolved = candidate.resolve()
        if resolved != candidate:
            paths_to_check.append(resolved)
    except (PermissionError, OSError):
        pass

    for path_item in paths_to_check:
        path_str = str(path_item)
        inside_home = _is_subpath(path_item, base_home)

        # System root checks apply outside base_home (on macOS temp dirs live under /private/var/folders)
        if not inside_home:
            for sys_prefix in BLOCKED_SYSTEM_PATHS:
                sys_path = Path(sys_prefix)
                if path_str == sys_prefix or path_str.startswith(sys_prefix + os.sep):
                    return (
                        True,
                        f'Access to system path "{sys_prefix}" is blocked unless explicitly approved.',
                    )
                try:
                    sys_resolved = sys_path.resolve()
                    if _is_subpath(path_item, sys_resolved):
                        return (
                            True,
                            f'Access to system path "{sys_prefix}" is blocked unless explicitly approved.',
                        )
                except (PermissionError, OSError):
                    pass

        # Home-relative sensitive subpaths
        for rel_sub in BLOCKED_HOME_SUBPATHS:
            blocked_home_target = base_home / rel_sub
            if _is_subpath(path_item, blocked_home_target):
                return (
                    True,
                    f'Access to sensitive path "~/{rel_sub}" is blocked unless explicitly approved.',
                )

        # Component-level credential checks
        for part in path_item.parts:
            lower_part = part.lower()
            if lower_part in BLOCKED_SENSITIVE_DIR_NAMES:
                return (
                    True,
                    f'Access to sensitive credential directory "{part}" is blocked unless explicitly approved.',
                )
            for pattern in BLOCKED_FILE_PATTERNS:
                if pattern.match(part):
                    return (
                        True,
                        f'Access to credential or key file "{part}" is blocked unless explicitly approved.',
                    )

    return False, None


def validate_safe_root(
    root_dir: str | Path | None = None,
    *,
    home_dir: Path | None = None,
    full_disk_access_granted: bool = False,
    explicitly_approved: bool = False,
) -> Path:
    """
    Validates and resolves a safe search root using pathlib.Path.
    Defaults to `~` when full_disk_access_granted is True, otherwise `~/Downloads` (or `~` fallback).
    Blocks system and credential directories unless explicitly_approved=True.
    """
    base_home = (home_dir or Path.home()).expanduser().resolve()

    raw = str(root_dir).strip() if root_dir is not None else ""
    if CONTROL_OR_NULL_RE.search(raw):
        raise ValueError("Root directory contains invalid control characters.")
    if raw.startswith("-"):
        raise ValueError("Invalid root directory path.")

    if not raw:
        if full_disk_access_granted:
            target = base_home
        else:
            downloads = base_home / "Downloads"
            target = downloads if downloads.exists() else base_home
    else:
        normalized = raw.replace("\\", "/")
        if normalized != "/" and ".." in Path(normalized).parts:
            raise ValueError("Parent directory traversal ('..') is not allowed in root_dir.")

        if normalized == "~":
            target = base_home
        elif normalized.startswith("~/"):
            target = base_home / normalized[2:]
        elif normalized.startswith("/"):
            target = Path(normalized)
        else:
            target = base_home / normalized

    blocked, reason = is_blocked_path(
        target,
        home_dir=base_home,
        explicitly_approved=explicitly_approved,
    )
    if blocked:
        raise ValueError(reason or "Access to this path is blocked.")

    try:
        resolved = target.resolve()
    except PermissionError as exc:
        raise PermissionError(format_permission_error(target)) from exc

    blocked_resolved, reason_resolved = is_blocked_path(
        resolved,
        home_dir=base_home,
        explicitly_approved=explicitly_approved,
    )
    if blocked_resolved:
        raise ValueError(reason_resolved or "Access to this path is blocked.")

    if not explicitly_approved:
        allowed_roots = [base_home, Path("/Applications").resolve()]
        volumes = Path("/Volumes")
        if volumes.exists():
            try:
                allowed_roots.append(volumes.resolve())
            except OSError:
                pass
        if not any(_is_subpath(resolved, root) for root in allowed_roots):
            raise ValueError(
                f'Path "{resolved}" is outside allowed user folders (~, /Applications, /Volumes). '
                "Explicit approval is required."
            )

    try:
        exists = resolved.exists()
    except PermissionError as exc:
        raise PermissionError(format_permission_error(resolved)) from exc

    if not exists:
        raise FileNotFoundError(f'Directory "{raw or resolved}" was not found on this Mac.')
    if not resolved.is_dir():
        raise NotADirectoryError(f'"{raw or resolved}" is a file, not a directory.')

    return resolved


def _normalize_extensions(extensions: Sequence[str] | str | None) -> set[str]:
    if not extensions:
        return set()
    if isinstance(extensions, str):
        items: Iterable[str] = re.split(r"[,;\s]+", extensions.strip())
    else:
        items = extensions

    normalized: set[str] = set()
    for item in items:
        cleaned = str(item).strip().lower().lstrip("*.")
        if cleaned:
            normalized.add(cleaned)
    return normalized


def list_or_search_files(
    root_dir: str | Path | None = None,
    query: str | None = None,
    extensions: Sequence[str] | str | None = None,
    *,
    home_dir: Path | None = None,
    full_disk_access_granted: bool = False,
    explicitly_approved: bool = False,
    max_results: int = 40,
    max_depth: int = 5,
    max_visited_dirs: int = 1800,
) -> dict[str, Any]:
    """
    Lists or searches files under a validated root directory using pathlib.Path.
    Handles macOS TCC PermissionError gracefully per folder with actionable FDA messages.
    """
    base_home = (home_dir or Path.home()).expanduser().resolve()
    host_app = detect_host_application()

    try:
        resolved_root = validate_safe_root(
            root_dir,
            home_dir=base_home,
            full_disk_access_granted=full_disk_access_granted,
            explicitly_approved=explicitly_approved,
        )
    except PermissionError as exc:
        return {
            "ok": False,
            "errorCode": "PERMISSION_DENIED",
            "error": str(exc),
            "hostApp": host_app,
            "settingsUrl": FDA_SETTINGS_URL,
            "instructions": build_fda_instructions(host_app),
            "files": [],
        }
    except (ValueError, FileNotFoundError, NotADirectoryError) as exc:
        return {
            "ok": False,
            "errorCode": "INVALID_ROOT",
            "error": str(exc),
            "files": [],
        }

    ext_filter = _normalize_extensions(extensions)
    query_clean = (query or "").strip().lower()
    query_tokens = [tok for tok in re.split(r"\s+", query_clean) if tok]
    capped_max = max(1, min(200, int(max_results)))

    matched_entries: list[dict[str, Any]] = []
    permission_denied_dirs: list[str] = []
    visited_dirs = 0

    # Iterative BFS directory queue: (dir_path, depth) -> finds shallower matches first!
    queue: list[tuple[Path, int]] = [(resolved_root, 0)]
    queue_idx = 0

    while queue_idx < len(queue) and visited_dirs < max_visited_dirs:
        current_dir, depth = queue[queue_idx]
        queue_idx += 1
        visited_dirs += 1

        try:
            children = list(current_dir.iterdir())
        except PermissionError:
            permission_denied_dirs.append(str(current_dir))
            if current_dir == resolved_root:
                return {
                    "ok": False,
                    "errorCode": "PERMISSION_DENIED",
                    "error": format_permission_error(resolved_root, host_app),
                    "hostApp": host_app,
                    "settingsUrl": FDA_SETTINGS_URL,
                    "instructions": build_fda_instructions(host_app),
                    "files": [],
                }
            continue
        except OSError as exc:
            if exc.errno in (errno.EPERM, errno.EACCES):
                permission_denied_dirs.append(str(current_dir))
                if current_dir == resolved_root:
                    return {
                        "ok": False,
                        "errorCode": "PERMISSION_DENIED",
                        "error": format_permission_error(resolved_root, host_app),
                        "hostApp": host_app,
                        "settingsUrl": FDA_SETTINGS_URL,
                        "instructions": build_fda_instructions(host_app),
                        "files": [],
                    }
            continue

        for entry in children:
            name = entry.name
            # Skip hidden dotfiles unless explicitly approved
            if name.startswith(".") and not explicitly_approved:
                continue

            blocked, _ = is_blocked_path(
                entry,
                home_dir=base_home,
                explicitly_approved=explicitly_approved,
            )
            if blocked:
                continue

            try:
                is_symlink = entry.is_symlink()
                if is_symlink and not explicitly_approved:
                    # Verify symlink target is also safe before following
                    sym_blocked, _ = is_blocked_path(
                        entry.resolve(),
                        home_dir=base_home,
                        explicitly_approved=False,
                    )
                    if sym_blocked:
                        continue
                is_dir = entry.is_dir()
            except (PermissionError, OSError):
                continue

            if is_dir:
                # When scanning ~ broadly, skip ~/Library app-internals unless user specifically chose ~/Library/...
                if (
                    current_dir == base_home
                    and name == "Library"
                    and resolved_root == base_home
                    and not explicitly_approved
                ):
                    continue
                if name in SKIP_TRAVERSAL_DIRS:
                    continue
                if depth < max_depth:
                    queue.append((entry, depth + 1))
                continue

            # File matching
            ext = entry.suffix.lower().lstrip(".")
            if ext_filter and ext not in ext_filter:
                continue

            try:
                rel_path = str(entry.relative_to(resolved_root))
            except ValueError:
                rel_path = name

            haystack_name = name.lower()
            haystack_rel = rel_path.lower()
            if query_tokens and not all(
                tok in haystack_name or tok in haystack_rel for tok in query_tokens
            ):
                continue

            try:
                st = entry.stat()
                size_bytes = st.st_size
                mtime = st.st_mtime
            except (PermissionError, OSError):
                continue

            # Relevance score: exact/prefix filename match > filename substring > recent mtime
            score = 0
            if query_clean:
                if haystack_name == query_clean or entry.stem.lower() == query_clean:
                    score = 300
                elif haystack_name.startswith(query_clean):
                    score = 200
                elif query_clean in haystack_name:
                    score = 120
                else:
                    score = 60

            matched_entries.append(
                {
                    "name": name,
                    "path": str(entry),
                    "relativePath": rel_path,
                    "extension": ext,
                    "sizeBytes": size_bytes,
                    "modifiedAt": dt.datetime.fromtimestamp(
                        mtime, tz=dt.timezone.utc
                    ).isoformat(),
                    "_mtime": mtime,
                    "_score": score,
                }
            )

    matched_entries.sort(key=lambda item: (item["_score"], item["_mtime"]), reverse=True)
    top_files = []
    for item in matched_entries[:capped_max]:
        item.pop("_mtime", None)
        item.pop("_score", None)
        top_files.append(item)

    result: dict[str, Any] = {
        "ok": True,
        "rootDir": str(resolved_root),
        "query": query or "",
        "extensions": sorted(ext_filter),
        "totalMatches": len(matched_entries),
        "returnedCount": len(top_files),
        "files": top_files,
        "permissionSkippedCount": len(permission_denied_dirs),
    }
    if permission_denied_dirs:
        result["permissionWarning"] = (
            f"Skipped {len(permission_denied_dirs)} protected folder(s) due to macOS permissions. "
            + build_fda_instructions(host_app)
        )
    return result


def resolve_safe_pdf_or_file(
    file_path: str | Path,
    *,
    home_dir: Path | None = None,
    explicitly_approved: bool = False,
) -> Path:
    """
    Safely resolves a file path using pathlib.Path, blocking credentials/system paths
    and searching common user folders when given a bare filename.
    """
    base_home = (home_dir or Path.home()).expanduser().resolve()
    raw = str(file_path).strip()
    if not raw:
        raise ValueError("file_path cannot be empty.")
    if CONTROL_OR_NULL_RE.search(raw) or raw.startswith("-"):
        raise ValueError("file_path contains invalid characters.")

    normalized = raw.replace("\\", "/")
    if ".." in Path(normalized).parts:
        raise ValueError("Parent directory traversal ('..') is not allowed.")

    candidates: list[Path] = []
    if normalized.startswith("~/"):
        candidates.append(base_home / normalized[2:])
    elif normalized.startswith("/"):
        candidates.append(Path(normalized))
    else:
        candidates.append(base_home / normalized)
        for folder in DEFAULT_USER_SEARCH_FOLDERS:
            candidates.append(base_home / folder / normalized)

    for candidate in candidates:
        blocked, reason = is_blocked_path(
            candidate,
            home_dir=base_home,
            explicitly_approved=explicitly_approved,
        )
        if blocked:
            raise ValueError(reason or "Access to this file is blocked.")

        try:
            resolved = candidate.resolve()
        except PermissionError as exc:
            raise PermissionError(format_permission_error(candidate)) from exc

        blocked_res, reason_res = is_blocked_path(
            resolved,
            home_dir=base_home,
            explicitly_approved=explicitly_approved,
        )
        if blocked_res:
            raise ValueError(reason_res or "Access to this file is blocked.")

        if not explicitly_approved:
            allowed_roots = [base_home, Path("/Applications").resolve()]
            volumes = Path("/Volumes")
            if volumes.exists():
                try:
                    allowed_roots.append(volumes.resolve())
                except OSError:
                    pass
            if not any(_is_subpath(resolved, root) for root in allowed_roots):
                raise ValueError("File path is outside allowed user folders.")

        try:
            if resolved.exists() and resolved.is_file():
                return resolved
        except PermissionError as exc:
            raise PermissionError(format_permission_error(resolved)) from exc

    # Fuzzy search fallback across Downloads/Documents/Desktop if bare filename wasn't exact
    if "/" not in normalized:
        stem_query = Path(normalized).stem
        for folder in DEFAULT_USER_SEARCH_FOLDERS:
            folder_path = base_home / folder
            if not folder_path.exists():
                continue
            search = list_or_search_files(
                folder_path,
                query=stem_query,
                extensions=["pdf"] if normalized.lower().endswith(".pdf") else None,
                home_dir=base_home,
                explicitly_approved=explicitly_approved,
                max_results=3,
                max_depth=3,
            )
            if search.get("ok") and search.get("files"):
                return Path(search["files"][0]["path"])

    raise FileNotFoundError(f'File "{raw}" was not found on this Mac.')


def clean_extracted_pdf_text(raw_text: str) -> str:
    """Normalizes extracted PDF text so TTS and summarizers read natural prose."""
    if not raw_text:
        return ""
    text = raw_text.replace("\x00", " ").replace("\r\n", "\n").replace("\r", "\n")
    # Common PDF ligatures
    ligatures = {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\u00a0": " ",
    }
    for src, dst in ligatures.items():
        text = text.replace(src, dst)
    # Rejoin hyphenated line breaks across words (e.g. "docu-\nment" -> "document")
    text = re.sub(r"([A-Za-z])-\n([a-z])", r"\1\2", text)
    # Collapse horizontal whitespace
    text = re.sub(r"[ \t]+", " ", text)
    # Strip standalone page-number lines like "Page 3 of 10" or "- 3 -"
    text = re.sub(r"(?m)^\s*(?:page\s+\d+(?:\s+of\s+\d+)?|-\s*\d+\s*-)\s*$", "", text, flags=re.IGNORECASE)
    # Collapse 3+ newlines into paragraph break
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


SWIFT_VISION_OCR_SNIPPET = r"""
import Foundation
import PDFKit
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count >= 3,
      let maxPages = Int(args[2]),
      let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
    fputs("INVALID_ARGS_OR_PDF\n", stderr)
    exit(1)
}

let count = min(doc.pageCount, max(1, maxPages))
var pagesOutput: [[String: Any]] = []

for idx in 0..<count {
    guard let page = doc.page(at: idx) else { continue }
    let bounds = page.bounds(for: .mediaBox)
    let scale: CGFloat = 2.0
    let size = NSSize(width: max(1, bounds.width * scale), height: max(1, bounds.height * scale))
    let img = page.thumbnail(of: size, for: .mediaBox)
    guard let tiff = img.tiffRepresentation,
          let bitmap = NSBitmapImageRep(data: tiff),
          let cgImage = bitmap.cgImage else {
        pagesOutput.append(["page": idx + 1, "text": ""])
        continue
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    try? handler.perform([request])
    let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    pagesOutput.append(["page": idx + 1, "text": lines.joined(separator: "\n")])
}

let payload: [String: Any] = ["totalPages": doc.pageCount, "pages": pagesOutput]
let data = try JSONSerialization.data(withJSONObject: payload, options: [])
FileHandle.standardOutput.write(data)
"""


def run_macos_vision_ocr(pdf_path: Path, max_pages: int = 10) -> list[dict[str, Any]] | None:
    """Runs native macOS Apple PDFKit + Vision OCR without external binaries."""
    if sys.platform != "darwin" or not Path("/usr/bin/swift").exists():
        return None
    try:
        proc = subprocess.run(
            ["/usr/bin/swift", "-e", SWIFT_VISION_OCR_SNIPPET, str(pdf_path), str(max_pages)],
            check=True,
            capture_output=True,
            text=True,
            timeout=45,
        )
        parsed = json.loads(proc.stdout)
        pages = parsed.get("pages")
        return pages if isinstance(pages, list) else None
    except (subprocess.SubprocessError, OSError, json.JSONDecodeError):
        return None


def read_pdf_text(
    file_path: str | Path,
    max_pages: int = 20,
    *,
    home_dir: Path | None = None,
    explicitly_approved: bool = False,
    trigger_ocr_fallback: bool = False,
    ocr_runner: Callable[[Path, int], list[dict[str, Any]] | None] | None = None,
) -> dict[str, Any]:
    """
    Extracts text cleanly from a local PDF using pdfplumber / pypdf.
    Detects scanned/image-only PDFs so OCR fallback can be reported or triggered automatically.
    """
    host_app = detect_host_application()
    capped_pages = max(1, min(200, int(max_pages)))

    try:
        resolved = resolve_safe_pdf_or_file(
            file_path,
            home_dir=home_dir,
            explicitly_approved=explicitly_approved,
        )
    except PermissionError as exc:
        return {
            "ok": False,
            "errorCode": "PERMISSION_DENIED",
            "error": str(exc),
            "hostApp": host_app,
            "settingsUrl": FDA_SETTINGS_URL,
            "instructions": build_fda_instructions(host_app),
        }
    except (ValueError, FileNotFoundError) as exc:
        return {
            "ok": False,
            "errorCode": "FILE_ERROR",
            "error": str(exc),
        }

    if resolved.suffix.lower() != ".pdf":
        return {
            "ok": False,
            "errorCode": "NOT_A_PDF",
            "error": f'"{resolved.name}" is not a PDF file.',
        }

    try:
        size_bytes = resolved.stat().st_size
    except PermissionError:
        return {
            "ok": False,
            "errorCode": "PERMISSION_DENIED",
            "error": format_permission_error(resolved, host_app),
            "hostApp": host_app,
            "settingsUrl": FDA_SETTINGS_URL,
            "instructions": build_fda_instructions(host_app),
        }

    total_pages = 0
    page_texts: list[dict[str, Any]] = []
    embedded_image_count = 0
    extractor_used = "none"

    # 1. Primary extraction with pdfplumber (layout-aware)
    pdfplumber_error: str | None = None
    try:
        import pdfplumber

        with pdfplumber.open(str(resolved)) as pdf:
            total_pages = len(pdf.pages)
            limit = min(total_pages, capped_pages)
            for idx in range(limit):
                page = pdf.pages[idx]
                try:
                    embedded_image_count += len(page.images or [])
                except Exception:
                    pass
                raw_page_text = page.extract_text(x_tolerance=2, y_tolerance=3) or ""
                cleaned = clean_extracted_pdf_text(raw_page_text)
                page_texts.append({"page": idx + 1, "text": cleaned})
            extractor_used = "pdfplumber"
    except ImportError:
        pdfplumber_error = "pdfplumber not installed"
    except PermissionError:
        return {
            "ok": False,
            "errorCode": "PERMISSION_DENIED",
            "error": format_permission_error(resolved, host_app),
            "hostApp": host_app,
            "settingsUrl": FDA_SETTINGS_URL,
            "instructions": build_fda_instructions(host_app),
        }
    except Exception as exc:
        pdfplumber_error = str(exc)

    # 2. Fallback or supplement with pypdf when pdfplumber is unavailable or yielded empty pages
    need_pypdf = extractor_used == "none" or all(not p["text"] for p in page_texts)
    if need_pypdf:
        try:
            from pypdf import PdfReader

            reader = PdfReader(str(resolved))
            if reader.is_encrypted:
                try:
                    reader.decrypt("")
                except Exception:
                    return {
                        "ok": False,
                        "errorCode": "PDF_ENCRYPTED",
                        "error": f'PDF "{resolved.name}" is password-protected.',
                    }

            total_pages = len(reader.pages)
            limit = min(total_pages, capped_pages)
            pypdf_pages: list[dict[str, Any]] = []
            for idx in range(limit):
                page = reader.pages[idx]
                try:
                    resources = page.get("/Resources")
                    if resources and "/XObject" in resources:
                        embedded_image_count += 1
                except Exception:
                    pass
                raw_page_text = page.extract_text() or ""
                cleaned = clean_extracted_pdf_text(raw_page_text)
                pypdf_pages.append({"page": idx + 1, "text": cleaned})

            if extractor_used == "none" or sum(len(p["text"]) for p in pypdf_pages) > sum(
                len(p["text"]) for p in page_texts
            ):
                page_texts = pypdf_pages
                extractor_used = "pypdf"
        except ImportError:
            if extractor_used == "none":
                return {
                    "ok": False,
                    "errorCode": "MISSING_PDF_ENGINE",
                    "error": "Neither pdfplumber nor pypdf is installed in the Python environment.",
                }
        except Exception as exc:
            if extractor_used == "none":
                return {
                    "ok": False,
                    "errorCode": "PDF_PARSE_ERROR",
                    "error": f'Could not read PDF "{resolved.name}": {pdfplumber_error or exc}',
                }

    pages_read = len(page_texts)
    combined_text = "\n\n".join(p["text"] for p in page_texts if p["text"]).strip()
    alpha_chars = len(re.findall(r"\w", combined_text))
    avg_chars_per_page = (alpha_chars / pages_read) if pages_read > 0 else 0.0

    # Detect scanned / image-only PDF
    is_scanned = pages_read > 0 and (
        alpha_chars < 30 or (avg_chars_per_page < 20 and embedded_image_count > 0)
    )
    ocr_triggered = False
    ocr_available = (ocr_runner is not None) or (
        sys.platform == "darwin" and Path("/usr/bin/swift").exists()
    )

    if is_scanned and trigger_ocr_fallback:
        runner = ocr_runner or run_macos_vision_ocr
        ocr_pages = runner(resolved, min(pages_read, 15))
        if ocr_pages:
            cleaned_ocr_pages = [
                {
                    "page": int(p.get("page", idx + 1)),
                    "text": clean_extracted_pdf_text(str(p.get("text", ""))),
                }
                for idx, p in enumerate(ocr_pages)
            ]
            ocr_combined = "\n\n".join(
                p["text"] for p in cleaned_ocr_pages if p["text"]
            ).strip()
            if len(ocr_combined) > len(combined_text):
                page_texts = cleaned_ocr_pages
                combined_text = ocr_combined
                alpha_chars = len(re.findall(r"\w", combined_text))
                extractor_used = "macos_vision_ocr"
                ocr_triggered = True

    note: str | None = None
    if is_scanned and not ocr_triggered:
        note = (
            "Scanned or image-only PDF detected (minimal selectable text layer). "
            "OCR fallback can be triggered via trigger_ocr_fallback=True."
        )
    elif is_scanned and ocr_triggered:
        note = "Scanned/image-only PDF detected; extracted text via native macOS Vision OCR fallback."

    return {
        "ok": True,
        "fileName": resolved.name,
        "filePath": str(resolved),
        "sizeBytes": size_bytes,
        "totalPages": total_pages,
        "pagesRead": pages_read,
        "truncated": total_pages > pages_read,
        "extractor": extractor_used,
        "charCount": len(combined_text),
        "isScanned": is_scanned,
        "ocrFallbackRecommended": bool(is_scanned and not ocr_triggered),
        "ocrFallbackAvailable": ocr_available,
        "ocrTriggered": ocr_triggered,
        "note": note,
        "text": combined_text,
        "pages": page_texts,
    }


def _clean_text_for_speech(raw_text: str) -> str:
    """Strips markdown noise and raw URLs so TTS narration sounds natural and smooth."""
    text = raw_text.strip()
    if not text:
        return ""
    # Replace markdown links [label](url) -> label
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    # Remove raw URLs
    text = re.sub(r"https?://\S+", "", text)
    # Strip markdown emphasis/headings/bullets
    text = re.sub(r"[*_`#~]+", "", text)
    text = re.sub(r"(?m)^\s*[-•]\s+", "", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def _split_oversized_sentence(sentence: str, max_chars: int) -> list[str]:
    """Splits a single sentence longer than max_chars on natural clause/word boundaries."""
    pieces: list[str] = []
    remaining = sentence.strip()
    target = max(200, int(max_chars * 0.85))

    while len(remaining) > max_chars:
        window = remaining[:max_chars]
        # Prefer clause punctuation (; , : — –) near target..max_chars
        clause_split = -1
        for match in re.finditer(r"[;,:—–]\s+", window):
            if match.end() >= int(max_chars * 0.5):
                clause_split = match.end()
        if clause_split > 0:
            pieces.append(remaining[:clause_split].strip())
            remaining = remaining[clause_split:].strip()
            continue

        # Fall back to last whitespace before max_chars
        space_idx = window.rfind(" ", int(max_chars * 0.5), max_chars)
        if space_idx <= 0:
            space_idx = window.rfind(" ")
        if space_idx <= 0:
            space_idx = min(target, max_chars)

        pieces.append(remaining[:space_idx].strip())
        remaining = remaining[space_idx:].strip()

    if remaining:
        pieces.append(remaining)
    return pieces


def chunk_text_for_narration(
    text: str,
    *,
    min_chars: int = 400,
    max_chars: int = 600,
) -> list[str]:
    """
    Splits spoken prose into natural sentence-aligned chunks of ~400-600 characters
    so streaming TTS synthesis has low time-to-first-audio and zero playback lag.
    """
    cleaned = _clean_text_for_speech(text)
    if not cleaned:
        return []

    safe_max = max(120, int(max_chars))
    safe_min = max(80, min(int(min_chars), safe_max - 40))

    # Split on English & Hindi Devanagari sentence terminators (. ! ? । ॥)
    raw_sentences = re.split(r"(?<=[.!?।॥])\s+", cleaned)
    sentences: list[str] = []
    for seg in raw_sentences:
        trimmed = seg.strip()
        if not trimmed:
            continue
        if len(trimmed) > safe_max:
            sentences.extend(_split_oversized_sentence(trimmed, safe_max))
        else:
            sentences.append(trimmed)

    chunks: list[str] = []
    current = ""

    for sentence in sentences:
        if not current:
            current = sentence
            continue

        candidate = f"{current} {sentence}"
        if len(candidate) <= safe_max:
            current = candidate
        else:
            chunks.append(current)
            current = sentence

        # Flush cleanly once we are inside the sweet ~400-600 char window and near upper comfort bound
        if len(current) >= safe_min + int((safe_max - safe_min) * 0.6):
            chunks.append(current)
            current = ""

    if current:
        # If trailing tail is tiny (< 120 chars) and can merge cleanly without breaching safe_max, merge it
        if chunks and len(current) < 120 and len(chunks[-1]) + 1 + len(current) <= safe_max:
            chunks[-1] = f"{chunks[-1]} {current}"
        else:
            chunks.append(current)

    return chunks


# ---------------------------------------------------------------------------
# Safe Folder Organization & Reversible Undo Logs (~/.mayra/move_logs/<id>.json)
# ---------------------------------------------------------------------------

BY_TYPE_EXTENSION_GROUPS: tuple[tuple[str, frozenset[str]], ...] = (
    ("PDFs", frozenset({"pdf"})),
    (
        "Images",
        frozenset(
            {
                "png",
                "jpg",
                "jpeg",
                "gif",
                "webp",
                "svg",
                "heic",
                "heif",
                "bmp",
                "tiff",
                "tif",
                "ico",
                "raw",
                "cr2",
                "nef",
                "psd",
                "ai",
                "avif",
            }
        ),
    ),
    (
        "Videos",
        frozenset(
            {"mp4", "mov", "mkv", "webm", "avi", "m4v", "flv", "wmv", "mpeg", "mpg", "3gp"}
        ),
    ),
    (
        "Docs",
        frozenset(
            {
                "doc",
                "docx",
                "txt",
                "rtf",
                "odt",
                "pages",
                "xls",
                "xlsx",
                "csv",
                "tsv",
                "ods",
                "numbers",
                "ppt",
                "pptx",
                "odp",
                "keynote",
                "epub",
                "md",
                "tex",
            }
        ),
    ),
    (
        "Archives",
        frozenset({"zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg", "iso", "pkg"}),
    ),
    (
        "Audio",
        frozenset(
            {"mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "wma", "aiff", "alac", "mid", "midi"}
        ),
    ),
    (
        "Code",
        frozenset(
            {
                "py",
                "js",
                "jsx",
                "ts",
                "tsx",
                "json",
                "yaml",
                "yml",
                "toml",
                "xml",
                "html",
                "css",
                "scss",
                "sh",
                "zsh",
                "bash",
                "rb",
                "go",
                "rs",
                "java",
                "kt",
                "swift",
                "c",
                "cc",
                "cpp",
                "h",
                "hpp",
                "sql",
                "ipynb",
                "vue",
                "svelte",
                "php",
                "lua",
                "r",
            }
        ),
    ),
)

ORGANIZE_SKIP_NAMES: frozenset[str] = frozenset(
    {
        ".ds_store",
        ".localized",
        "library",
        ".git",
        ".ssh",
        ".mayra",
        "applications",
        "system",
        "_myraa_trash_review",
    }
)

PROTECTED_MOVE_SYSTEM_ROOTS: tuple[str, ...] = (
    "/Applications",
    "/System",
    "/Library",
    "/private",
    "/etc",
    "/var",
    "/sbin",
    "/bin",
    "/usr",
    "/dev",
    "/cores",
    "/net",
)

PROTECTED_MOVE_HOME_SUBPATHS: tuple[str, ...] = (
    "Applications",
    "Library",
    "Library/Keychains",
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    ".mayra",
    ".git",
)

SAFE_LOG_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,95}$")


def is_protected_move_path(candidate: Path, *, home_dir: Path | None = None) -> tuple[bool, str | None]:
    """
    Strictly blocks moving or organizing files inside protected/system paths
    (Applications, System, Library / Library/Keychains, .ssh, .git, etc.).
    Never allows overrides.
    """
    base_home = (home_dir or Path.home()).expanduser().resolve()

    paths_to_check = [candidate]
    try:
        resolved = candidate.resolve()
        if resolved != candidate:
            paths_to_check.append(resolved)
    except (PermissionError, OSError):
        pass

    for path_item in paths_to_check:
        path_str = str(path_item)
        inside_home = _is_subpath(path_item, base_home)

        if not inside_home:
            for sys_root in PROTECTED_MOVE_SYSTEM_ROOTS:
                sys_p = Path(sys_root)
                if path_str == sys_root or path_str.startswith(sys_root + os.sep):
                    return True, f'Organizing or moving files inside protected path "{sys_root}" is strictly blocked.'
                try:
                    if _is_subpath(path_item, sys_p.resolve()):
                        return True, f'Organizing or moving files inside protected path "{sys_root}" is strictly blocked.'
                except (PermissionError, OSError):
                    pass

        for rel_sub in PROTECTED_MOVE_HOME_SUBPATHS:
            protected_home_sub = base_home / rel_sub
            if _is_subpath(path_item, protected_home_sub):
                return True, f'Organizing or moving files inside protected path "~/{rel_sub}" is strictly blocked.'

        for part in path_item.parts:
            lower = part.lower()
            if lower in {".ssh", ".aws", ".gnupg", ".kube", ".docker", "keychains", ".git"}:
                return True, f'Organizing or moving files inside protected directory "{part}" is strictly blocked.'
            for pattern in BLOCKED_FILE_PATTERNS:
                if pattern.match(part):
                    return True, f'Moving credential or key file "{part}" is strictly blocked.'

    return False, None


def validate_organize_root(root_dir: str | Path, *, home_dir: Path | None = None) -> Path:
    """Validates root_dir for organize_folder, enforcing strict user-folder & protected-path boundaries."""
    base_home = (home_dir or Path.home()).expanduser().resolve()
    raw = str(root_dir).strip() if root_dir is not None else ""
    if not raw:
        raise ValueError("root_dir is required for organize_folder (e.g., '~/Downloads' or '~/Desktop').")
    if CONTROL_OR_NULL_RE.search(raw) or raw.startswith("-"):
        raise ValueError("Invalid root_dir path.")

    normalized = raw.replace("\\", "/")
    if normalized != "/" and ".." in Path(normalized).parts:
        raise ValueError("Parent directory traversal ('..') is not allowed.")

    if normalized == "~":
        target = base_home
    elif normalized.startswith("~/"):
        target = base_home / normalized[2:]
    elif normalized.startswith("/"):
        target = Path(normalized)
    else:
        target = base_home / normalized

    protected, reason = is_protected_move_path(target, home_dir=base_home)
    if protected:
        raise ValueError(reason or "Organizing this protected path is blocked.")

    try:
        resolved = target.resolve()
    except PermissionError as exc:
        raise PermissionError(format_permission_error(target)) from exc

    protected_res, reason_res = is_protected_move_path(resolved, home_dir=base_home)
    if protected_res:
        raise ValueError(reason_res or "Organizing this protected path is blocked.")

    allowed_roots = [base_home]
    volumes = Path("/Volumes")
    if volumes.exists():
        try:
            allowed_roots.append(volumes.resolve())
        except OSError:
            pass
    if not any(_is_subpath(resolved, allowed) for allowed in allowed_roots):
        raise ValueError(
            f'Path "{resolved}" is outside allowed user folders. Protected/system locations cannot be organized.'
        )

    try:
        if not resolved.exists():
            raise FileNotFoundError(f'Directory "{raw}" was not found on this Mac.')
        if not resolved.is_dir():
            raise NotADirectoryError(f'"{raw}" is a file, not a directory.')
    except PermissionError as exc:
        raise PermissionError(format_permission_error(resolved)) from exc

    return resolved


def _sanitize_target_subfolder(raw_folder: str) -> str:
    cleaned = raw_folder.strip().replace("\\", "/").strip("/")
    if not cleaned or CONTROL_OR_NULL_RE.search(cleaned):
        raise ValueError("Custom target folder name cannot be empty.")
    parts = [p.strip() for p in cleaned.split("/") if p.strip()]
    if not parts:
        raise ValueError("Custom target folder name cannot be empty.")
    for part in parts:
        if part in (".", "..") or part.startswith("."):
            raise ValueError(f'Disallowed target folder segment "{part}".')
        if part.lower() in {"library", "system", "applications", "keychains"}:
            raise ValueError(f'Protected target folder name "{part}" is not allowed.')
        if re.search(r"[:\x00]", part):
            raise ValueError(f'Invalid characters in target folder "{part}".')
    return "/".join(parts)


def _parse_rules(
    rules: str | Mapping[str, Any] | None
) -> tuple[str, dict[str, Any] | None]:
    """
    Normalizes rules into ("by_type", None), ("by_date", None), or ("custom", mapping_dict).
    """
    if rules is None:
        return "by_type", None
    if isinstance(rules, Mapping):
        return "custom", dict(rules)
    if isinstance(rules, str):
        trimmed = rules.strip()
        if not trimmed or trimmed.lower() == "by_type":
            return "by_type", None
        if trimmed.lower() == "by_date":
            return "by_date", None
        if trimmed.startswith("{"):
            try:
                parsed = json.loads(trimmed)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Invalid custom rules JSON: {exc}") from exc
            if not isinstance(parsed, dict) or not parsed:
                raise ValueError("Custom rules JSON must be a non-empty object mapping.")
            return "custom", parsed
        raise ValueError(
            'rules must be "by_type", "by_date", or a custom folder mapping object/JSON.'
        )
    raise ValueError('rules must be "by_type", "by_date", or a custom folder mapping.')


def _classify_by_type(ext: str) -> str:
    lower_ext = ext.lower().lstrip(".")
    for folder_name, ext_set in BY_TYPE_EXTENSION_GROUPS:
        if lower_ext in ext_set:
            return folder_name
    return "Other"


def _classify_by_custom_mapping(file_path: Path, mapping: Mapping[str, Any]) -> str | None:
    """
    Supports two intuitive custom mapping formats:
      1) Folder -> list of extensions/globs: {"Invoices": ["pdf", "*invoice*"], "Photos": ["png", "jpg"]}
      2) Pattern/extension -> Folder: {"pdf": "Invoices", ".png": "Photos", "*receipt*": "Receipts", "default": "Other"}
    Returns None if no rule matches and no "default"/"*" fallback is specified.
    """
    name_lower = file_path.name.lower()
    ext_lower = file_path.suffix.lower().lstrip(".")

    # Detect format 1 (values are lists/tuples/sets)
    has_sequence_values = any(
        isinstance(v, (list, tuple, set)) for v in mapping.values()
    )
    if has_sequence_values:
        default_folder: str | None = None
        for raw_folder, patterns in mapping.items():
            safe_folder = _sanitize_target_subfolder(str(raw_folder))
            if isinstance(patterns, str):
                pattern_list = [patterns]
            elif isinstance(patterns, (list, tuple, set)):
                pattern_list = [str(p) for p in patterns]
            else:
                continue

            for pat in pattern_list:
                p = pat.strip().lower()
                if not p:
                    continue
                if p in ("*", "default", "other"):
                    default_folder = safe_folder
                    continue
                if any(ch in p for ch in ("*", "?", "[")):
                    if fnmatch.fnmatch(name_lower, p):
                        return safe_folder
                elif ext_lower == p.lstrip("."):
                    return safe_folder
        return default_folder

    # Format 2: extension or glob -> folder name
    default_target: str | None = None
    for raw_pat, raw_folder in mapping.items():
        if not isinstance(raw_folder, str) or not raw_folder.strip():
            continue
        safe_folder = _sanitize_target_subfolder(raw_folder)
        p = str(raw_pat).strip().lower()
        if p in ("*", "default", "other"):
            default_target = safe_folder
            continue
        if any(ch in p for ch in ("*", "?", "[")):
            if fnmatch.fnmatch(name_lower, p):
                return safe_folder
        elif ext_lower == p.lstrip("."):
            return safe_folder

    return default_target


def _split_stem_and_suffix(file_name: str) -> tuple[str, str]:
    lower = file_name.lower()
    for compound in (".tar.gz", ".tar.bz2", ".tar.xz"):
        if lower.endswith(compound) and len(file_name) > len(compound):
            return file_name[: -len(compound)], file_name[-len(compound) :]
    p = Path(file_name)
    return p.stem, p.suffix


def _next_available_destination(
    target_dir: Path,
    file_name: str,
    reserved: set[Path] | None = None,
) -> Path:
    """
    Computes a non-overwriting destination path, appending _1, _2, ... when a filename already exists.
    """
    candidate = target_dir / file_name
    if not candidate.exists() and (reserved is None or candidate not in reserved):
        if reserved is not None:
            reserved.add(candidate)
        return candidate

    stem, suffix = _split_stem_and_suffix(file_name)
    counter = 1
    while True:
        next_candidate = target_dir / f"{stem}_{counter}{suffix}"
        if not next_candidate.exists() and (reserved is None or next_candidate not in reserved):
            if reserved is not None:
                reserved.add(next_candidate)
            return next_candidate
        counter += 1


def _get_move_logs_dir(home_dir: Path | None = None, move_logs_dir: Path | None = None) -> Path:
    if move_logs_dir is not None:
        return move_logs_dir.expanduser().resolve()
    base_home = (home_dir or Path.home()).expanduser().resolve()
    return base_home / ".mayra" / "move_logs"


def detect_open_files(directory: Path, timeout: float = 6.0) -> set[str]:
    """
    Returns absolute paths of files currently held open by any process inside `directory`
    (non-recursive) using `lsof -Fn +d`, so the organizer never moves in-use files.
    """
    lsof_bin = shutil.which("lsof") or ("/usr/sbin/lsof" if Path("/usr/sbin/lsof").exists() else None)
    if not lsof_bin:
        return set()
    try:
        proc = subprocess.run(
            [lsof_bin, "-Fn", "+d", str(directory)],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except (subprocess.SubprocessError, OSError):
        return set()
    open_paths: set[str] = set()
    for line in proc.stdout.splitlines():
        if line.startswith("n/"):
            try:
                open_paths.add(str(Path(line[1:]).resolve()))
            except OSError:
                open_paths.add(line[1:])
    return open_paths


OrganizeEventSink = Callable[[dict[str, Any]], None]


def organize_folder(
    root_dir: str | Path,
    rules: str | Mapping[str, Any] | None = "by_type",
    dry_run: bool = True,
    *,
    home_dir: Path | None = None,
    move_logs_dir: Path | None = None,
    event_sink: OrganizeEventSink | None = None,
    cancel_check: Callable[[], bool] | None = None,
    pace_ms: int = 0,
    skip_open_files: bool = True,
    open_files_provider: Callable[[Path], set[str]] | None = None,
) -> dict[str, Any]:
    """
    Safely plans (dry_run=True) or executes (dry_run=False) file organization inside root_dir.
    - Supports rules="by_type", rules="by_date" (YYYY-MM), or custom folder mappings.
    - Skips hidden/system files (.DS_Store, Library, .git, dotfiles, symlinks, credentials).
    - Never overwrites existing files (appends _1, _2, ...).
    - Never touches protected/system paths (Applications, System, Library/Keychains, .ssh).
    - Writes undo log to ~/.mayra/move_logs/<id>.json on execution.
    """
    base_home = (home_dir or Path.home()).expanduser().resolve()
    host_app = detect_host_application()

    try:
        resolved_root = validate_organize_root(root_dir, home_dir=base_home)
        rule_mode, custom_map = _parse_rules(rules)
    except PermissionError as exc:
        return {
            "ok": False,
            "errorCode": "PERMISSION_DENIED",
            "error": str(exc),
            "hostApp": host_app,
            "settingsUrl": FDA_SETTINGS_URL,
            "instructions": build_fda_instructions(host_app),
            "moves": [],
        }
    except (ValueError, FileNotFoundError, NotADirectoryError) as exc:
        return {
            "ok": False,
            "errorCode": "INVALID_ORGANIZE_REQUEST",
            "error": str(exc),
            "moves": [],
        }

    try:
        entries = sorted(resolved_root.iterdir(), key=lambda p: p.name.lower())
    except PermissionError:
        return {
            "ok": False,
            "errorCode": "PERMISSION_DENIED",
            "error": format_permission_error(resolved_root, host_app),
            "hostApp": host_app,
            "settingsUrl": FDA_SETTINGS_URL,
            "instructions": build_fda_instructions(host_app),
            "moves": [],
        }

    def emit(event: dict[str, Any]) -> None:
        if event_sink is not None:
            try:
                event_sink(event)
            except Exception:
                pass

    def pace(multiplier: float = 1.0) -> None:
        if pace_ms > 0:
            time.sleep((pace_ms * multiplier) / 1000.0)

    def is_cancelled() -> bool:
        return bool(cancel_check and cancel_check())

    open_paths: set[str] = set()
    if skip_open_files:
        provider = open_files_provider or detect_open_files
        try:
            open_paths = provider(resolved_root)
        except Exception:
            open_paths = set()

    candidate_entries = [e for e in entries if not e.name.startswith(".")]
    emit(
        {
            "event": "scan_start",
            "rootDir": str(resolved_root),
            "total": len(candidate_entries),
            "dryRun": dry_run,
            "rules": rules if isinstance(rules, str) else "custom",
        }
    )

    planned_items: list[tuple[Path, str]] = []
    skipped_files: list[str] = []
    skipped_open: list[str] = []
    scan_index = 0

    for entry in entries:
        name = entry.name
        # Always skip hidden dotfiles (.DS_Store, .git, .env, .ssh, etc.) and system names
        if name.startswith(".") or name.lower() in ORGANIZE_SKIP_NAMES:
            skipped_files.append(name)
            continue

        scan_index += 1
        if is_cancelled():
            break

        protected, _ = is_protected_move_path(entry, home_dir=base_home)
        if protected:
            skipped_files.append(name)
            emit({"event": "scanning_file", "name": name, "index": scan_index, "total": len(candidate_entries), "skipped": "protected"})
            continue

        try:
            # Skip symlinks and directories (only organize loose regular files at root_dir)
            if entry.is_symlink() or entry.is_dir() or not entry.is_file():
                continue
            stat_info = entry.stat()
        except (PermissionError, OSError):
            skipped_files.append(name)
            continue

        try:
            resolved_entry = str(entry.resolve())
        except OSError:
            resolved_entry = str(entry)
        if resolved_entry in open_paths:
            skipped_files.append(name)
            skipped_open.append(name)
            emit({"event": "scanning_file", "name": name, "index": scan_index, "total": len(candidate_entries), "skipped": "open_file"})
            pace(0.5)
            continue

        if rule_mode == "by_type":
            target_subfolder = _classify_by_type(entry.suffix)
        elif rule_mode == "by_date":
            local_dt = dt.datetime.fromtimestamp(stat_info.st_mtime)
            target_subfolder = local_dt.strftime("%Y-%m")
        else:
            matched_folder = _classify_by_custom_mapping(entry, custom_map or {})
            if not matched_folder:
                skipped_files.append(name)
                continue
            target_subfolder = matched_folder

        planned_items.append((entry, target_subfolder))
        emit(
            {
                "event": "scanning_file",
                "name": name,
                "index": scan_index,
                "total": len(candidate_entries),
                "target": target_subfolder,
            }
        )
        pace(0.5)

    reserved_destinations: set[Path] = set()
    category_counts: dict[str, int] = {}
    planned_moves: list[dict[str, str]] = []

    for src_path, subfolder in planned_items:
        target_dir = resolved_root / subfolder
        protected_dst, _ = is_protected_move_path(target_dir, home_dir=base_home)
        if protected_dst or not _is_subpath(target_dir.resolve() if target_dir.exists() else target_dir, resolved_root):
            skipped_files.append(src_path.name)
            continue

        dest_path = _next_available_destination(target_dir, src_path.name, reserved_destinations)
        category_counts[subfolder] = category_counts.get(subfolder, 0) + 1
        planned_moves.append(
            {
                "source": str(src_path),
                "destination": str(dest_path),
                "fileName": src_path.name,
                "destinationName": dest_path.name,
                "targetFolder": subfolder,
            }
        )

    rules_label: Any = custom_map if rule_mode == "custom" else rule_mode

    if dry_run:
        emit(
            {
                "event": "scan_complete",
                "dryRun": True,
                "rootDir": str(resolved_root),
                "moveCount": len(planned_moves),
                "categoryCounts": category_counts,
                "skippedCount": len(skipped_files),
                "cancelled": is_cancelled(),
            }
        )
        return {
            "ok": True,
            "dryRun": True,
            "rootDir": str(resolved_root),
            "rules": rules_label,
            "moveCount": len(planned_moves),
            "categoryCounts": category_counts,
            "skippedCount": len(skipped_files),
            "skippedOpenFiles": skipped_open,
            "moves": planned_moves,
        }

    if not planned_moves:
        emit(
            {
                "event": "scan_complete",
                "dryRun": False,
                "rootDir": str(resolved_root),
                "moveCount": 0,
                "logId": None,
                "categoryCounts": {},
                "skippedCount": len(skipped_files),
                "cancelled": is_cancelled(),
            }
        )
        return {
            "ok": True,
            "dryRun": False,
            "logId": None,
            "rootDir": str(resolved_root),
            "rules": rules_label,
            "moveCount": 0,
            "categoryCounts": {},
            "skippedCount": len(skipped_files),
            "moves": [],
        }

    # Execute moves safely (dry_run=False) and record ~/.mayra/move_logs/<id>.json
    now_utc = dt.datetime.now(tz=dt.timezone.utc)
    log_id = f"org_{now_utc.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    logs_dir = _get_move_logs_dir(home_dir=base_home, move_logs_dir=move_logs_dir)

    executed_moves: list[dict[str, str]] = []
    created_dirs: list[str] = []
    exec_counts: dict[str, int] = {}

    try:
        logs_dir.mkdir(parents=True, exist_ok=True)
    except PermissionError as exc:
        return {
            "ok": False,
            "errorCode": "PERMISSION_DENIED",
            "error": format_permission_error(logs_dir, host_app),
            "instructions": build_fda_instructions(host_app),
            "moves": [],
        }

    cancelled = False
    total_moves = len(planned_moves)
    for move_index, item in enumerate(planned_moves, start=1):
        if is_cancelled():
            cancelled = True
            break
        src = Path(item["source"])
        subfolder = item["targetFolder"]
        if not src.exists() or not src.is_file() or src.is_symlink():
            continue

        target_dir = resolved_root / subfolder
        if not target_dir.exists():
            target_dir.mkdir(parents=True, exist_ok=True)
            created_dirs.append(str(target_dir))
        else:
            target_dir.mkdir(parents=True, exist_ok=True)

        # Re-verify collision safety at the exact moment of move
        final_dest = _next_available_destination(target_dir, src.name)
        shutil.move(str(src), str(final_dest))

        exec_counts[subfolder] = exec_counts.get(subfolder, 0) + 1
        executed_moves.append(
            {
                "source": str(src),
                "destination": str(final_dest),
                "fileName": src.name,
                "destinationName": final_dest.name,
                "targetFolder": subfolder,
            }
        )
        emit(
            {
                "event": "moving_file",
                "from": str(src),
                "to": str(final_dest),
                "name": src.name,
                "targetFolder": subfolder,
                "index": move_index,
                "total": total_moves,
            }
        )
        pace(1.0)

    if not executed_moves:
        emit(
            {
                "event": "scan_complete",
                "dryRun": False,
                "rootDir": str(resolved_root),
                "moveCount": 0,
                "logId": None,
                "categoryCounts": {},
                "skippedCount": len(skipped_files),
                "cancelled": cancelled,
            }
        )
        return {
            "ok": True,
            "dryRun": False,
            "logId": None,
            "rootDir": str(resolved_root),
            "rules": rules_label,
            "moveCount": 0,
            "categoryCounts": {},
            "skippedCount": len(skipped_files),
            "skippedOpenFiles": skipped_open,
            "cancelled": cancelled,
            "moves": [],
        }

    log_file = logs_dir / f"{log_id}.json"
    log_payload = {
        "logId": log_id,
        "createdAt": now_utc.isoformat(),
        "rootDir": str(resolved_root),
        "rules": rules_label,
        "moveCount": len(executed_moves),
        "undone": False,
        "undoneAt": None,
        "cancelled": cancelled,
        "createdDirs": created_dirs,
        "moves": [
            {"source": m["source"], "destination": m["destination"]}
            for m in executed_moves
        ],
    }
    log_file.write_text(json.dumps(log_payload, indent=2, ensure_ascii=False), encoding="utf-8")

    emit(
        {
            "event": "scan_complete",
            "dryRun": False,
            "rootDir": str(resolved_root),
            "moveCount": len(executed_moves),
            "logId": log_id,
            "categoryCounts": exec_counts,
            "skippedCount": len(skipped_files),
            "cancelled": cancelled,
        }
    )

    return {
        "ok": True,
        "dryRun": False,
        "logId": log_id,
        "logPath": str(log_file),
        "rootDir": str(resolved_root),
        "rules": rules_label,
        "moveCount": len(executed_moves),
        "categoryCounts": exec_counts,
        "skippedCount": len(skipped_files),
        "skippedOpenFiles": skipped_open,
        "cancelled": cancelled,
        "moves": executed_moves,
    }


def list_organize_logs(
    *,
    home_dir: Path | None = None,
    move_logs_dir: Path | None = None,
    limit: int = 15,
) -> dict[str, Any]:
    """Lists recent JSON move logs stored in ~/.mayra/move_logs/."""
    logs_dir = _get_move_logs_dir(home_dir=home_dir, move_logs_dir=move_logs_dir)
    if not logs_dir.exists():
        return {"ok": True, "logs": []}

    records: list[dict[str, Any]] = []
    for path_item in sorted(logs_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            data = json.loads(path_item.read_text(encoding="utf-8"))
            records.append(
                {
                    "logId": data.get("logId") or path_item.stem,
                    "createdAt": data.get("createdAt"),
                    "rootDir": data.get("rootDir"),
                    "rules": data.get("rules"),
                    "moveCount": data.get("moveCount", len(data.get("moves", []))),
                    "undone": bool(data.get("undone", False)),
                    "undoneAt": data.get("undoneAt"),
                }
            )
            if len(records) >= limit:
                break
        except (OSError, json.JSONDecodeError):
            continue

    return {"ok": True, "logsDir": str(logs_dir), "logs": records}


def undo_organize(
    log_id: str | None = None,
    *,
    home_dir: Path | None = None,
    move_logs_dir: Path | None = None,
) -> dict[str, Any]:
    """
    Reverts a previous organize_folder batch from ~/.mayra/move_logs/<log_id>.json.
    If log_id is omitted or "latest", reverts the most recent non-undone move log.
    """
    base_home = (home_dir or Path.home()).expanduser().resolve()
    logs_dir = _get_move_logs_dir(home_dir=base_home, move_logs_dir=move_logs_dir)

    if not logs_dir.exists():
        return {
            "ok": False,
            "errorCode": "LOG_NOT_FOUND",
            "error": "No organize move logs exist yet in ~/.mayra/move_logs.",
        }

    cleaned_id = (log_id or "").strip()
    log_file: Path | None = None

    if not cleaned_id or cleaned_id.lower() == "latest":
        candidates = sorted(
            logs_dir.glob("*.json"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for cand in candidates:
            try:
                parsed_cand = json.loads(cand.read_text(encoding="utf-8"))
                if not parsed_cand.get("undone"):
                    log_file = cand
                    cleaned_id = str(parsed_cand.get("logId") or cand.stem)
                    break
            except (OSError, json.JSONDecodeError):
                continue
        if log_file is None:
            return {
                "ok": False,
                "errorCode": "NOTHING_TO_UNDO",
                "error": "No active (un-reverted) organize batch found to undo.",
            }
    else:
        if cleaned_id.endswith(".json"):
            cleaned_id = cleaned_id[:-5]
        if not SAFE_LOG_ID_RE.match(cleaned_id):
            return {
                "ok": False,
                "errorCode": "INVALID_LOG_ID",
                "error": f'Invalid move log ID "{log_id}".',
            }
        candidate_file = (logs_dir / f"{cleaned_id}.json").resolve()
        if not _is_subpath(candidate_file, logs_dir) or not candidate_file.exists():
            return {
                "ok": False,
                "errorCode": "LOG_NOT_FOUND",
                "error": f'Move log "{cleaned_id}" was not found in ~/.mayra/move_logs.',
            }
        log_file = candidate_file

    try:
        log_data = json.loads(log_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return {
            "ok": False,
            "errorCode": "CORRUPT_LOG",
            "error": f"Could not read move log: {exc}",
        }

    if log_data.get("undone"):
        return {
            "ok": False,
            "errorCode": "ALREADY_UNDONE",
            "logId": cleaned_id,
            "error": f'Move log "{cleaned_id}" has already been undone.',
        }

    moves = log_data.get("moves")
    if not isinstance(moves, list) or not moves:
        return {
            "ok": False,
            "errorCode": "EMPTY_LOG",
            "logId": cleaned_id,
            "error": f'Move log "{cleaned_id}" contains no recorded moves.',
        }

    restored_moves: list[dict[str, str]] = []
    skipped_items: list[dict[str, str]] = []

    for record in reversed(moves):
        if not isinstance(record, dict):
            continue
        raw_src = str(record.get("source", "")).strip()
        raw_dst = str(record.get("destination", "")).strip()
        if not raw_src or not raw_dst:
            continue

        orig_src = Path(raw_src)
        moved_dst = Path(raw_dst)

        # Safety check: never touch protected/system paths even during undo
        prot_src, reason_src = is_protected_move_path(orig_src, home_dir=base_home)
        prot_dst, reason_dst = is_protected_move_path(moved_dst, home_dir=base_home)
        if prot_src or prot_dst:
            skipped_items.append(
                {
                    "destination": raw_dst,
                    "reason": reason_src or reason_dst or "Protected path blocked",
                }
            )
            continue

        if not moved_dst.exists() or not moved_dst.is_file():
            skipped_items.append(
                {"destination": raw_dst, "reason": "Moved file no longer exists at destination"}
            )
            continue

        orig_src.parent.mkdir(parents=True, exist_ok=True)
        # Never overwrite if a new file was placed at orig_src in the meantime
        restore_target = _next_available_destination(orig_src.parent, orig_src.name)
        shutil.move(str(moved_dst), str(restore_target))
        restored_moves.append(
            {
                "from": str(moved_dst),
                "restoredTo": str(restore_target),
            }
        )

    # Clean up empty target subfolders created by this organize batch (deepest first)
    created_dirs = log_data.get("createdDirs")
    if isinstance(created_dirs, list):
        for dir_str in sorted((str(d) for d in created_dirs), key=len, reverse=True):
            dir_path = Path(dir_str)
            prot, _ = is_protected_move_path(dir_path, home_dir=base_home)
            if prot:
                continue
            try:
                if dir_path.exists() and dir_path.is_dir():
                    # Ignore solitary .DS_Store? Only rmdir if strictly empty so we never delete user files
                    dir_path.rmdir()
            except OSError:
                pass

    log_data["undone"] = True
    log_data["undoneAt"] = dt.datetime.now(tz=dt.timezone.utc).isoformat()
    log_data["restoredMoves"] = restored_moves
    log_file.write_text(json.dumps(log_data, indent=2, ensure_ascii=False), encoding="utf-8")

    return {
        "ok": True,
        "logId": cleaned_id,
        "rootDir": log_data.get("rootDir"),
        "restoredCount": len(restored_moves),
        "skippedCount": len(skipped_items),
        "restoredMoves": restored_moves,
        "skipped": skipped_items,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa macOS filesystem & PDF backend CLI.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    # setup-check
    subparsers.add_parser("setup-check", help="Check macOS Full Disk Access & PDF engines.")

    # search
    search_p = subparsers.add_parser("search", help="List or search files safely with pathlib.")
    search_p.add_argument("--root-dir", default=None)
    search_p.add_argument("--query", default=None)
    search_p.add_argument("--extensions", default=None, help="Comma-separated extensions (e.g. pdf,md)")
    search_p.add_argument("--fda-granted", action="store_true")
    search_p.add_argument("--explicitly-approved", action="store_true")
    search_p.add_argument("--max-results", type=int, default=40)

    # read-pdf
    pdf_p = subparsers.add_parser("read-pdf", help="Extract text from a PDF file.")
    pdf_p.add_argument("--file-path", required=True)
    pdf_p.add_argument("--max-pages", type=int, default=20)
    pdf_p.add_argument("--ocr-fallback", action="store_true")
    pdf_p.add_argument("--explicitly-approved", action="store_true")

    # chunk-text (reads stdin JSON {"text": "..."} or --text)
    chunk_p = subparsers.add_parser("chunk-text", help="Chunk text into ~400-600 char narration segments.")
    chunk_p.add_argument("--text", default=None)
    chunk_p.add_argument("--min-chars", type=int, default=400)
    chunk_p.add_argument("--max-chars", type=int, default=600)

    # organize
    org_p = subparsers.add_parser("organize", help="Plan (dry-run) or execute safe folder organization.")
    org_p.add_argument("--root-dir", required=True)
    org_p.add_argument("--rules", default="by_type", help='"by_type", "by_date", or JSON custom folder map')
    org_p.add_argument("--execute", action="store_true", help="Set to execute moves (default is dry_run=True)")
    org_p.add_argument("--stream", action="store_true", help="Emit NDJSON progress events on stdout")
    org_p.add_argument("--pace-ms", type=int, default=0, help="Delay per moved file for visual overlay pacing")
    org_p.add_argument("--no-skip-open", action="store_true", help="Do not skip files held open by other processes")

    # undo-organize
    undo_p = subparsers.add_parser("undo-organize", help="Revert an organize_folder batch by log_id.")
    undo_p.add_argument("--log-id", default="latest")

    # organize-logs
    subparsers.add_parser("organize-logs", help="List recent ~/.mayra/move_logs entries.")

    args = parser.parse_args()

    if args.command == "setup-check":
        payload = check_macos_setup()
        print(json.dumps(payload, ensure_ascii=False))
        return 0

    if args.command == "search":
        payload = list_or_search_files(
            root_dir=args.root_dir,
            query=args.query,
            extensions=args.extensions,
            full_disk_access_granted=args.fda_granted,
            explicitly_approved=args.explicitly_approved,
            max_results=args.max_results,
        )
        print(json.dumps(payload, ensure_ascii=False))
        return 0 if payload.get("ok") else 1

    if args.command == "read-pdf":
        payload = read_pdf_text(
            file_path=args.file_path,
            max_pages=args.max_pages,
            explicitly_approved=args.explicitly_approved,
            trigger_ocr_fallback=args.ocr_fallback,
        )
        print(json.dumps(payload, ensure_ascii=False))
        return 0 if payload.get("ok") else 1

    if args.command == "chunk-text":
        raw_text = args.text
        if raw_text is None:
            stdin_data = sys.stdin.read()
            try:
                parsed_in = json.loads(stdin_data)
                raw_text = str(parsed_in.get("text", ""))
            except json.JSONDecodeError:
                raw_text = stdin_data
        chunks = chunk_text_for_narration(
            raw_text or "",
            min_chars=args.min_chars,
            max_chars=args.max_chars,
        )
        print(json.dumps({"ok": True, "chunks": chunks, "count": len(chunks)}, ensure_ascii=False))
        return 0

    if args.command == "organize":
        if args.stream:
            cancel_flag = {"value": False}

            def _handle_cancel(_signum: int, _frame: Any) -> None:
                # Finish the in-flight move, then stop and still write the undo log
                cancel_flag["value"] = True

            signal.signal(signal.SIGTERM, _handle_cancel)
            signal.signal(signal.SIGINT, _handle_cancel)

            def _sink(event: dict[str, Any]) -> None:
                sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
                sys.stdout.flush()

            payload = organize_folder(
                root_dir=args.root_dir,
                rules=args.rules,
                dry_run=not args.execute,
                event_sink=_sink,
                cancel_check=lambda: cancel_flag["value"],
                pace_ms=max(0, min(2000, args.pace_ms)),
                skip_open_files=not args.no_skip_open,
            )
            _sink({"event": "result", **payload})
            return 0 if payload.get("ok") else 1

        payload = organize_folder(
            root_dir=args.root_dir,
            rules=args.rules,
            dry_run=not args.execute,
            skip_open_files=not args.no_skip_open,
        )
        print(json.dumps(payload, ensure_ascii=False))
        return 0 if payload.get("ok") else 1

    if args.command == "undo-organize":
        payload = undo_organize(log_id=args.log_id)
        print(json.dumps(payload, ensure_ascii=False))
        return 0 if payload.get("ok") else 1

    if args.command == "organize-logs":
        payload = list_organize_logs()
        print(json.dumps(payload, ensure_ascii=False))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
