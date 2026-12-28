#!/usr/bin/env python3
"""
Myraa Study Focus Guard (Zero System Events Keystrokes).

Enforces distraction blocking during configured study windows stored in
`~/.mayra/focus_config.json`, using:
  - `lsappinfo visibleProcessList` to inspect visible apps (no Accessibility / 1002 errors)
  - Direct browser scripting dictionaries (Brave/Chrome/Safari) or Playwright URL checks
    to redirect/close non-study tabs while whitelisting IIT Madras, DSA, and docs domains
  - A 10-second countdown + TTS/HUD warning + ProcessTracer alert BEFORE graceful quit
  - Break Slot & logged Emergency Unlock (with cooldown)
  - JSONL audit log at ~/.mayra/focus_events.jsonl
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any, Callable

DEFAULT_CONFIG_PATH = Path.home() / ".mayra" / "focus_config.json"
DEFAULT_LOG_PATH = Path.home() / ".mayra" / "focus_events.jsonl"

# Optional YouTube Study Observer & Gate
try:
    from scripts import yt_guard as _yt_guard
except Exception:
    _REPO_ROOT = str(Path(__file__).resolve().parent.parent)
    if _REPO_ROOT not in sys.path:
        sys.path.insert(0, _REPO_ROOT)
    try:
        from scripts import yt_guard as _yt_guard  # type: ignore
    except Exception:
        _yt_guard = None  # type: ignore

# Apps that must NEVER be terminated by Focus Guard
NEVER_QUIT_APPS = frozenset(
    {
        "finder",
        "terminal",
        "iterm2",
        "windowserver",
        "loginwindow",
        "dock",
        "systemuiserver",
        "controlcenter",
        "notificationcenter",
        "activity monitor",
        "system settings",
        "visual studio code",
        "code",
        "antigravity",
        "antigravity ide",
        "myraa",
        "mayra",
    }
)

DEFAULT_FOCUS_CONFIG: dict[str, Any] = {
    "enabled": False,
    "auto_schedule": False,
    "study_windows": [
        {"label": "Morning Study", "days": [0, 1, 2, 3, 4, 5, 6], "start": "09:00", "end": "12:00"},
        {"label": "Evening DSA", "days": [0, 1, 2, 3, 4, 5, 6], "start": "19:00", "end": "22:00"},
    ],
    "allowed_apps": [
        "Visual Studio Code",
        "Code",
        "Antigravity IDE",
        "Antigravity",
        "Terminal",
        "iTerm2",
        "Finder",
        "Notes",
        "Preview",
        "Brave Browser",
        "Google Chrome",
        "Safari",
    ],
    "blocked_apps": [
        "Discord",
        "WhatsApp",
        "Telegram",
        "Spotify",
        "Steam",
        "Netflix",
        "Instagram",
        "Messages",
        "Music",
    ],
    "allowed_domains": [
        # IIT Madras BS / Degree / Discourse
        "iitm.ac.in",
        "study.iitm.ac.in",
        "onlinedegree.iitm.ac.in",
        "discourse.onlinedegree.iitm.ac.in",
        # DSA / Competitive Programming
        "leetcode.com",
        "neetcode.io",
        "geeksforgeeks.org",
        "codeforces.com",
        "hackerrank.com",
        "cp-algorithms.com",
        "cses.fi",
        # Documentation & Engineering
        "developer.mozilla.org",
        "docs.python.org",
        "nodejs.org",
        "react.dev",
        "typescriptlang.org",
        "github.com",
        "stackoverflow.com",
        "localhost",
        "127.0.0.1",
    ],
    "blocked_domains": [
        "youtube.com",
        "instagram.com",
        "reddit.com",
        "x.com",
        "twitter.com",
        "facebook.com",
        "netflix.com",
        "twitch.tv",
        "tiktok.com",
        "hotstar.com",
        "primevideo.com",
    ],
    "warning_seconds": 10,
    "break_minutes": 10,
    "emergency_unlock_minutes": 15,
    "emergency_unlock_cooldown_minutes": 30,
    "redirect_url": "http://localhost:3001/focus/blocked",
    "browser_mode": "redirect",  # "redirect" or "close"
    "yt_guard_enabled": True,
    "study_playlist_url": "https://study.iitm.ac.in/",
    "allowed_yt_channels": [
        "IIT Madras",
        "IIT Madras BS",
        "NPTEL",
        "MIT OpenCourseWare",
        "take U forward",
        "Striver",
        "NeetCode",
        "Abdul Bari",
        "Kunal Kushwaha",
        "3Blue1Brown",
        "freeCodeCamp",
        "CS50",
        "Love Babbar",
        "Apna College",
        "StatQuest",
    ],
    "allowed_yt_playlists": [],
}


def load_focus_config(config_path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    if not config_path.exists():
        cfg = json.loads(json.dumps(DEFAULT_FOCUS_CONFIG))
        save_focus_config(cfg, config_path=config_path)
        return cfg
    try:
        loaded = json.loads(config_path.read_text(encoding="utf-8"))
        if not isinstance(loaded, dict):
            return json.loads(json.dumps(DEFAULT_FOCUS_CONFIG))
        merged = {**DEFAULT_FOCUS_CONFIG, **loaded}
        return merged
    except (OSError, json.JSONDecodeError):
        return json.loads(json.dumps(DEFAULT_FOCUS_CONFIG))


def save_focus_config(patch: dict[str, Any], config_path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    base = json.loads(json.dumps(DEFAULT_FOCUS_CONFIG))
    if config_path.exists():
        try:
            existing = json.loads(config_path.read_text(encoding="utf-8"))
            if isinstance(existing, dict):
                base = {**base, **existing}
        except (OSError, json.JSONDecodeError):
            pass
    merged = {**base, **patch}
    config_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = config_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(merged, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(config_path)
    return merged


def append_focus_log(event_type: str, detail: dict[str, Any], log_path: Path = DEFAULT_LOG_PATH) -> None:
    record = {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "event": event_type,
        **detail,
    }
    try:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    except OSError:
        pass


def _parse_hhmm(raw: str) -> int | None:
    m = re.match(r"^(\d{1,2}):(\d{2})$", (raw or "").strip())
    if not m:
        return None
    h, mins = int(m.group(1)), int(m.group(2))
    if not (0 <= h <= 23 and 0 <= mins <= 59):
        return None
    return h * 60 + mins


def active_study_window(config: dict[str, Any], now: dt.datetime | None = None) -> dict[str, Any] | None:
    """Returns the matching study window dict if `now` falls inside a scheduled study block."""
    cur = now or dt.datetime.now()
    weekday = cur.weekday()  # Monday=0 .. Sunday=6
    minutes = cur.hour * 60 + cur.minute
    for win in config.get("study_windows") or []:
        if not isinstance(win, dict):
            continue
        days = win.get("days", [0, 1, 2, 3, 4, 5, 6])
        if weekday not in days:
            continue
        start_m = _parse_hhmm(str(win.get("start", "")))
        end_m = _parse_hhmm(str(win.get("end", "")))
        if start_m is None or end_m is None:
            continue
        if start_m <= end_m:
            if start_m <= minutes < end_m:
                return win
        else:
            # Overnight window (e.g. 22:00 - 02:00)
            if minutes >= start_m or minutes < end_m:
                return win
    return None


def _host_matches(host: str, rule: str) -> bool:
    h = host.strip().lower().lstrip(".")
    r = rule.strip().lower().lstrip(".")
    if not h or not r:
        return False
    return h == r or h.endswith("." + r)


def evaluate_url_access(url: str, config: dict[str, Any]) -> dict[str, Any]:
    """
    Checks a browser URL against the allowlist (IIT Madras, DSA, docs) FIRST,
    then the blocked distraction domain list.
    """
    raw = (url or "").strip()
    if not raw or raw.startswith(("about:", "chrome://", "brave://", "edge://", "file://")):
        return {"status": "allowed", "host": "", "matchedRule": None}
    try:
        parsed = urllib.parse.urlparse(raw)
        host = (parsed.hostname or "").lower()
    except Exception:
        return {"status": "neutral", "host": "", "matchedRule": None}

    if not host:
        return {"status": "neutral", "host": "", "matchedRule": None}

    # Always keep IIT Madras, DSA, and documentation domains whitelisted
    for rule in config.get("allowed_domains") or []:
        if _host_matches(host, str(rule)):
            return {"status": "allowed", "host": host, "matchedRule": str(rule)}

    for rule in config.get("blocked_domains") or []:
        if _host_matches(host, str(rule)):
            return {"status": "blocked", "host": host, "matchedRule": str(rule)}

    return {"status": "neutral", "host": host, "matchedRule": None}


def evaluate_app_access(app_name: str, config: dict[str, Any]) -> str:
    """Returns 'allowed', 'blocked', or 'neutral' for a macOS app name."""
    name = (app_name or "").strip()
    low = name.lower()
    if not low:
        return "neutral"
    if low in NEVER_QUIT_APPS:
        return "allowed"
    for allowed in config.get("allowed_apps") or []:
        a = str(allowed).strip().lower()
        if a and (low == a or a in low):
            return "allowed"
    for blocked in config.get("blocked_apps") or []:
        b = str(blocked).strip().lower()
        if b and (low == b or b in low):
            return "blocked"
    return "neutral"


def parse_lsappinfo_front(raw_output: str) -> str:
    """Extracts the frontmost visible app name from `lsappinfo visibleProcessList`."""
    m = re.search(r'ASN:[^:\s"]*-"([^"]+)"', raw_output or "")
    if not m:
        return ""
    return m.group(1).replace("_", " ").strip()


def get_frontmost_app_no_ax() -> str:
    """Gets frontmost app name using lsappinfo (zero Accessibility / System Events)."""
    if sys.platform != "darwin":
        return ""
    try:
        proc = subprocess.run(
            ["/usr/bin/lsappinfo", "visibleProcessList"],
            check=False,
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        if proc.returncode == 0:
            return parse_lsappinfo_front(proc.stdout)
    except (subprocess.SubprocessError, OSError):
        pass
    return ""


def _applescript_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"', '\\"')


def get_active_browser_tab_url(app_name: str) -> str | None:
    """
    Reads the active tab URL directly via the browser's AppleScript dictionary
    (NOT System Events keystrokes — never triggers error 1002).
    """
    if sys.platform != "darwin":
        return None
    low = (app_name or "").lower()
    if "brave" in low:
        script = (
            'if application "Brave Browser" is running then\n'
            '  tell application "Brave Browser" to if (count of windows) > 0 then return URL of active tab of front window\n'
            'end if'
        )
    elif "chrome" in low:
        script = (
            'if application "Google Chrome" is running then\n'
            '  tell application "Google Chrome" to if (count of windows) > 0 then return URL of active tab of front window\n'
            'end if'
        )
    elif "safari" in low:
        script = (
            'if application "Safari" is running then\n'
            '  tell application "Safari" to if (count of documents) > 0 then return URL of front document\n'
            'end if'
        )
    else:
        return None
    try:
        proc = subprocess.run(
            ["/usr/bin/osascript", "-e", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()
    except (subprocess.SubprocessError, OSError):
        pass
    return None


def enforce_browser_tab(
    app_name: str,
    redirect_url: str,
    mode: str = "redirect",
) -> dict[str, Any]:
    """
    Redirects or closes a blocked distraction tab via browser scripting dictionary
    (zero System Events keystrokes).
    """
    if sys.platform != "darwin":
        return {"ok": False, "error": "macOS only"}
    low = (app_name or "").lower()
    esc_url = _applescript_escape(redirect_url)
    if "brave" in low:
        target = "Brave Browser"
        action = (
            "close active tab of front window"
            if mode == "close"
            else f'set URL of active tab of front window to "{esc_url}"'
        )
        script = f'tell application "{target}" to if (count of windows) > 0 then {action}'
    elif "chrome" in low:
        target = "Google Chrome"
        action = (
            "close active tab of front window"
            if mode == "close"
            else f'set URL of active tab of front window to "{esc_url}"'
        )
        script = f'tell application "{target}" to if (count of windows) > 0 then {action}'
    elif "safari" in low:
        target = "Safari"
        action = (
            "close current tab of front window"
            if mode == "close"
            else f'set URL of current tab of front window to "{esc_url}"'
        )
        script = f'tell application "{target}" to if (count of windows) > 0 then {action}'
    else:
        return {"ok": False, "error": f'Unsupported browser "{app_name}"'}

    try:
        proc = subprocess.run(
            ["/usr/bin/osascript", "-e", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=3.0,
        )
        return {"ok": proc.returncode == 0, "browser": target, "mode": mode, "error": proc.stderr.strip() or None}
    except (subprocess.SubprocessError, OSError) as exc:
        return {"ok": False, "error": str(exc)}


def quit_app_gracefully(
    app_name: str,
    *,
    runner: Callable[[list[str]], tuple[int, str]] | None = None,
) -> dict[str, Any]:
    """
    Gracefully quits a blocked app via Apple Event `tell application "<App>" to quit`
    (NO System Events keystrokes!) with controlled SIGTERM fallback if needed.
    """
    cleaned = (app_name or "").strip()
    if not cleaned or cleaned.lower() in NEVER_QUIT_APPS:
        return {"ok": False, "skipped": True, "reason": f'Refused to quit protected app "{cleaned}".'}

    def _default_run(cmd: list[str]) -> tuple[int, str]:
        try:
            proc = subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=4.0)
            return proc.returncode, (proc.stderr or proc.stdout or "").strip()
        except (subprocess.SubprocessError, OSError) as exc:
            return 1, str(exc)

    exec_fn = runner or _default_run
    esc = _applescript_escape(cleaned)
    rc, err = exec_fn(["/usr/bin/osascript", "-e", f'tell application "{esc}" to quit'])
    if rc == 0:
        return {"ok": True, "app": cleaned, "method": "apple_event_quit"}

    # Controlled SIGTERM fallback (never SIGKILL)
    rc2, err2 = exec_fn(["/usr/bin/pkill", "-TERM", "-x", cleaned])
    if rc2 == 0:
        return {"ok": True, "app": cleaned, "method": "sigterm_controlled"}

    return {"ok": False, "app": cleaned, "error": err or err2 or f'Could not quit "{cleaned}".'}


class FocusGuardEngine:
    """
    Stateful countdown & bypass controller for Study Focus Guard.
    Fully unit-testable with injected clock, app detector, URL detector, and quit runner.
    """

    def __init__(
        self,
        *,
        config_path: Path = DEFAULT_CONFIG_PATH,
        log_path: Path = DEFAULT_LOG_PATH,
        emit_fn: Callable[[dict[str, Any]], None] | None = None,
        quit_fn: Callable[[str], dict[str, Any]] | None = None,
        tab_enforce_fn: Callable[[str, str, str], dict[str, Any]] | None = None,
    ) -> None:
        self.config_path = config_path
        self.log_path = log_path
        self.emit_fn = emit_fn or (lambda evt: print(json.dumps(evt, ensure_ascii=False), flush=True))
        self.quit_fn = quit_fn or quit_app_gracefully
        self.tab_enforce_fn = tab_enforce_fn or enforce_browser_tab

        self.config = load_focus_config(config_path)
        self.break_until: float = 0.0
        self.unlock_until: float = 0.0
        self.unlock_cooldown_until: float = 0.0
        self.pending: dict[str, Any] | None = None  # {"kind": "app"|"tab", "target", "app", "deadline", "seconds_left"}
        self._yt_cache: dict[str, dict[str, Any]] = {}
        self._yt_decisions: dict[str, str] = {}
        self._last_yt_key: str | None = None

    def reload_config(self) -> dict[str, Any]:
        self.config = load_focus_config(self.config_path)
        return self.config

    def is_enforcing(self, now_s: float, wall_now: dt.datetime | None = None) -> tuple[bool, str]:
        # Hard time-based Focus Lock overrides breaks and early disables
        raw_until = self.config.get("locked_until")
        if isinstance(raw_until, str) and raw_until.strip():
            try:
                cur_wall = wall_now or dt.datetime.now().astimezone()
                if cur_wall.tzinfo is None:
                    cur_wall = cur_wall.astimezone()
                until_dt = dt.datetime.fromisoformat(raw_until.replace("Z", "+00:00"))
                if until_dt.tzinfo is None:
                    until_dt = until_dt.replace(tzinfo=cur_wall.tzinfo)
                if cur_wall < until_dt:
                    return True, "hard_lock"
            except ValueError:
                pass
        if now_s < self.break_until:
            return False, "break"
        if now_s < self.unlock_until:
            return False, "emergency_unlock"
        if self.config.get("enabled") or self.config.get("focus_enabled"):
            return True, "manual_focus"
        if self.config.get("auto_schedule") and active_study_window(self.config, wall_now):
            return True, "scheduled_window"
        return False, "off"

    def set_enabled(self, enabled: bool) -> dict[str, Any]:
        if not enabled:
            enforcing, mode = self.is_enforcing(time.monotonic())
            if enforcing and mode == "hard_lock":
                return {
                    **self.get_status(time.monotonic()),
                    "ok": False,
                    "errorCode": "FOCUS_LOCKED",
                    "error": f"Focus Mode is hard-locked until {self.config.get('locked_until')}.",
                }
        self.config = save_focus_config({"enabled": bool(enabled), "focus_enabled": bool(enabled)}, config_path=self.config_path)
        if not enabled:
            self.pending = None
        append_focus_log("focus_mode_changed", {"enabled": bool(enabled)}, log_path=self.log_path)
        return self.get_status(time.monotonic())

    def start_break(self, now_s: float, minutes: int | None = None) -> dict[str, Any]:
        mins = max(1, min(60, int(minutes or self.config.get("break_minutes") or 10)))
        self.break_until = now_s + mins * 60
        self.pending = None
        append_focus_log("break_started", {"minutes": mins}, log_path=self.log_path)
        return {"ok": True, "breakMinutes": mins, "status": self.get_status(now_s)}

    def request_emergency_unlock(self, now_s: float, reason: str = "urgent work") -> dict[str, Any]:
        if now_s < self.unlock_cooldown_until:
            remaining = int(round(self.unlock_cooldown_until - now_s))
            return {
                "ok": False,
                "errorCode": "COOLDOWN_ACTIVE",
                "cooldownRemainingSeconds": remaining,
                "error": f"Emergency Unlock is on cooldown ({remaining}s remaining).",
            }
        unlock_mins = max(1, min(45, int(self.config.get("emergency_unlock_minutes") or 15)))
        cooldown_mins = max(unlock_mins, int(self.config.get("emergency_unlock_cooldown_minutes") or 30))
        self.unlock_until = now_s + unlock_mins * 60
        self.unlock_cooldown_until = now_s + cooldown_mins * 60
        self.pending = None
        append_focus_log(
            "emergency_unlock",
            {"reason": reason.strip()[:160], "unlockMinutes": unlock_mins, "cooldownMinutes": cooldown_mins},
            log_path=self.log_path,
        )
        return {
            "ok": True,
            "unlockMinutes": unlock_mins,
            "cooldownMinutes": cooldown_mins,
            "reason": reason.strip()[:160],
            "status": self.get_status(now_s),
        }

    def get_status(self, now_s: float, wall_now: dt.datetime | None = None) -> dict[str, Any]:
        enforcing, mode = self.is_enforcing(now_s, wall_now)
        win = active_study_window(self.config, wall_now)
        return {
            "enabled": bool(self.config.get("enabled")),
            "autoSchedule": bool(self.config.get("auto_schedule")),
            "enforcing": enforcing,
            "mode": mode,
            "activeWindow": win.get("label") if win else None,
            "breakRemainingSeconds": max(0, int(round(self.break_until - now_s))),
            "unlockRemainingSeconds": max(0, int(round(self.unlock_until - now_s))),
            "unlockCooldownRemainingSeconds": max(0, int(round(self.unlock_cooldown_until - now_s))),
            "pendingWarning": (
                {
                    "kind": self.pending["kind"],
                    "target": self.pending["target"],
                    "app": self.pending["app"],
                    "secondsLeft": max(0, int(round(self.pending["deadline"] - now_s))),
                }
                if self.pending
                else None
            ),
            "configPath": str(self.config_path),
            "logPath": str(self.log_path),
            "config": self.config,
        }

    def record_yt_decision(self, key: str, decision: str, browser_app: str = "") -> dict[str, Any]:
        dec = (decision or "").strip().lower()
        if dec not in ("allow", "block"):
            return {"ok": False, "error": 'Decision must be "allow" or "block".'}
        self._yt_decisions[key] = dec
        append_focus_log("yt_gate_decision", {"key": key, "decision": dec}, log_path=self.log_path)
        if dec == "allow":
            self.emit_fn(
                {
                    "event": "yt_gate",
                    "status": "ALLOWED",
                    "key": key,
                    "reason": "Manually approved (one-word review).",
                }
            )
            return {"ok": True, "status": "ALLOWED", "key": key}

        redirect_url = str(self.config.get("study_playlist_url") or self.config.get("redirect_url") or "https://study.iitm.ac.in/")
        bmode = str(self.config.get("browser_mode") or "redirect")
        if browser_app:
            self.tab_enforce_fn(browser_app, redirect_url, bmode)
        self.emit_fn(
            {
                "event": "yt_gate",
                "status": "BLOCKED",
                "key": key,
                "reason": "Manually blocked (one-word review).",
                "redirectUrl": redirect_url,
            }
        )
        return {"ok": True, "status": "BLOCKED", "key": key, "redirectUrl": redirect_url}

    def tick(
        self,
        now_s: float,
        front_app: str,
        active_url: str | None = None,
        wall_now: dt.datetime | None = None,
        yt_checker: Callable[[str, dict[str, Any]], dict[str, Any]] | None = None,
    ) -> dict[str, Any] | None:
        enforcing, mode = self.is_enforcing(now_s, wall_now)
        if not enforcing:
            if self.pending:
                self.pending = None
                self.emit_fn({"event": "focus_warning_cleared", "reason": mode})
            return None

        # Pre-open / active YouTube Study Observer & Gate (checked BEFORE generic domain block)
        if (
            active_url
            and self.config.get("yt_guard_enabled", True)
            and _yt_guard is not None
            and _yt_guard.is_youtube_url(active_url)
        ):
            parsed = _yt_guard.parse_youtube_url(active_url)
            yt_key = parsed.get("video_id") or active_url
            manual = self._yt_decisions.get(yt_key)
            if manual == "allow":
                if self.pending:
                    self.pending = None
                    self.emit_fn({"event": "focus_warning_cleared", "reason": "yt_allowed"})
                return None

            if yt_key not in self._yt_cache:
                self.emit_fn(
                    {
                        "event": "yt_gate",
                        "status": "REVIEWING",
                        "key": yt_key,
                        "url": active_url,
                        "title": "Inspecting YouTube video…",
                    }
                )
                checker = yt_checker or _yt_guard.check_youtube_video
                verdict = checker(active_url, self.config)
                self._yt_cache[yt_key] = verdict
                if len(self._yt_cache) > 100:
                    self._yt_cache.pop(next(iter(self._yt_cache)))
            else:
                verdict = self._yt_cache[yt_key]

            v_status = verdict.get("status", "HOLD_FOR_REVIEW")
            if self._last_yt_key != yt_key or manual == "block":
                self._last_yt_key = yt_key
                self.emit_fn({"event": "yt_gate", "key": yt_key, **verdict})
                append_focus_log(
                    "yt_gate_verdict",
                    {"key": yt_key, "status": v_status, "title": verdict.get("title"), "reason": verdict.get("reason")},
                    log_path=self.log_path,
                )

            if v_status == "ALLOWED":
                if self.pending:
                    self.pending = None
                    self.emit_fn({"event": "focus_warning_cleared", "reason": "yt_allowed"})
                return None

            if v_status == "BLOCKED" or manual == "block":
                redirect_url = str(
                    verdict.get("redirectUrl")
                    or self.config.get("study_playlist_url")
                    or self.config.get("redirect_url")
                    or "https://study.iitm.ac.in/"
                )
                bmode = str(self.config.get("browser_mode") or "redirect")
                res = self.tab_enforce_fn(front_app, redirect_url, bmode)
                self._last_yt_key = None
                evt = {
                    "event": "focus_enforced",
                    "kind": "yt_tab",
                    "target": verdict.get("title") or "YouTube",
                    "status": "BLOCKED",
                    "redirectUrl": redirect_url,
                    "warningText": verdict.get("warningText")
                    or "Non-study YouTube video blocked. Redirecting to your study playlist.",
                    "result": res,
                }
                append_focus_log("yt_tab_blocked", {"key": yt_key, "url": active_url, "result": res}, log_path=self.log_path)
                self.emit_fn(evt)
                return evt

            # HOLD_FOR_REVIEW: keep surfaced in HUD until one-word approval or Emergency Unlock
            return {"event": "yt_gate", "key": yt_key, **verdict}

        self._last_yt_key = None
        violation: tuple[str, str, str] | None = None  # (kind, target, app)
        if front_app and evaluate_app_access(front_app, self.config) == "blocked":
            violation = ("app", front_app, front_app)
        elif active_url:
            verdict = evaluate_url_access(active_url, self.config)
            if verdict["status"] == "blocked":
                violation = ("tab", verdict["host"], front_app)

        if violation is None:
            if self.pending:
                cleared = self.pending
                self.pending = None
                append_focus_log("warning_cancelled_user_switched", {"target": cleared["target"]}, log_path=self.log_path)
                self.emit_fn({"event": "focus_warning_cleared", "reason": "switched_away", "target": cleared["target"]})
            return None

        kind, target, app = violation
        warn_s = max(3, int(self.config.get("warning_seconds") or 10))

        if not self.pending or self.pending["kind"] != kind or self.pending["target"] != target:
            self.pending = {
                "kind": kind,
                "target": target,
                "app": app,
                "deadline": now_s + warn_s,
            }
            warning_msg = (
                f"Focus Guard: {target} is blocked during study mode. Closing in {warn_s} seconds."
                if kind == "app"
                else f"Focus Guard: {target} is blocked during study mode. Redirecting in {warn_s} seconds."
            )
            append_focus_log("warning_started", {"kind": kind, "target": target, "seconds": warn_s}, log_path=self.log_path)
            evt = {
                "event": "focus_warning",
                "kind": kind,
                "target": target,
                "app": app,
                "secondsLeft": warn_s,
                "warningText": warning_msg,
                "mode": mode,
            }
            self.emit_fn(evt)
            return evt

        seconds_left = max(0, int(round(self.pending["deadline"] - now_s)))
        if seconds_left > 0:
            evt = {
                "event": "focus_countdown",
                "kind": kind,
                "target": target,
                "app": app,
                "secondsLeft": seconds_left,
            }
            self.emit_fn(evt)
            return evt

        # Countdown expired -> gracefully quit app OR redirect/close browser tab
        self.pending = None
        if kind == "app":
            res = self.quit_fn(app)
            append_focus_log("app_quit_enforced", {"target": target, "result": res}, log_path=self.log_path)
            evt = {"event": "focus_enforced", "kind": "app", "target": target, "result": res}
        else:
            redirect_url = str(self.config.get("redirect_url") or "http://localhost:3001/focus/blocked")
            bmode = str(self.config.get("browser_mode") or "redirect")
            res = self.tab_enforce_fn(app, redirect_url, bmode)
            append_focus_log("tab_enforced", {"target": target, "browser": app, "mode": bmode, "result": res}, log_path=self.log_path)
            evt = {"event": "focus_enforced", "kind": "tab", "target": target, "result": res}
        self.emit_fn(evt)
        return evt


def run_serve_loop() -> int:
    engine = FocusGuardEngine()
    stop_flag = {"stop": False}

    def _handle_stop(_sig: int, _frame: Any) -> None:
        stop_flag["stop"] = True

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    import threading

    lock = threading.Lock()

    def _stdin_reader() -> None:
        for line in sys.stdin:
            trimmed = line.strip()
            if not trimmed:
                continue
            try:
                cmd = json.loads(trimmed)
                action = str(cmd.get("cmd") or "").lower()
                now_s = time.monotonic()
                with lock:
                    if action == "status":
                        out = {"event": "focus_status", **engine.get_status(now_s)}
                    elif action == "toggle":
                        out = {"event": "focus_status", **engine.set_enabled(bool(cmd.get("enabled")))}
                    elif action == "break":
                        out = {"event": "focus_break", **engine.start_break(now_s, cmd.get("minutes"))}
                    elif action == "unlock":
                        out = {"event": "focus_unlock", **engine.request_emergency_unlock(now_s, str(cmd.get("reason") or "urgent work"))}
                    elif action == "reload":
                        engine.reload_config()
                        out = {"event": "focus_status", **engine.get_status(now_s)}
                    elif action == "yt_decision":
                        out = {
                            "event": "yt_decision_result",
                            **engine.record_yt_decision(
                                str(cmd.get("key") or ""),
                                str(cmd.get("decision") or ""),
                                browser_app=str(cmd.get("browserApp") or get_frontmost_app_no_ax()),
                            ),
                        }
                    elif action == "stop":
                        stop_flag["stop"] = True
                        out = {"event": "focus_status", "stopped": True}
                    else:
                        continue
                print(json.dumps(out, ensure_ascii=False), flush=True)
            except Exception as exc:
                print(json.dumps({"event": "focus_error", "error": str(exc)}), flush=True)

    threading.Thread(target=_stdin_reader, daemon=True).start()
    print(json.dumps({"event": "focus_status", **engine.get_status(time.monotonic())}), flush=True)

    while not stop_flag["stop"]:
        now_s = time.monotonic()
        with lock:
            enforcing, _ = engine.is_enforcing(now_s)
            if enforcing:
                front_app = get_frontmost_app_no_ax()
                active_url = get_active_browser_tab_url(front_app) if front_app else None
                engine.tick(now_s, front_app, active_url)
        time.sleep(1.0)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa Study Focus Guard.")
    parser.add_argument("--serve", action="store_true", help="Run JSON-lines focus monitor loop.")
    parser.add_argument("--status", action="store_true", help="Print current config & status JSON.")
    args = parser.parse_args()
    if args.serve:
        return run_serve_loop()
    engine = FocusGuardEngine()
    print(json.dumps({"ok": True, **engine.get_status(time.monotonic())}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
