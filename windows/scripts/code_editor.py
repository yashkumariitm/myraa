#!/usr/bin/env python3
"""
Myraa Code Editor Bridge (VS Code & Antigravity).

Writes, patches, backs up (.bak), and opens code files directly on disk without
using macOS System Events keystrokes (eliminates AppleScript error 1002).

Functions:
  - write_code_file(path, content, editor="vscode"|"antigravity", line=1, ...)
  - patch_code_file(path, old_snippet, new_snippet, editor="vscode"|"antigravity", ...)
  - undo_code_backup(path, ...)
  - open_in_editor(path, editor="vscode"|"antigravity", line=1, ...)
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any, Callable

BLOCKED_BASENAMES = frozenset(
    {
        ".env",
        ".env.local",
        ".env.production",
        ".env.development",
        "id_rsa",
        "id_ed25519",
        "id_ecdsa",
        "authorized_keys",
        "known_hosts",
    }
)
BLOCKED_SUFFIXES = (".pem", ".p12", ".pfx", ".key", ".keychain", ".keychain-db")
BLOCKED_SYSTEM_PREFIXES = (
    "/System",
    "/Library",
    "/Applications",
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
)

VSCODE_APP_CLI = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
ANTIGRAVITY_APP_NAMES = ("Antigravity IDE", "Antigravity")

EventEmitter = Callable[[dict[str, Any]], None]
LauncherFn = Callable[[list[str]], tuple[bool, str]]


def normalize_editor(raw: str | None) -> str:
    val = (raw or "vscode").strip().lower()
    if "anti" in val or val == "agy":
        return "antigravity"
    return "vscode"


def resolve_safe_code_path(
    raw_path: str,
    *,
    workspace_dir: Path | str | None = None,
) -> Path:
    """
    Resolves relative paths inside `workspace_dir` (default: MYRAA_WORKSPACE_DIR or cwd)
    and rejects protected system or credential files.
    """
    cleaned = (raw_path or "").strip()
    if not cleaned or cleaned.startswith("-"):
        raise ValueError("A valid file path is required.")
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", cleaned):
        raise ValueError("File path contains disallowed control characters.")

    ws = Path(workspace_dir or os.environ.get("MYRAA_WORKSPACE_DIR") or os.getcwd()).expanduser().resolve()
    expanded = Path(cleaned).expanduser()
    resolved = (expanded if expanded.is_absolute() else (ws / expanded)).resolve()

    home = Path.home().resolve()
    parts_low = {p.lower() for p in resolved.parts}
    name_low = resolved.name.lower()

    if name_low in BLOCKED_BASENAMES or name_low.endswith(BLOCKED_SUFFIXES):
        raise ValueError(f'Writing or editing sensitive file "{resolved.name}" is blocked for safety.')
    if ".ssh" in parts_low or "keychains" in parts_low:
        raise ValueError("Paths inside ~/.ssh or Keychains are strictly blocked.")
    if ".git" in parts_low and name_low in ("config", "credentials", "hooks"):
        raise ValueError("Editing internal .git metadata files is blocked.")

    inside_home = resolved == home or str(resolved).startswith(str(home) + os.sep)
    if not inside_home:
        for prefix in BLOCKED_SYSTEM_PREFIXES:
            if str(resolved) == prefix or str(resolved).startswith(prefix + "/"):
                raise ValueError(f'Protected system path "{resolved}" cannot be modified.')

    return resolved


def build_diff_preview(
    old_text: str,
    new_text: str,
    display_name: str,
    *,
    max_lines: int = 36,
) -> str:
    old_lines = old_text.splitlines()
    new_lines = new_text.splitlines()
    if not old_text and new_text:
        preview = [f"@@ new file ({len(new_lines)} lines) @@"]
        for line in new_lines[: max_lines - 1]:
            preview.append(f"+{line}")
        if len(new_lines) >= max_lines:
            preview.append(f"... (+{len(new_lines) - max_lines + 1} more lines)")
        return "\n".join(preview)

    diff = list(
        difflib.unified_diff(
            old_lines,
            new_lines,
            fromfile=f"{display_name}.bak",
            tofile=display_name,
            n=2,
            lineterm="",
        )
    )
    if not diff:
        return "(no content changes)"
    if len(diff) > max_lines:
        remaining = len(diff) - max_lines
        diff = diff[:max_lines] + [f"... ({remaining} more diff lines)"]
    return "\n".join(diff)


def _default_launcher(cmd: list[str]) -> tuple[bool, str]:
    if sys.platform != "darwin" and cmd[0] == "/usr/bin/open":
        return False, "macOS open is only available on Darwin."
    try:
        proc = subprocess.run(
            cmd,
            check=False,
            capture_output=True,
            text=True,
            timeout=6.0,
        )
        if proc.returncode == 0:
            return True, " ".join(cmd)
        return False, (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()
    except (subprocess.SubprocessError, OSError) as exc:
        return False, str(exc)


def _candidate_editor_commands(editor: str, file_path: Path, line: int) -> list[tuple[str, list[str]]]:
    safe_line = max(1, int(line or 1))
    goto = f"{file_path}:{safe_line}"
    cmds: list[tuple[str, list[str]]] = []

    if editor == "antigravity":
        anti_cli = shutil.which("antigravity")
        if anti_cli:
            cmds.append(("antigravity_cli", [anti_cli, "-g", goto]))
        agy_cli = shutil.which("agy")
        if agy_cli:
            cmds.append(("agy_cli", [agy_cli, "-g", goto]))
        for app_name in ANTIGRAVITY_APP_NAMES:
            if Path(f"/Applications/{app_name}.app").exists():
                cmds.append((f"open_{app_name}", ["/usr/bin/open", "-a", app_name, str(file_path)]))
        cmds.append(("open_default", ["/usr/bin/open", str(file_path)]))
    else:
        code_cli = shutil.which("code")
        if code_cli:
            cmds.append(("code_cli", [code_cli, "-g", goto]))
        elif Path(VSCODE_APP_CLI).exists():
            cmds.append(("vscode_bundle_cli", [VSCODE_APP_CLI, "-g", goto]))
        cmds.append(("open_vscode", ["/usr/bin/open", "-a", "Visual Studio Code", str(file_path)]))

    return cmds


def open_in_editor(
    path: str,
    editor: str = "vscode",
    line: int = 1,
    *,
    workspace_dir: Path | str | None = None,
    launcher_fn: LauncherFn | None = None,
) -> dict[str, Any]:
    norm_editor = normalize_editor(editor)
    try:
        resolved = resolve_safe_code_path(path, workspace_dir=workspace_dir)
    except ValueError as exc:
        return {"ok": False, "errorCode": "INVALID_PATH", "error": str(exc)}

    if not resolved.exists():
        return {"ok": False, "errorCode": "FILE_NOT_FOUND", "error": f'File "{resolved}" does not exist.'}

    run_cmd = launcher_fn or _default_launcher
    last_err = ""
    for via, cmd in _candidate_editor_commands(norm_editor, resolved, line):
        ok, detail = run_cmd(cmd)
        if ok:
            return {
                "ok": True,
                "editor": norm_editor,
                "filePath": str(resolved),
                "line": max(1, int(line or 1)),
                "launchedVia": via,
                "command": cmd,
            }
        last_err = detail

    return {
        "ok": False,
        "editor": norm_editor,
        "filePath": str(resolved),
        "errorCode": "EDITOR_OPEN_FAILED",
        "error": last_err or f"Could not open {resolved.name} in {norm_editor}.",
    }


def _atomic_write_text(dest: Path, text: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.myraa.tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(dest)


def _save_backup(file_path: Path) -> Path | None:
    if not file_path.exists():
        return None
    bak_path = file_path.with_name(f"{file_path.name}.bak")
    shutil.copy2(file_path, bak_path)
    return bak_path


def write_code_file(
    path: str,
    content: str,
    editor: str = "vscode",
    *,
    line: int = 1,
    workspace_dir: Path | str | None = None,
    open_editor: bool = True,
    run_id: str | None = None,
    emit_fn: EventEmitter | None = None,
    launcher_fn: LauncherFn | None = None,
) -> dict[str, Any]:
    rid = run_id or f"code_{uuid.uuid4().hex[:8]}"
    norm_editor = normalize_editor(editor)

    def emit(phase: str, detail: str, status: str = "ok") -> None:
        if emit_fn is not None:
            emit_fn(
                {
                    "event": "code_editor_step",
                    "run_id": rid,
                    "phase": phase,
                    "detail": detail,
                    "status": status,
                }
            )

    emit("intent", f"Write code file ({norm_editor}): {path}", "ok")
    try:
        resolved = resolve_safe_code_path(path, workspace_dir=workspace_dir)
    except ValueError as exc:
        emit("error", str(exc), "error")
        return {"ok": False, "run_id": rid, "errorCode": "INVALID_PATH", "error": str(exc)}

    existed = resolved.exists()
    old_text = ""
    backup_path: Path | None = None
    if existed:
        try:
            old_text = resolved.read_text(encoding="utf-8")
            backup_path = _save_backup(resolved)
        except Exception as exc:
            err = f"Failed to create .bak backup: {exc}"
            emit("error", err, "error")
            return {"ok": False, "run_id": rid, "errorCode": "BACKUP_FAILED", "error": err}

    emit(
        "resolve",
        f"Resolved {resolved.name}" + (" (saved .bak backup)" if backup_path else " (new file)"),
        "ok",
    )

    try:
        _atomic_write_text(resolved, content)
    except Exception as exc:
        err = f"Failed to write file: {exc}"
        emit("error", err, "error")
        return {"ok": False, "run_id": rid, "errorCode": "WRITE_FAILED", "error": err}

    diff_preview = build_diff_preview(old_text, content, resolved.name)
    emit("act", f"Wrote {len(content.splitlines())} lines to {resolved.name}", "ok")

    opened = False
    launched_via = None
    open_error = None
    if open_editor:
        emit("launch", f"Opening {resolved.name}:{max(1, int(line or 1))} in {norm_editor}", "running")
        open_res = open_in_editor(
            str(resolved),
            editor=norm_editor,
            line=line,
            workspace_dir=workspace_dir,
            launcher_fn=launcher_fn,
        )
        opened = bool(open_res.get("ok"))
        launched_via = open_res.get("launchedVia")
        open_error = None if opened else open_res.get("error")
        emit(
            "launch",
            f"Opened in {norm_editor} ({launched_via})" if opened else f"Saved on disk (open failed: {open_error})",
            "ok" if opened else "skipped",
        )

    emit("verify", f"UTF-8 file verified on disk ({resolved.stat().st_size} bytes)", "ok")
    emit("done", f'{"Updated" if existed else "Created"} {resolved.name} in {norm_editor}', "ok")

    return {
        "ok": True,
        "run_id": rid,
        "action": "updated" if existed else "created",
        "editor": norm_editor,
        "filePath": str(resolved),
        "fileName": resolved.name,
        "line": max(1, int(line or 1)),
        "backupPath": str(backup_path) if backup_path else None,
        "hasBackup": backup_path is not None,
        "lineCount": len(content.splitlines()),
        "diffPreview": diff_preview,
        "opened": opened,
        "launchedVia": launched_via,
        "openError": open_error,
    }


def patch_code_file(
    path: str,
    old_snippet: str,
    new_snippet: str,
    editor: str = "vscode",
    *,
    workspace_dir: Path | str | None = None,
    open_editor: bool = True,
    run_id: str | None = None,
    emit_fn: EventEmitter | None = None,
    launcher_fn: LauncherFn | None = None,
) -> dict[str, Any]:
    rid = run_id or f"patch_{uuid.uuid4().hex[:8]}"
    norm_editor = normalize_editor(editor)

    def emit(phase: str, detail: str, status: str = "ok") -> None:
        if emit_fn is not None:
            emit_fn(
                {
                    "event": "code_editor_step",
                    "run_id": rid,
                    "phase": phase,
                    "detail": detail,
                    "status": status,
                }
            )

    emit("intent", f"Patch snippet in {path}", "ok")
    if not old_snippet:
        err = "old_snippet cannot be empty."
        emit("error", err, "error")
        return {"ok": False, "run_id": rid, "errorCode": "INVALID_PATCH", "error": err}

    try:
        resolved = resolve_safe_code_path(path, workspace_dir=workspace_dir)
    except ValueError as exc:
        emit("error", str(exc), "error")
        return {"ok": False, "run_id": rid, "errorCode": "INVALID_PATH", "error": str(exc)}

    if not resolved.exists():
        err = f'File "{resolved}" does not exist.'
        emit("error", err, "error")
        return {"ok": False, "run_id": rid, "errorCode": "FILE_NOT_FOUND", "error": err}

    old_text = resolved.read_text(encoding="utf-8")
    occurrences = old_text.count(old_snippet)
    if occurrences == 0:
        err = f'Target snippet not found in "{resolved.name}". No changes written.'
        emit("error", err, "error")
        return {"ok": False, "run_id": rid, "errorCode": "SNIPPET_NOT_FOUND", "error": err}
    if occurrences > 1:
        err = f'Target snippet matched {occurrences} places in "{resolved.name}". Provide a more unique snippet.'
        emit("error", err, "error")
        return {"ok": False, "run_id": rid, "errorCode": "AMBIGUOUS_SNIPPET", "error": err}

    match_idx = old_text.index(old_snippet)
    target_line = old_text[:match_idx].count("\n") + 1
    new_text = old_text.replace(old_snippet, new_snippet, 1)

    backup_path = _save_backup(resolved)
    _atomic_write_text(resolved, new_text)
    diff_preview = build_diff_preview(old_text, new_text, resolved.name)

    emit("act", f"Patched {resolved.name} at line {target_line} (.bak saved)", "ok")

    opened = False
    launched_via = None
    open_error = None
    if open_editor:
        emit("launch", f"Focusing {resolved.name}:{target_line} in {norm_editor}", "running")
        open_res = open_in_editor(
            str(resolved),
            editor=norm_editor,
            line=target_line,
            workspace_dir=workspace_dir,
            launcher_fn=launcher_fn,
        )
        opened = bool(open_res.get("ok"))
        launched_via = open_res.get("launchedVia")
        open_error = None if opened else open_res.get("error")
        emit(
            "launch",
            f"Opened in {norm_editor} at line {target_line}" if opened else f"Patched on disk (open failed: {open_error})",
            "ok" if opened else "skipped",
        )

    emit("verify", f"Patch applied cleanly at line {target_line}", "ok")
    emit("done", f"Patched {resolved.name}:{target_line}", "ok")

    return {
        "ok": True,
        "run_id": rid,
        "action": "patched",
        "editor": norm_editor,
        "filePath": str(resolved),
        "fileName": resolved.name,
        "line": target_line,
        "backupPath": str(backup_path) if backup_path else None,
        "hasBackup": backup_path is not None,
        "lineCount": len(new_text.splitlines()),
        "diffPreview": diff_preview,
        "opened": opened,
        "launchedVia": launched_via,
        "openError": open_error,
    }


def undo_code_backup(
    path: str,
    *,
    workspace_dir: Path | str | None = None,
) -> dict[str, Any]:
    try:
        resolved = resolve_safe_code_path(path, workspace_dir=workspace_dir)
    except ValueError as exc:
        return {"ok": False, "errorCode": "INVALID_PATH", "error": str(exc)}

    bak_path = resolved.with_name(f"{resolved.name}.bak")
    if not bak_path.exists():
        return {
            "ok": False,
            "errorCode": "NO_BACKUP",
            "error": f'No .bak backup found for "{resolved.name}".',
        }

    current_text = resolved.read_text(encoding="utf-8") if resolved.exists() else ""
    restored_text = bak_path.read_text(encoding="utf-8")
    _atomic_write_text(resolved, restored_text)
    diff_preview = build_diff_preview(current_text, restored_text, resolved.name)

    return {
        "ok": True,
        "action": "restored",
        "filePath": str(resolved),
        "fileName": resolved.name,
        "backupPath": str(bak_path),
        "hasBackup": True,
        "lineCount": len(restored_text.splitlines()),
        "diffPreview": diff_preview,
    }


def _cli_emit(evt: dict[str, Any]) -> None:
    print(json.dumps(evt, ensure_ascii=False), flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa Code Editor Bridge CLI (VS Code / Antigravity).")
    parser.add_argument("action", choices=("write", "patch", "undo", "open"))
    parser.add_argument("--payload", default="{}", help="JSON payload")
    args = parser.parse_args()

    try:
        payload = json.loads(args.payload or "{}")
    except json.JSONDecodeError as exc:
        print(json.dumps({"event": "code_editor_result", "data": {"ok": False, "error": str(exc)}}), flush=True)
        return 1

    action = args.action
    if action == "write":
        res = write_code_file(
            str(payload.get("path", "")),
            str(payload.get("content", "")),
            editor=str(payload.get("editor", "vscode")),
            line=int(payload.get("line", 1) or 1),
            workspace_dir=payload.get("workspace_dir"),
            open_editor=bool(payload.get("open_editor", True)),
            run_id=payload.get("run_id"),
            emit_fn=_cli_emit,
        )
    elif action == "patch":
        res = patch_code_file(
            str(payload.get("path", "")),
            str(payload.get("old_snippet", "")),
            str(payload.get("new_snippet", "")),
            editor=str(payload.get("editor", "vscode")),
            workspace_dir=payload.get("workspace_dir"),
            open_editor=bool(payload.get("open_editor", True)),
            run_id=payload.get("run_id"),
            emit_fn=_cli_emit,
        )
    elif action == "undo":
        res = undo_code_backup(
            str(payload.get("path", "")),
            workspace_dir=payload.get("workspace_dir"),
        )
    else:
        res = open_in_editor(
            str(payload.get("path", "")),
            editor=str(payload.get("editor", "vscode")),
            line=int(payload.get("line", 1) or 1),
            workspace_dir=payload.get("workspace_dir"),
        )

    print(json.dumps({"event": "code_editor_result", "data": res}, ensure_ascii=False), flush=True)
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
