#!/usr/bin/env python3
"""
Myraa macOS Multi-Step UI Automation Primitives & Safety Tiering.

Provides safe, validated, shell=False macOS control primitives:
  - get_active_window_state(): Active app name, bundle ID, window title, and bounds.
  - wait_for_focus(target, timeout_s): Polls until target bundle/window is frontmost.
  - focus_app(target): Launches/activates an app or bundle ID and verifies focus.
  - hotkey(keys, target_app): Wait-for-focus guarded shortcut via System Events.
  - type_text(text, target_app, press_enter): Wait-for-focus guarded text entry (Unicode/Hindi safe).
  - click_element(label, role, target_app): Accessibility click with structured failure + fallback.
  - menu_action(menu_path, target_app): Menu bar invocation with structured failure + fallback.
  - inspect_ui(target_app, include_screenshot): Active window metadata, UI elements & optional screenshot.
  - classify_action_safety(action, params): Safe action tiering ("auto" vs "confirm" for delete/send/submit/trade/payment).
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

# Reuse safe app aliases from macos_launcher when available
try:
    from scripts.macos_launcher import MACOS_APP_ALIASES
except Exception:
    MACOS_APP_ALIASES = {
        "chrome": "Google Chrome",
        "google chrome": "Google Chrome",
        "safari": "Safari",
        "brave": "Brave Browser",
        "finder": "Finder",
        "notes": "Notes",
        "mail": "Mail",
        "calendar": "Calendar",
        "spotify": "Spotify",
        "slack": "Slack",
        "discord": "Discord",
        "vscode": "Visual Studio Code",
        "vs code": "Visual Studio Code",
        "code": "Visual Studio Code",
        "terminal": "Terminal",
        "preview": "Preview",
        "messages": "Messages",
        "calculator": "Calculator",
    }

CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

KEY_CODES: dict[str, int] = {
    "return": 36,
    "enter": 36,
    "tab": 48,
    "space": 49,
    "delete": 51,
    "backspace": 51,
    "escape": 53,
    "esc": 53,
    "forwarddelete": 117,
    "left": 123,
    "right": 124,
    "down": 125,
    "up": 126,
    "home": 115,
    "end": 119,
    "pageup": 116,
    "pagedown": 121,
    "f1": 122,
    "f2": 120,
    "f3": 99,
    "f4": 118,
    "f5": 96,
    "f6": 97,
    "f7": 98,
    "f8": 100,
    "f9": 101,
    "f10": 109,
    "f11": 103,
    "f12": 111,
    "[": 33,
    "]": 30,
    "\\": 42,
    "-": 27,
    "=": 24,
    ",": 43,
    ".": 47,
    "/": 44,
    "0": 29,
    "1": 18,
    "2": 19,
    "3": 20,
    "4": 21,
    "5": 23,
    "6": 22,
    "7": 26,
    "8": 28,
    "9": 25,
    "a": 0,
    "b": 11,
    "c": 8,
    "d": 2,
    "e": 14,
    "f": 3,
    "g": 5,
    "h": 4,
    "i": 34,
    "j": 38,
    "k": 40,
    "l": 37,
    "m": 46,
    "n": 45,
    "o": 31,
    "p": 35,
    "q": 12,
    "r": 15,
    "s": 1,
    "t": 17,
    "u": 32,
    "v": 9,
    "w": 13,
    "x": 7,
    "y": 16,
    "z": 6,
}

# CoreGraphics virtual modifier flag masks (macOS ApplicationServices)
_CG_FLAG_CMD = 0x00100000
_CG_FLAG_SHIFT = 0x00020000
_CG_FLAG_OPT = 0x00080000
_CG_FLAG_CTRL = 0x00040000
_CG_HID_EVENT_TAP = 0


def _load_cg():
    import ctypes

    cg = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
    cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")

    class CGPoint(ctypes.Structure):
        _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]

    cg.CGMainDisplayID.restype = ctypes.c_uint32
    cg.CGDisplayPixelsWide.argtypes = [ctypes.c_uint32]
    cg.CGDisplayPixelsWide.restype = ctypes.c_size_t
    cg.CGDisplayPixelsHigh.argtypes = [ctypes.c_uint32]
    cg.CGDisplayPixelsHigh.restype = ctypes.c_size_t
    cg.CGEventCreate.argtypes = [ctypes.c_void_p]
    cg.CGEventCreate.restype = ctypes.c_void_p
    cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
    cg.CGEventGetLocation.restype = CGPoint
    cg.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, CGPoint, ctypes.c_uint32]
    cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
    cg.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
    cg.CGEventSetIntegerValueField.restype = None
    cg.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]
    cg.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
    cg.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
    cg.CGEventSetFlags.restype = None
    cg.CGEventCreateScrollWheelEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32, ctypes.c_int32]
    cg.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
    cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
    cg.CGEventPost.restype = None
    cf.CFRelease.argtypes = [ctypes.c_void_p]
    cf.CFRelease.restype = None
    return cg, cf, CGPoint


def _cg_is_ax_trusted() -> bool:
    try:
        import ctypes
        app_services = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
        app_services.AXIsProcessTrusted.restype = ctypes.c_bool
        return bool(app_services.AXIsProcessTrusted())
    except Exception:
        return False


def get_display_size() -> tuple[int, int]:
    cg, _cf, _pt = _load_cg()
    did = cg.CGMainDisplayID()
    return int(cg.CGDisplayPixelsWide(did)), int(cg.CGDisplayPixelsHigh(did))


def get_mouse_position() -> tuple[float, float]:
    cg, cf, _pt = _load_cg()
    ev = cg.CGEventCreate(None)
    if not ev:
        return 0.0, 0.0
    try:
        pt = cg.CGEventGetLocation(ev)
        return float(pt.x), float(pt.y)
    finally:
        cf.CFRelease(ev)


def move_mouse(
    x: float | None = None,
    y: float | None = None,
    *,
    relative: bool = False,
    anchor: str | None = None,
    click: bool = False,
    button: str = "left",
    double_click: bool = False,
) -> dict[str, Any]:
    """Moves macOS cursor natively via CoreGraphics (optional click/right-click/double-click)."""
    if sys.platform != "darwin":
        return {"ok": False, "error": "move_mouse is only supported on macOS."}
    if not _cg_is_ax_trusted():
        return {
            "ok": False,
            "errorCode": "AX_NOT_TRUSTED",
            "reason": "Accessibility permission is disabled for Myraa. Enable it in System Settings → Privacy & Security → Accessibility.",
        }
    try:
        cg, cf, CGPoint = _load_cg()
        w, h = get_display_size()
        cur_x, cur_y = get_mouse_position()

        anc = (anchor or "").strip().lower()
        if anc == "center":
            tx, ty = w / 2.0, h / 2.0
        elif anc in ("top_left", "top-left"):
            tx, ty = w * 0.12, h * 0.12
        elif anc in ("top_right", "top-right"):
            tx, ty = w * 0.88, h * 0.12
        elif anc in ("bottom_left", "bottom-left"):
            tx, ty = w * 0.12, h * 0.88
        elif anc in ("bottom_right", "bottom-right"):
            tx, ty = w * 0.88, h * 0.88
        elif relative:
            tx = cur_x + float(x or 0.0)
            ty = cur_y + float(y or 0.0)
        else:
            tx = cur_x if x is None else float(x)
            ty = cur_y if y is None else float(y)

        tx = max(0.0, min(float(max(1, w - 1)), tx))
        ty = max(0.0, min(float(max(1, h - 1)), ty))
        pt = CGPoint(tx, ty)

        # kCGEventMouseMoved = 5
        move_ev = cg.CGEventCreateMouseEvent(None, 5, pt, 0)
        if move_ev:
            cg.CGEventPost(_CG_HID_EVENT_TAP, move_ev)
            cf.CFRelease(move_ev)

        clicked = False
        if click or double_click:
            time.sleep(0.04)
            is_right = (button or "left").strip().lower() == "right"
            # Left: down=1, up=2, btn=0 | Right: down=3, up=4, btn=1
            down_type, up_type, btn_num = (3, 4, 1) if is_right else (1, 2, 0)
            clicks = 2 if (double_click and not is_right) else 1
            for click_idx in range(1, clicks + 1):
                ev_down = cg.CGEventCreateMouseEvent(None, down_type, pt, btn_num)
                ev_up = cg.CGEventCreateMouseEvent(None, up_type, pt, btn_num)
                if ev_down and ev_up:
                    # kCGMouseEventClickState = 1
                    cg.CGEventSetIntegerValueField(ev_down, 1, click_idx)
                    cg.CGEventSetIntegerValueField(ev_up, 1, click_idx)
                    cg.CGEventPost(_CG_HID_EVENT_TAP, ev_down)
                    time.sleep(0.025)
                    cg.CGEventPost(_CG_HID_EVENT_TAP, ev_up)
                if ev_down:
                    cf.CFRelease(ev_down)
                if ev_up:
                    cf.CFRelease(ev_up)
                if click_idx < clicks:
                    time.sleep(0.06)
            clicked = True

        return {
            "ok": True,
            "action": "move_mouse",
            "x": round(tx, 1),
            "y": round(ty, 1),
            "displayWidth": w,
            "displayHeight": h,
            "clicked": clicked,
            "button": button if clicked else None,
            "doubleClick": bool(double_click and clicked),
        }
    except Exception as exc:
        return {"ok": False, "error": f"CoreGraphics mouse action failed: {exc}"}


def scroll_screen(dy: int = -300, dx: int = 0) -> dict[str, Any]:
    """Scrolls natively via CoreGraphics (negative dy scrolls down, positive dy scrolls up)."""
    if sys.platform != "darwin":
        return {"ok": False, "error": "scroll_screen is only supported on macOS."}
    if not _cg_is_ax_trusted():
        return {
            "ok": False,
            "errorCode": "AX_NOT_TRUSTED",
            "reason": "Accessibility permission is disabled for Myraa. Enable it in System Settings → Privacy & Security → Accessibility.",
        }
    try:
        cg, cf, _pt = _load_cg()
        # Convert pixel-like delta to smooth scroll ticks; kCGScrollEventUnitPixel = 0
        ev = cg.CGEventCreateScrollWheelEvent(None, 0, 2, int(dy), int(dx))
        if ev:
            cg.CGEventPost(_CG_HID_EVENT_TAP, ev)
            cf.CFRelease(ev)
        return {"ok": True, "action": "scroll_screen", "dy": int(dy), "dx": int(dx)}
    except Exception as exc:
        return {"ok": False, "error": f"CoreGraphics scroll failed: {exc}"}


def _cg_send_key_combo(modifiers: list[str], key_code: int) -> bool:
    """Sends a key combo natively via CoreGraphics CGEventPost (no osascript System Events spawn)."""
    if sys.platform != "darwin" or not _cg_is_ax_trusted():
        return False
    try:
        cg, cf, _pt = _load_cg()
        flags = 0
        for mod in modifiers:
            if "command" in mod:
                flags |= _CG_FLAG_CMD
            elif "shift" in mod:
                flags |= _CG_FLAG_SHIFT
            elif "option" in mod:
                flags |= _CG_FLAG_OPT
            elif "control" in mod:
                flags |= _CG_FLAG_CTRL
        ev_down = cg.CGEventCreateKeyboardEvent(None, int(key_code), True)
        ev_up = cg.CGEventCreateKeyboardEvent(None, int(key_code), False)
        if not ev_down or not ev_up:
            if ev_down:
                cf.CFRelease(ev_down)
            if ev_up:
                cf.CFRelease(ev_up)
            return False
        if flags:
            cg.CGEventSetFlags(ev_down, flags)
            cg.CGEventSetFlags(ev_up, flags)
        cg.CGEventPost(_CG_HID_EVENT_TAP, ev_down)
        time.sleep(0.025)
        cg.CGEventPost(_CG_HID_EVENT_TAP, ev_up)
        cf.CFRelease(ev_down)
        cf.CFRelease(ev_up)
        return True
    except Exception:
        return False


def _try_browser_applescript_tab(app_name: str, direction: str) -> dict[str, Any] | None:
    """Native deterministic tab switching for Chromium browsers & Safari (zero keycode quirks)."""
    low = (app_name or "").lower()
    browser = None
    is_safari = False
    if "brave" in low:
        browser = "Brave Browser"
    elif "chrome" in low:
        browser = "Google Chrome"
    elif "edge" in low:
        browser = "Microsoft Edge"
    elif "arc" in low:
        browser = "Arc"
    elif "safari" in low:
        browser = "Safari"
        is_safari = True
    if not browser:
        return None

    if direction in ("next", "right", "forward", "agla"):
        if is_safari:
            body = (
                "set c to count of tabs of front window\n"
                "set i to index of current tab of front window\n"
                "set ni to (i mod c) + 1\n"
                "set current tab of front window to tab ni of front window\n"
                "return ni"
            )
        else:
            body = (
                "set c to count of tabs of front window\n"
                "set i to active tab index of front window\n"
                "set ni to (i mod c) + 1\n"
                "set active tab index of front window to ni\n"
                "return ni"
            )
    elif direction in ("prev", "previous", "left", "back", "pichla"):
        if is_safari:
            body = (
                "set c to count of tabs of front window\n"
                "set i to index of current tab of front window\n"
                "set ni to ((i - 2 + c) mod c) + 1\n"
                "set current tab of front window to tab ni of front window\n"
                "return ni"
            )
        else:
            body = (
                "set c to count of tabs of front window\n"
                "set i to active tab index of front window\n"
                "set ni to ((i - 2 + c) mod c) + 1\n"
                "set active tab index of front window to ni\n"
                "return ni"
            )
    elif direction in ("new", "open"):
        body = "tell front window to make new tab\nreturn \"new\""
    elif direction in ("close", "band"):
        body = "close current tab of front window\nreturn \"closed\"" if is_safari else "close active tab of front window\nreturn \"closed\""
    elif direction.isdigit() and 1 <= int(direction) <= 9:
        idx = int(direction)
        body = (
            f"set current tab of front window to tab {idx} of front window\nreturn {idx}"
            if is_safari
            else f"set active tab index of front window to {idx}\nreturn {idx}"
        )
    else:
        return None

    script = f'tell application "{browser}"\nactivate\n{body}\nend tell'
    ok, out, _err = _run_osascript(script, timeout=3.5)
    if ok:
        return {
            "ok": True,
            "action": "switch_tab",
            "direction": direction,
            "appName": browser,
            "method": "applescript_native_tab",
            "shortcut": f"{browser} tab→{out or direction}",
            "stateChanged": True,
        }
    return None


def switch_tab(
    direction: str = "next",
    target_app: str | None = None,
    timeout_s: float = 4.5,
) -> dict[str, Any]:
    """Switches browser/editor/app tabs after restoring focus away from Myraa's overlay."""
    d = (direction or "next").strip().lower()
    valid_named = ("next", "right", "forward", "agla", "prev", "previous", "left", "back", "pichla", "new", "open", "close", "band", "reopen", "restore")
    if d not in valid_named and not (d.isdigit() and 1 <= int(d) <= 9):
        return {
            "ok": False,
            "errorCode": "INVALID_TAB_DIRECTION",
            "reason": f'Unsupported tab direction "{direction}". Use next, prev, new, close, reopen, or 1-9.',
        }

    # Resolve target app (restoring from Myraa overlay when omitted)
    active = get_active_window_state()
    resolved_app = target_app or ""
    if not resolved_app:
        if active.get("ok") and is_mayra_overlay(active):
            prev = get_last_non_mayra_app(exclude_app=str(active.get("appName") or ""))
            if prev:
                resolved_app = str(prev.get("appName") or prev.get("bundleId") or "")
        elif active.get("ok"):
            resolved_app = str(active.get("appName") or "")

    # 1. Use deterministic native AppleScript tab switching for Brave / Chrome / Edge / Arc / Safari
    if resolved_app:
        native = _try_browser_applescript_tab(resolved_app, d)
        if native is not None:
            return native

    # 2. Universal macOS shortcut fallback (Ctrl+Tab / Ctrl+Shift+Tab works in Electron/VS Code/Antigravity/Terminal/browsers)
    if d in ("next", "right", "forward", "agla"):
        keys = ["ctrl", "tab"]
        label = "Ctrl+Tab"
    elif d in ("prev", "previous", "left", "back", "pichla"):
        keys = ["ctrl", "shift", "tab"]
        label = "Ctrl+Shift+Tab"
    elif d in ("new", "open"):
        keys = ["cmd", "t"]
        label = "Cmd+T"
    elif d in ("close", "band"):
        keys = ["cmd", "w"]
        label = "Cmd+W"
    elif d in ("reopen", "restore"):
        keys = ["cmd", "shift", "t"]
        label = "Cmd+Shift+T"
    else:
        keys = ["cmd", d]
        label = f"Cmd+{d}"

    res = hotkey(keys, target_app=target_app, timeout_s=timeout_s)
    res["action"] = "switch_tab"
    res["direction"] = d
    res["shortcut"] = label
    return res

MODIFIER_MAP: dict[str, str] = {
    "cmd": "command down",
    "command": "command down",
    "meta": "command down",
    "shift": "shift down",
    "opt": "option down",
    "option": "option down",
    "alt": "option down",
    "ctrl": "control down",
    "control": "control down",
}

# Destructive / irreversible action patterns requiring explicit user confirmation
DESTRUCTIVE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "delete",
        re.compile(
            r"\b(delete|remove|trash|erase|purge|clear\s+all|empty\s+trash|uninstall|permanently|wipe|rm\s+-rf|destroy|format)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "trade_payment",
        re.compile(
            r"\b(pay|payment|checkout|purchase|buy\s+now|place\s+order|confirm\s+order|order\s+now|trade|sell\s+now|transfer|wire|withdraw|deposit|upi|send\s+money|authorize|subscribe|upgrade\s+plan|charge|refund)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "send",
        re.compile(
            r"\b(send|publish|post\s+now|broadcast|tweet|reply\s+all|forward|dispatch|email\s+send|deliver|share\s+publicly)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "submit",
        re.compile(
            r"\b(submit|finalize|confirm\s+and\s+send|sign\s+and\s+send|apply\s+now|approve\s+payment|reset\s+all)\b",
            re.IGNORECASE,
        ),
    ),
)

# Common shortcut fallbacks when a UI element or menu item cannot be found
FALLBACK_SHORTCUTS: list[tuple[re.Pattern[str], list[str], str]] = [
    (re.compile(r"\b(search|find|lookup)\b", re.I), ["cmd", "f"], "Use Cmd+F to open search."),
    (re.compile(r"\b(address|url|location|go to)\b", re.I), ["cmd", "l"], "Use Cmd+L to focus the address bar."),
    (re.compile(r"\b(new tab|open tab)\b", re.I), ["cmd", "t"], "Use Cmd+T to open a new tab."),
    (re.compile(r"\b(new|compose|create)\b", re.I), ["cmd", "n"], "Use Cmd+N to create a new window or item."),
    (re.compile(r"\b(save)\b", re.I), ["cmd", "s"], "Use Cmd+S to save."),
    (re.compile(r"\b(copy)\b", re.I), ["cmd", "c"], "Use Cmd+C to copy."),
    (re.compile(r"\b(paste)\b", re.I), ["cmd", "v"], "Use Cmd+V to paste."),
    (re.compile(r"\b(select all)\b", re.I), ["cmd", "a"], "Use Cmd+A to select all."),
    (re.compile(r"\b(refresh|reload)\b", re.I), ["cmd", "r"], "Use Cmd+R to refresh."),
    (re.compile(r"\b(close|dismiss)\b", re.I), ["cmd", "w"], "Use Cmd+W to close the active window/tab."),
    (re.compile(r"\b(undo)\b", re.I), ["cmd", "z"], "Use Cmd+Z to undo."),
    (re.compile(r"\b(send)\b", re.I), ["cmd", "return"], "Use Cmd+Return to send (after confirmation)."),
]


LAST_ACTIVE_APP_PATH = Path.home() / ".mayra" / "last_active_app.json"

MAYRA_APP_MARKERS = (
    "myraa",
    "mayra",
    "myraa_scanner_overlay",
    "localhost:3001",
    "127.0.0.1:3001",
)

IGNORED_BACKGROUND_APPS = frozenset(
    {
        "loginwindow",
        "controlcenter",
        "control center",
        "notificationcenter",
        "notification center",
        "windowmanager",
        "usernotificationcenter",
        "dock",
        "spotlight",
        "screencapture",
        "systemuiserver",
    }
)


def is_error_1002(err_text: str) -> bool:
    """Returns True when macOS System Events rejects keystrokes with error 1002."""
    text = (err_text or "").lower()
    return (
        "(1002)" in text
        or "error 1002" in text
        or "error -1002" in text
        or "not allowed to send keystrokes" in text
    )


def is_mayra_overlay(state: dict[str, Any] | None) -> bool:
    """Detects whether the given active window state belongs to Myraa/Mayra itself."""
    if not state or not state.get("ok"):
        return False
    combined = " ".join(
        [
            str(state.get("appName") or ""),
            str(state.get("bundleId") or ""),
            str(state.get("windowTitle") or ""),
        ]
    ).lower()
    return any(marker in combined for marker in MAYRA_APP_MARKERS)


def record_last_non_mayra_app(
    state: dict[str, Any],
    *,
    store_path: Path = LAST_ACTIVE_APP_PATH,
) -> bool:
    """Persists the latest non-Mayra frontmost app so voice-to-type can restore focus to it."""
    if not state.get("ok"):
        return False
    app_name = str(state.get("appName") or "").strip()
    if not app_name or app_name.lower() in IGNORED_BACKGROUND_APPS:
        return False
    if is_mayra_overlay(state):
        return False
    payload = {
        "appName": app_name,
        "bundleId": str(state.get("bundleId") or "").strip(),
        "windowTitle": str(state.get("windowTitle") or "").strip(),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    try:
        store_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = store_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        tmp.replace(store_path)
        return True
    except OSError:
        return False


def parse_lsappinfo_visible_apps(raw_output: str) -> list[str]:
    """Parses `lsappinfo visibleProcessList` (front-to-back activation order)."""
    apps: list[str] = []
    for match in re.finditer(r'ASN:[^:\s"]*-"([^"]+)"', raw_output or ""):
        name = match.group(1).replace("_", " ").strip()
        if not name:
            continue
        if name not in apps:
            apps.append(name)
    return apps


def get_last_non_mayra_app(
    exclude_app: str = "",
    *,
    store_path: Path = LAST_ACTIVE_APP_PATH,
    lsappinfo_runner: Callable[[], str] | None = None,
) -> dict[str, str] | None:
    """
    Finds the last non-Mayra frontmost app using:
      1) ~/.mayra/last_active_app.json (if present and not matching exclude_app / Mayra),
      2) front-to-back macOS Z-order via `lsappinfo visibleProcessList`.
    """
    excluded = exclude_app.strip().lower()

    if store_path.exists():
        try:
            data = json.loads(store_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                app_name = str(data.get("appName") or "").strip()
                bundle_id = str(data.get("bundleId") or "").strip()
                win_title = str(data.get("windowTitle") or "").strip()
                fake_state = {
                    "ok": True,
                    "appName": app_name,
                    "bundleId": bundle_id,
                    "windowTitle": win_title,
                }
                if (
                    app_name
                    and app_name.lower() not in IGNORED_BACKGROUND_APPS
                    and not is_mayra_overlay(fake_state)
                    and (not excluded or app_name.lower() != excluded)
                ):
                    return {
                        "appName": app_name,
                        "bundleId": bundle_id,
                        "windowTitle": win_title,
                        "source": "last_active_app_store",
                    }
        except (OSError, json.JSONDecodeError):
            pass

    raw_list = ""
    if lsappinfo_runner is not None:
        raw_list = lsappinfo_runner()
    elif sys.platform == "darwin":
        try:
            proc = subprocess.run(
                ["/usr/bin/lsappinfo", "visibleProcessList"],
                check=False,
                capture_output=True,
                text=True,
                timeout=2.5,
            )
            if proc.returncode == 0:
                raw_list = proc.stdout
        except (subprocess.SubprocessError, OSError):
            raw_list = ""

    for name in parse_lsappinfo_visible_apps(raw_list):
        low = name.lower()
        if low in IGNORED_BACKGROUND_APPS:
            continue
        if any(marker in low for marker in MAYRA_APP_MARKERS):
            continue
        if excluded and low == excluded:
            continue
        return {
            "appName": name,
            "bundleId": "",
            "windowTitle": "",
            "source": "lsappinfo_zorder",
        }
    return None


def _applescript_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"', '\\"').replace("\r", " ").replace("\n", " ")


def resolve_app_identifier(raw_target: str) -> tuple[str, bool]:
    """
    Returns (resolved_name_or_bundle, is_bundle_id).
    """
    cleaned = raw_target.strip()
    if not cleaned:
        raise ValueError("Target app or bundle ID cannot be empty.")
    if CONTROL_RE.search(cleaned) or cleaned.startswith("-"):
        raise ValueError("Target app contains disallowed characters.")
    if re.match(r"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+){2,}$", cleaned):
        return cleaned, True
    key = re.sub(r"\s+", " ", cleaned.lower().removesuffix(".app"))
    return MACOS_APP_ALIASES.get(key, cleaned.removesuffix(".app")), False


def suggest_fallback(target_label: str) -> dict[str, Any]:
    """Returns a structured fallback (shortcut or ask_user) when a UI element is missing."""
    for pattern, keys, hint in FALLBACK_SHORTCUTS:
        if pattern.search(target_label):
            return {
                "kind": "shortcut",
                "keys": keys,
                "suggestion": hint,
            }
    return {
        "kind": "ask_user",
        "suggestion": f'Could not find "{target_label}". Ask the user for the exact button name, shortcut, or to bring the control into view.',
    }


def classify_action_safety(action: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """
    Safe Action Tiering:
      - "auto": read, navigation, focus, safe typing, non-destructive shortcuts/clicks.
      - "confirm": delete, send, submit, trade/payment operations require explicit confirmation.
    """
    p = params or {}
    act = action.strip().lower()

    if act in ("inspect_ui", "get_active_window", "wait_for_focus", "focus_app", "open_target", "read_pdf", "finish", "ask_user"):
        return {"tier": "auto", "category": None, "reason": None}

    if act == "hotkey":
        raw_keys = p.get("keys", [])
        if isinstance(raw_keys, str):
            tokens = [tok.strip().lower() for tok in re.split(r"[+\s]+", raw_keys) if tok.strip()]
        elif isinstance(raw_keys, list):
            tokens = [str(tok).strip().lower() for tok in raw_keys if str(tok).strip()]
        else:
            tokens = []
        key_set = set(tokens)
        if ("cmd" in key_set or "command" in key_set) and (
            "backspace" in key_set or "delete" in key_set or "forwarddelete" in key_set
        ):
            return {
                "tier": "confirm",
                "category": "delete",
                "reason": f'Shortcut {"+".join(tokens)} deletes items and requires explicit confirmation.',
            }
        if ("cmd" in key_set or "command" in key_set) and (
            "return" in key_set or "enter" in key_set
        ):
            return {
                "tier": "confirm",
                "category": "send",
                "reason": f'Shortcut {"+".join(tokens)} may send or submit content and requires explicit confirmation.',
            }
        return {"tier": "auto", "category": None, "reason": None}

    if act == "type_text":
        # Safe typing is automatic unless explicitly submitting destructive intent
        context_text = str(p.get("intent", "") or p.get("context", ""))
        if p.get("press_enter") is True or p.get("pressEnter") is True:
            for category, regex in DESTRUCTIVE_PATTERNS:
                if regex.search(context_text):
                    return {
                        "tier": "confirm",
                        "category": category,
                        "reason": f"Typing and pressing Enter for a {category.replace('_', '/')} action requires explicit confirmation.",
                    }
        return {"tier": "auto", "category": None, "reason": None}

    if act in ("click_element", "menu_action"):
        label_parts: list[str] = []
        for field in ("label", "name", "element", "menu_path", "menuPath", "action_label"):
            val = p.get(field)
            if isinstance(val, list):
                label_parts.extend(str(x) for x in val)
            elif val:
                label_parts.append(str(val))
        combined = " ".join(label_parts)
        for category, regex in DESTRUCTIVE_PATTERNS:
            if regex.search(combined):
                return {
                    "tier": "confirm",
                    "category": category,
                    "reason": f'Action "{combined.strip()}" looks like a {category.replace("_", "/")} action and requires explicit confirmation.',
                }
        return {"tier": "auto", "category": None, "reason": None}

    return {"tier": "auto", "category": None, "reason": None}


def _run_osascript(script: str, timeout: float = 5.0) -> tuple[bool, str, str]:
    try:
        proc = subprocess.run(
            ["/usr/bin/osascript", "-e", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return proc.returncode == 0, proc.stdout.strip(), proc.stderr.strip()
    except (subprocess.SubprocessError, OSError) as exc:
        return False, "", str(exc)


def get_active_window_state() -> dict[str, Any]:
    """Returns frontmost macOS app name, bundle ID, window title, and window count."""
    if sys.platform != "darwin":
        return {"ok": False, "error": "Active window inspection requires macOS."}

    script = "\n".join(
        [
            'tell application "System Events"',
            "  set frontProc to first application process whose frontmost is true",
            "  set appName to name of frontProc",
            "  set bundleId to \"\"",
            "  try",
            "    set bundleId to bundle identifier of frontProc",
            "  end try",
            "  set winTitle to \"\"",
            "  set winCount to 0",
            "  try",
            "    set winCount to count of windows of frontProc",
            "    if winCount > 0 then",
            "      set winTitle to name of front window of frontProc",
            "    end if",
            "  end try",
            '  return appName & "|||" & bundleId & "|||" & winTitle & "|||" & (winCount as string)',
            "end tell",
        ]
    )
    ok, out, err = _run_osascript(script, timeout=4.0)
    if not ok:
        return {
            "ok": False,
            "errorCode": "ACCESSIBILITY_REQUIRED",
            "reason": err or "Could not query frontmost macOS window.",
            "fallback": {
                "kind": "ask_user",
                "suggestion": "Enable Accessibility permission for the host app in System Settings → Privacy & Security → Accessibility.",
            },
        }

    parts = out.split("|||")
    app_name = parts[0].strip() if len(parts) > 0 else ""
    bundle_id = parts[1].strip() if len(parts) > 1 else ""
    win_title = parts[2].strip() if len(parts) > 2 else ""
    try:
        win_count = int(parts[3].strip()) if len(parts) > 3 else 0
    except ValueError:
        win_count = 0

    result = {
        "ok": True,
        "appName": app_name,
        "bundleId": bundle_id,
        "windowTitle": win_title,
        "windowCount": win_count,
    }
    record_last_non_mayra_app(result)
    return result


def _matches_target(state: dict[str, Any], target_name: str, is_bundle: bool) -> bool:
    if not state.get("ok"):
        return False
    front_app = str(state.get("appName", "")).strip().lower()
    front_bundle = str(state.get("bundleId", "")).strip().lower()
    needle = target_name.strip().lower()
    if not needle:
        return False
    if is_bundle:
        return front_bundle == needle
    if front_app == needle or needle in front_app or front_app in needle:
        return True
    # Common macOS Electron / alias matches (e.g. "Visual Studio Code" -> process name "Code")
    if needle == "visual studio code" and front_app in ("code", "visual studio code"):
        return True
    if needle == "google chrome" and "chrome" in front_app:
        return True
    return False


def wait_for_focus(
    target: str,
    timeout_s: float = 4.5,
    poll_interval_s: float = 0.18,
    *,
    state_provider: Callable[[], dict[str, Any]] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    clock_fn: Callable[[], float] = time.monotonic,
) -> dict[str, Any]:
    """
    Polls until target bundle ID or app name is frontmost before sending clicks or shortcuts.
    """
    try:
        resolved, is_bundle = resolve_app_identifier(target)
    except ValueError as exc:
        return {
            "ok": False,
            "focused": False,
            "errorCode": "INVALID_TARGET",
            "reason": str(exc),
            "fallback": {"kind": "ask_user", "suggestion": "Specify a valid macOS app name or bundle ID."},
        }

    provider = state_provider or get_active_window_state
    start = clock_fn()
    deadline = start + max(0.1, float(timeout_s))
    last_state: dict[str, Any] = {}

    while True:
        state = provider()
        last_state = state
        if _matches_target(state, resolved, is_bundle):
            return {
                "ok": True,
                "focused": True,
                "target": resolved,
                "appName": state.get("appName"),
                "bundleId": state.get("bundleId"),
                "windowTitle": state.get("windowTitle"),
                "elapsedMs": int((clock_fn() - start) * 1000),
            }

        if clock_fn() >= deadline:
            break
        sleep_fn(max(0.02, float(poll_interval_s)))

    active_app = last_state.get("appName") or "unknown"
    return {
        "ok": False,
        "focused": False,
        "errorCode": "FOCUS_TIMEOUT",
        "target": resolved,
        "activeApp": active_app,
        "reason": f'Timed out waiting for "{resolved}" to become frontmost (active app: "{active_app}").',
        "fallback": {
            "kind": "ask_user",
            "suggestion": f'Bring "{resolved}" to the front manually or confirm whether it is installed.',
        },
        "elapsedMs": int((clock_fn() - start) * 1000),
    }


def focus_app(target: str, timeout_s: float = 4.5) -> dict[str, Any]:
    """Opens/activates a macOS app or bundle ID and waits until it holds focus."""
    try:
        resolved, is_bundle = resolve_app_identifier(target)
    except ValueError as exc:
        return {
            "ok": False,
            "errorCode": "INVALID_TARGET",
            "reason": str(exc),
            "fallback": {"kind": "ask_user", "suggestion": "Specify a valid app name or bundle ID."},
        }

    if sys.platform != "darwin":
        return {"ok": False, "errorCode": "UNSUPPORTED_OS", "reason": "focus_app requires macOS."}

    cmd = ["/usr/bin/open", "-b" if is_bundle else "-a", resolved]
    proc = subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=6.0)
    if proc.returncode != 0:
        err = proc.stderr.strip() or f'Application "{resolved}" could not be focused.'
        return {
            "ok": False,
            "errorCode": "APP_NOT_FOUND",
            "reason": err,
            "fallback": {
                "kind": "ask_user",
                "suggestion": f'Verify "{resolved}" is installed on this Mac.',
            },
        }

    return wait_for_focus(resolved, timeout_s=timeout_s)


def _normalize_hotkey_tokens(keys: str | list[str]) -> tuple[list[str], str]:
    if isinstance(keys, str):
        raw_tokens = [tok.strip().lower() for tok in re.split(r"[+\s-]+", keys) if tok.strip()]
    elif isinstance(keys, list):
        raw_tokens = [str(tok).strip().lower() for tok in keys if str(tok).strip()]
    else:
        raise ValueError("keys must be a list of key names or a string like 'cmd+l'.")

    if not raw_tokens:
        raise ValueError("No keys supplied for hotkey.")

    modifiers: list[str] = []
    main_key = ""
    for tok in raw_tokens:
        if tok in MODIFIER_MAP:
            mod_clause = MODIFIER_MAP[tok]
            if mod_clause not in modifiers:
                modifiers.append(mod_clause)
        elif not main_key:
            main_key = tok
        else:
            raise ValueError(f'Multiple non-modifier keys in hotkey: "{main_key}" and "{tok}".')

    if not main_key:
        raise ValueError("Hotkey requires a primary key (e.g., 'l', 'f', 'return').")

    return modifiers, main_key


def hotkey(
    keys: str | list[str],
    target_app: str | None = None,
    timeout_s: float = 4.5,
) -> dict[str, Any]:
    """Wait-for-focus guarded keyboard shortcut execution (restores focus from Myraa overlay)."""
    before = get_active_window_state()
    if target_app:
        focus = wait_for_focus(target_app, timeout_s=timeout_s)
        if not focus.get("ok"):
            return focus
        before = get_active_window_state()
    elif before.get("ok") and is_mayra_overlay(before):
        prev = get_last_non_mayra_app(exclude_app=str(before.get("appName") or ""))
        if prev:
            rt = prev.get("bundleId") or prev.get("appName") or ""
            if rt:
                focus_app(rt, min(timeout_s, 3.0))
                time.sleep(0.14)
                before = get_active_window_state()
    elif before.get("ok"):
        record_last_non_mayra_app(before)

    try:
        modifiers, main_key = _normalize_hotkey_tokens(keys)
    except ValueError as exc:
        return {
            "ok": False,
            "errorCode": "INVALID_HOTKEY",
            "reason": str(exc),
            "fallback": {"kind": "ask_user", "suggestion": "Provide a valid key combo like cmd+l or enter."},
        }

    # Prefer native CoreGraphics event post (faster & cleaner when Accessibility is granted)
    ok = False
    err = ""
    method_used = "system_events"
    if main_key in KEY_CODES and _cg_send_key_combo(modifiers, KEY_CODES[main_key]):
        ok = True
        method_used = "coregraphics"
    else:
        using_clause = f" using {{{', '.join(modifiers)}}}" if modifiers else ""
        if main_key in KEY_CODES:
            stmt = f"key code {KEY_CODES[main_key]}{using_clause}"
        elif len(main_key) == 1:
            escaped = _applescript_escape(main_key)
            stmt = f'keystroke "{escaped}"{using_clause}'
        else:
            return {
                "ok": False,
                "errorCode": "UNKNOWN_KEY",
                "reason": f'Unsupported key name "{main_key}".',
                "fallback": {"kind": "ask_user", "suggestion": "Use a single character or standard key name (enter, tab, escape)."},
            }
        script = f'tell application "System Events" to {stmt}'
        ok, _out, err = _run_osascript(script, timeout=4.0)

    if not ok:
        return {
            "ok": False,
            "errorCode": "HOTKEY_FAILED",
            "reason": err or "System Events failed to send shortcut.",
            "fallback": {
                "kind": "ask_user",
                "suggestion": "Check System Settings → Privacy & Security → Accessibility permission for Myraa/Terminal.",
            },
        }

    time.sleep(0.18)
    after = get_active_window_state()
    return {
        "ok": True,
        "action": "hotkey",
        "keys": keys,
        "method": method_used,
        "appName": before.get("appName"),
        "beforeWindow": before.get("windowTitle"),
        "afterWindow": after.get("windowTitle"),
        "stateChanged": before.get("windowTitle") != after.get("windowTitle")
        or before.get("appName") != after.get("appName"),
    }


def type_text(
    text: str,
    target_app: str | None = None,
    press_enter: bool = False,
    timeout_s: float = 4.5,
) -> dict[str, Any]:
    """Wait-for-focus guarded text entry (supports Unicode / Hindi via safe paste)."""
    if not isinstance(text, str) or not text:
        return {
            "ok": False,
            "errorCode": "EMPTY_TEXT",
            "reason": "type_text requires non-empty text.",
            "fallback": {"kind": "ask_user", "suggestion": "Specify what text to type."},
        }

    if target_app:
        focus = wait_for_focus(target_app, timeout_s=timeout_s)
        if not focus.get("ok"):
            return focus

    before = get_active_window_state()
    is_ascii = all(ord(ch) < 128 and ch not in ("\n", "\r") for ch in text)

    if is_ascii:
        escaped = _applescript_escape(text)
        enter_stmt = "\n  key code 36" if press_enter else ""
        script = f'tell application "System Events"\n  keystroke "{escaped}"{enter_stmt}\nend tell'
        ok, _out, err = _run_osascript(script, timeout=6.0)
    else:
        # Unicode / Hindi safe entry: backup clipboard -> pbcopy -> Cmd+V -> restore
        prev_clip = subprocess.run(["/usr/bin/pbpaste"], check=False, capture_output=True)
        try:
            subprocess.run(
                ["/usr/bin/pbcopy"],
                input=text.encode("utf-8"),
                check=True,
                timeout=3.0,
            )
            enter_stmt = "\n  delay 0.08\n  key code 36" if press_enter else ""
            script = f'tell application "System Events"\n  keystroke "v" using {{command down}}{enter_stmt}\nend tell'
            ok, _out, err = _run_osascript(script, timeout=6.0)
            time.sleep(0.12)
        finally:
            if prev_clip.returncode == 0:
                subprocess.run(
                    ["/usr/bin/pbcopy"],
                    input=prev_clip.stdout,
                    check=False,
                    timeout=2.0,
                )

    if not ok:
        return {
            "ok": False,
            "errorCode": "TYPE_FAILED",
            "reason": err or "Could not type into frontmost app.",
            "fallback": {
                "kind": "ask_user",
                "suggestion": "Verify Accessibility permission and that a text field is focused.",
            },
        }

    time.sleep(0.22)
    after = get_active_window_state()
    return {
        "ok": True,
        "action": "type_text",
        "length": len(text),
        "pressedEnter": press_enter,
        "beforeWindow": before.get("windowTitle"),
        "afterWindow": after.get("windowTitle"),
        "stateChanged": before.get("windowTitle") != after.get("windowTitle"),
    }


def click_element(
    label: str,
    role: str | None = None,
    target_app: str | None = None,
    timeout_s: float = 4.5,
) -> dict[str, Any]:
    """
    Clicks a macOS Accessibility UI element by label/title/description.
    Always returns structured failure `{reason, fallback}` if not found.
    """
    cleaned_label = label.strip()
    if not cleaned_label:
        return {
            "ok": False,
            "errorCode": "INVALID_ELEMENT",
            "reason": "click_element requires a non-empty element label.",
            "fallback": {"kind": "ask_user", "suggestion": "Specify which button or element to click."},
        }

    if target_app:
        focus = wait_for_focus(target_app, timeout_s=timeout_s)
        if not focus.get("ok"):
            return focus

    before = get_active_window_state()
    app_name = before.get("appName") or ""
    escaped_label = _applescript_escape(cleaned_label.lower())
    role_filter = _applescript_escape((role or "").strip().lower())

    script = "\n".join(
        [
            'tell application "System Events"',
            "  set frontProc to first application process whose frontmost is true",
            "  if (count of windows of frontProc) = 0 then return \"NO_WINDOW\"",
            "  set targetWin to front window of frontProc",
            "  set allEls to entire contents of targetWin",
            f'  set needle to "{escaped_label}"',
            f'  set roleFilter to "{role_filter}"',
            "  repeat with el in allEls",
            "    try",
            "      set elRole to (role of el as string)",
            "      set elName to \"\"",
            "      try",
            "        set elName to (name of el as string)",
            "      end try",
            "      set elDesc to \"\"",
            "      try",
            "        set elDesc to (description of el as string)",
            "      end try",
            "      if (roleFilter is \"\") or (elRole contains roleFilter) then",
            "        if (elName contains needle) or (elDesc contains needle) then",
            "          click el",
            '          return "CLICKED|||" & elRole & "|||" & elName',
            "        end if",
            "      end if",
            "    end try",
            "  end repeat",
            '  return "NOT_FOUND"',
            "end tell",
        ]
    )

    ok, out, err = _run_osascript(script, timeout=8.0)
    if not ok:
        return {
            "ok": False,
            "errorCode": "CLICK_ACCESSIBILITY_ERROR",
            "reason": err or f'Accessibility error while searching for "{cleaned_label}".',
            "fallback": suggest_fallback(cleaned_label),
        }

    if out.startswith("CLICKED|||"):
        parts = out.split("|||")
        time.sleep(0.25)
        after = get_active_window_state()
        return {
            "ok": True,
            "action": "click_element",
            "clicked": {
                "role": parts[1] if len(parts) > 1 else "",
                "name": parts[2] if len(parts) > 2 else cleaned_label,
            },
            "beforeWindow": before.get("windowTitle"),
            "afterWindow": after.get("windowTitle"),
            "stateChanged": before.get("windowTitle") != after.get("windowTitle")
            or before.get("appName") != after.get("appName"),
        }

    reason = (
        f'No open window found in "{app_name}" to click "{cleaned_label}".'
        if out == "NO_WINDOW"
        else f'UI element "{cleaned_label}" was not found in "{app_name}".'
    )
    return {
        "ok": False,
        "errorCode": "ELEMENT_NOT_FOUND",
        "appName": app_name,
        "label": cleaned_label,
        "reason": reason,
        "fallback": suggest_fallback(cleaned_label),
    }


def menu_action(
    menu_path: list[str] | str,
    target_app: str | None = None,
    timeout_s: float = 4.5,
) -> dict[str, Any]:
    """Triggers a macOS menu bar item (e.g., ['File', 'New Tab'] or 'File > New Window')."""
    if isinstance(menu_path, str):
        parts = [p.strip() for p in re.split(r"\s*[>/|]\s*", menu_path) if p.strip()]
    elif isinstance(menu_path, list):
        parts = [str(p).strip() for p in menu_path if str(p).strip()]
    else:
        parts = []

    if len(parts) < 2:
        return {
            "ok": False,
            "errorCode": "INVALID_MENU_PATH",
            "reason": 'menu_action requires at least [menu, item] (e.g., ["File", "New Tab"]).',
            "fallback": {"kind": "ask_user", "suggestion": "Specify the top menu and item name."},
        }

    if target_app:
        focus = wait_for_focus(target_app, timeout_s=timeout_s)
        if not focus.get("ok"):
            return focus

    before = get_active_window_state()
    app_name = before.get("appName") or ""
    top_menu = _applescript_escape(parts[0])
    leaf_item = _applescript_escape(parts[-1])

    script = "\n".join(
        [
            'tell application "System Events"',
            "  set frontProc to first application process whose frontmost is true",
            "  try",
            f'    click menu item "{leaf_item}" of menu 1 of menu bar item "{top_menu}" of menu bar 1 of frontProc',
            '    return "OK"',
            "  on error errMsg",
            '    return "ERR|||" & errMsg',
            "  end try",
            "end tell",
        ]
    )
    ok, out, err = _run_osascript(script, timeout=5.0)
    if ok and out == "OK":
        time.sleep(0.22)
        after = get_active_window_state()
        return {
            "ok": True,
            "action": "menu_action",
            "menuPath": parts,
            "beforeWindow": before.get("windowTitle"),
            "afterWindow": after.get("windowTitle"),
            "stateChanged": before.get("windowTitle") != after.get("windowTitle")
            or before.get("windowCount") != after.get("windowCount"),
        }

    detail = out.removeprefix("ERR|||") if out.startswith("ERR|||") else (err or "Menu item not found")
    return {
        "ok": False,
        "errorCode": "MENU_ITEM_NOT_FOUND",
        "menuPath": parts,
        "appName": app_name,
        "reason": f'Menu action "{" > ".join(parts)}" failed in "{app_name}": {detail}',
        "fallback": suggest_fallback(parts[-1]),
    }


def capture_screenshot_base64() -> str | None:
    """Captures the active display to a temporary JPEG and returns base64 (cleaned up immediately)."""
    if sys.platform != "darwin":
        return None
    tmp_path = None
    try:
        fd, tmp_path = tempfile.mkstemp(prefix="myraa_ui_", suffix=".jpg")
        os.close(fd)
        proc = subprocess.run(
            ["/usr/sbin/screencapture", "-x", "-t", "jpg", tmp_path],
            check=False,
            capture_output=True,
            timeout=5.0,
        )
        if proc.returncode != 0:
            return None
        data = Path(tmp_path).read_bytes()
        if not data:
            return None
        return base64.b64encode(data).decode("ascii")
    except (subprocess.SubprocessError, OSError):
        return None
    finally:
        if tmp_path:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass


def inspect_ui(
    target_app: str | None = None,
    include_screenshot: bool = False,
    max_elements: int = 28,
) -> dict[str, Any]:
    """Inspects active app, window title, top visible Accessibility elements, and optional screenshot."""
    if target_app:
        wait_for_focus(target_app, timeout_s=2.5)

    state = get_active_window_state()
    if not state.get("ok"):
        return state

    cap = max(5, min(60, int(max_elements)))
    script = "\n".join(
        [
            'tell application "System Events"',
            "  set frontProc to first application process whose frontmost is true",
            "  if (count of windows of frontProc) = 0 then return \"\"",
            "  set targetWin to front window of frontProc",
            "  set outLines to {}",
            "  try",
            "    set allEls to UI elements of targetWin",
            "    repeat with el in allEls",
            f"      if (count of outLines) >= {cap} then exit repeat",
            "      try",
            "        set r to (role of el as string)",
            "        set n to \"\"",
            "        try",
            "          set n to (name of el as string)",
            "        end try",
            "        if n is not \"\" and n is not \"missing value\" then",
            '          set end of outLines to (r & "::" & n)',
            "        end if",
            "      end try",
            "    end repeat",
            "  end try",
            "  set AppleScript's text item delimiters to \"\\n\"",
            "  return outLines as string",
            "end tell",
        ]
    )
    ok, out, _err = _run_osascript(script, timeout=4.5)
    elements: list[dict[str, str]] = []
    if ok and out:
        for line in out.splitlines():
            if "::" in line:
                role, name = line.split("::", 1)
                elements.append({"role": role.strip(), "name": name.strip()})

    result: dict[str, Any] = {
        "ok": True,
        **state,
        "elements": elements,
    }
    if include_screenshot:
        shot = capture_screenshot_base64()
        result["hasScreenshot"] = bool(shot)
        if shot:
            result["screenshotBase64"] = shot
    return result


BROWSER_APP_NAMES = frozenset(
    {
        "google chrome",
        "brave browser",
        "safari",
        "firefox",
        "arc",
        "microsoft edge",
        "opera",
        "vivaldi",
        "zen",
    }
)

MESSAGING_APP_NAMES = frozenset(
    {
        "messages",
        "whatsapp",
        "slack",
        "discord",
        "telegram",
        "mail",
        "microsoft outlook",
        "spark",
    }
)

SENSITIVE_FIELD_PASSWORD_RE = re.compile(
    r"\b(password|passcode|pin\b|otp|one[- ]?time|secret|api[- ]?key|token|sign\s*in|log\s*in)\b",
    re.IGNORECASE,
)
SENSITIVE_FIELD_PAYMENT_RE = re.compile(
    r"\b(pay|payment|checkout|card\s*number|cvv|cvc|upi|bank|billing|purchase|buy\s*now|order|transfer|wire)\b",
    re.IGNORECASE,
)
SENSITIVE_FIELD_SEND_RE = re.compile(
    r"\b(send|compose|reply|dm\b|message|chat|comment|tweet|post)\b",
    re.IGNORECASE,
)


def get_focused_field_info() -> dict[str, str]:
    """Queries macOS Accessibility for the currently focused UI element (role/title/description)."""
    if sys.platform != "darwin":
        return {"role": "", "title": "", "description": ""}
    script = "\n".join(
        [
            'tell application "System Events"',
            "  set frontProc to first application process whose frontmost is true",
            "  try",
            "    set fe to value of attribute \"AXFocusedUIElement\" of frontProc",
            "    set r to \"\"",
            "    set t to \"\"",
            "    set d to \"\"",
            "    try",
            "      set r to (role of fe as string)",
            "    end try",
            "    try",
            "      set t to (title of fe as string)",
            "    end try",
            "    try",
            "      set d to (description of fe as string)",
            "    end try",
            '    return r & "|||" & t & "|||" & d',
            "  end try",
            '  return "||||||"',
            "end tell",
        ]
    )
    ok, out, _err = _run_osascript(script, timeout=2.2)
    if not ok or not out:
        return {"role": "", "title": "", "description": ""}
    parts = out.split("|||")
    return {
        "role": parts[0].strip() if len(parts) > 0 else "",
        "title": parts[1].strip() if len(parts) > 1 else "",
        "description": parts[2].strip() if len(parts) > 2 else "",
    }


def check_enter_safety(
    active_state: dict[str, Any],
    focused_field: dict[str, str] | None = None,
    intent_hint: str = "",
) -> dict[str, Any]:
    """
    Prevents auto-pressing Enter on password, payment, or send-message fields unless explicitly confirmed.
    """
    field = focused_field or {}
    role = (field.get("role") or "").lower()
    app_name = (active_state.get("appName") or "").lower()
    window_title = active_state.get("windowTitle") or ""
    combined = " ".join([field.get("title", ""), field.get("description", ""), window_title, intent_hint])

    if "axsecuretextfield" in role or "secure" in role or SENSITIVE_FIELD_PASSWORD_RE.search(combined):
        return {
            "safe": False,
            "category": "password",
            "reason": f'Focused field in "{active_state.get("appName") or "active app"}" looks like a password/login field — Enter paused for confirmation.',
        }

    if SENSITIVE_FIELD_PAYMENT_RE.search(combined):
        return {
            "safe": False,
            "category": "trade_payment",
            "reason": f'Active context in "{active_state.get("appName") or "active app"}" looks like a payment/checkout field — Enter paused for confirmation.',
        }

    # Block Enter inside messaging apps when not performing a search shortcut
    is_search_intent = "search" in intent_hint.lower() or "find" in intent_hint.lower()
    if not is_search_intent and (
        app_name in MESSAGING_APP_NAMES or SENSITIVE_FIELD_SEND_RE.search(intent_hint)
    ):
        return {
            "safe": False,
            "category": "send",
            "reason": f'Focused app "{active_state.get("appName") or "messaging app"}" may send a message on Enter — Enter paused for confirmation.',
        }

    return {"safe": True, "category": None, "reason": None}


def type_text_anywhere(
    text: str,
    method: str = "clipboard_paste",
    press_enter: bool = False,
    *,
    target_app: str | None = None,
    confirmed: bool = False,
    intent_hint: str = "",
    restore_delay_s: float = 0.65,
    timeout_s: float = 4.5,
    state_provider: Callable[[], dict[str, Any]] | None = None,
    focused_field_provider: Callable[[], dict[str, str]] | None = None,
    last_app_provider: Callable[[str], dict[str, str] | None] | None = None,
    focus_runner: Callable[[str, float], dict[str, Any]] | None = None,
    keystroke_allowed_checker: Callable[[], bool] | None = None,
    clipboard_runner: Any = subprocess.run,
    script_runner: Callable[[str, float], tuple[bool, str, str]] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """
    Types text inside the last non-Mayra active desktop app.
    Flow:
      1) If the frontmost window is Myraa/Mayra's own overlay (or target_app is specified),
         restore focus to the last non-Mayra frontmost app instead of typing into the overlay.
      2) Always stage `text` in the macOS clipboard via `pbcopy` (preserving Hinglish/Hindi/emojis).
      3) Try System Events paste (Cmd+V) only if allowed / not returning error 1002.
      4) On error 1002, KEEP the text in the macOS clipboard (do NOT restore old clipboard)
         and return `status="copied_manual_paste"` with `hudMessage="Copied — press Cmd+V"`.
    """
    if not isinstance(text, str) or text == "":
        return {
            "ok": False,
            "errorCode": "EMPTY_TEXT",
            "reason": "type_text_anywhere requires non-empty text.",
        }

    state_fn = state_provider or get_active_window_state
    focus_fn = focus_runner or focus_app
    before_state = state_fn()
    if not before_state.get("ok"):
        return before_state

    restored_from: str | None = None
    focus_restored = False

    if target_app:
        focus = focus_fn(target_app, timeout_s)
        if not focus.get("ok"):
            return focus
        before_state = state_fn()
        if not before_state.get("ok"):
            return before_state
        focus_restored = True
    elif is_mayra_overlay(before_state):
        overlay_label = str(before_state.get("appName") or before_state.get("windowTitle") or "Myraa")
        exclude_name = str(before_state.get("appName") or "")
        lookup = last_app_provider or (lambda ex: get_last_non_mayra_app(exclude_app=ex))
        prev_app = lookup(exclude_name)
        if prev_app:
            restore_target = prev_app.get("bundleId") or prev_app.get("appName") or ""
            if restore_target:
                focus_res = focus_fn(restore_target, min(timeout_s, 3.0))
                if focus_res.get("ok"):
                    restored_from = overlay_label
                    focus_restored = True
                    updated = state_fn()
                    if updated.get("ok"):
                        before_state = updated
        if not focus_restored:
            restored_from = overlay_label
    elif state_provider is None:
        record_last_non_mayra_app(before_state)

    active_app = str(before_state.get("appName") or "active app")

    # Safety check BEFORE pressing Enter on password / payment / send-message fields
    if press_enter and not confirmed:
        field_info = (focused_field_provider or get_focused_field_info)()
        safety = check_enter_safety(before_state, field_info, intent_hint)
        if not safety["safe"]:
            return {
                "ok": False,
                "status": "awaiting_confirmation",
                "errorCode": "CONFIRMATION_REQUIRED",
                "category": safety["category"],
                "appName": active_app,
                "reason": safety["reason"],
            }

    requested_method = (method or "clipboard_paste").strip().lower()
    is_short_ascii = (
        len(text) <= 80
        and all(32 <= ord(ch) < 127 for ch in text)
        and "\n" not in text
        and "\r" not in text
    )
    use_method = "keystroke" if (requested_method == "keystroke" and is_short_ascii) else "clipboard_paste"
    auto_switched = requested_method == "keystroke" and use_method == "clipboard_paste"

    run_script = script_runner or (lambda s, t: _run_osascript(s, timeout=t))
    clipboard_restored = False
    clipboard_staged = False
    error_1002 = False
    err = ""
    ok = False

    # 1. Save previous clipboard so we can restore it only if paste actually succeeds
    prev_clip_bytes: bytes | None = None
    try:
        prev_proc = clipboard_runner(["/usr/bin/pbpaste"], check=False, capture_output=True, timeout=2.0)
        if prev_proc.returncode == 0:
            prev_clip_bytes = (
                prev_proc.stdout
                if isinstance(prev_proc.stdout, bytes)
                else str(prev_proc.stdout or "").encode("utf-8")
            )
    except Exception:
        prev_clip_bytes = None

    # 2. Always stage UTF-8 text in the macOS clipboard via pbcopy first
    try:
        clipboard_runner(
            ["/usr/bin/pbcopy"],
            input=text.encode("utf-8"),
            check=True,
            timeout=3.0,
        )
        clipboard_staged = True
    except Exception as exc:
        return {
            "ok": False,
            "errorCode": "CLIPBOARD_STAGE_FAILED",
            "appName": active_app,
            "reason": f"Failed to copy text to macOS clipboard via pbcopy: {exc}",
        }

    # 3. Try System Events paste only if keystrokes are allowed and not returning 1002
    paste_allowed = True
    if keystroke_allowed_checker is not None:
        try:
            paste_allowed = bool(keystroke_allowed_checker())
        except Exception:
            paste_allowed = True

    if not paste_allowed:
        error_1002 = True
        ok = False
        err = "System Events is not allowed to send keystrokes. (1002)"
    else:
        if focus_restored:
            sleep_fn(0.14)
        # Prefer native CoreGraphics Cmd+V when running live (not mocked in unit tests)
        cg_pasted = False
        if script_runner is None and use_method == "clipboard_paste":
            if _cg_send_key_combo(["command down"], KEY_CODES["v"]):
                cg_pasted = True
                if press_enter:
                    sleep_fn(0.12)
                    _cg_send_key_combo([], KEY_CODES["return"])
        if cg_pasted:
            ok, err = True, ""
        elif use_method == "keystroke":
            escaped = _applescript_escape(text)
            enter_stmt = "\n  delay 0.06\n  key code 36" if press_enter else ""
            script = f'tell application "System Events"\n  keystroke "{escaped}"{enter_stmt}\nend tell'
            ok, _out, err = run_script(script, 6.0)
        else:
            enter_stmt = "\n  delay 0.1\n  key code 36" if press_enter else ""
            script = (
                'tell application "System Events"\n'
                '  keystroke "v" using {command down}'
                f"{enter_stmt}\n"
                "end tell"
            )
            ok, _out, err = run_script(script, 6.0)

        if not ok and is_error_1002(err):
            error_1002 = True

    # 4. On error 1002, KEEP the staged text in the clipboard and tell the HUD "Copied — press Cmd+V"
    if error_1002:
        return {
            "ok": True,
            "status": "copied_manual_paste",
            "errorCode": "KEYSTROKE_PERMISSION_1002",
            "action": "type_text_anywhere",
            "appName": active_app,
            "targetApp": active_app,
            "windowTitle": before_state.get("windowTitle"),
            "restoredFocusFrom": restored_from,
            "focusRestored": focus_restored,
            "methodUsed": "clipboard_only",
            "autoSwitchedToClipboard": auto_switched,
            "pasted": False,
            "clipboardStaged": clipboard_staged,
            "clipboardKept": True,
            "clipboardRestored": False,
            "hudMessage": "Copied — press Cmd+V",
            "length": len(text),
            "pressedEnter": False,
            "reason": err or "System Events is not allowed to send keystrokes. (1002)",
            "fallback": {
                "kind": "shortcut",
                "keys": ["cmd", "v"],
                "suggestion": "Copied — press Cmd+V (or enable Accessibility for osascript in System Settings → Privacy & Security → Accessibility).",
            },
        }

    # Paste succeeded (or non-1002 failure): short delay then restore previous clipboard
    if ok and restore_delay_s > 0:
        sleep_fn(restore_delay_s)
    if ok and prev_clip_bytes is not None:
        try:
            clipboard_runner(
                ["/usr/bin/pbcopy"],
                input=prev_clip_bytes,
                check=False,
                timeout=2.0,
            )
            clipboard_restored = True
        except Exception:
            clipboard_restored = False

    if not ok:
        # Non-1002 failure: keep staged text in clipboard too so user never loses it
        return {
            "ok": False,
            "errorCode": "TYPE_ANYWHERE_FAILED",
            "appName": active_app,
            "targetApp": active_app,
            "restoredFocusFrom": restored_from,
            "focusRestored": focus_restored,
            "methodUsed": use_method,
            "clipboardStaged": clipboard_staged,
            "clipboardKept": True,
            "clipboardRestored": False,
            "hudMessage": "Copied — press Cmd+V",
            "reason": err or f'Could not type into "{active_app}".',
            "fallback": {
                "kind": "shortcut",
                "keys": ["cmd", "v"],
                "suggestion": "Text is still in your clipboard — press Cmd+V to paste manually.",
            },
        }

    after_state = state_fn()
    return {
        "ok": True,
        "status": "pasted",
        "action": "type_text_anywhere",
        "appName": active_app,
        "targetApp": active_app,
        "windowTitle": before_state.get("windowTitle"),
        "restoredFocusFrom": restored_from,
        "focusRestored": focus_restored,
        "methodUsed": use_method,
        "autoSwitchedToClipboard": auto_switched,
        "pasted": True,
        "clipboardStaged": clipboard_staged,
        "clipboardKept": False,
        "clipboardRestored": clipboard_restored,
        "length": len(text),
        "pressedEnter": press_enter,
        "stateChanged": after_state.get("windowTitle") != before_state.get("windowTitle"),
    }


def search_in_active_app(
    query: str,
    target: str = "auto",
    *,
    confirmed: bool = False,
    timeout_s: float = 4.5,
    state_provider: Callable[[], dict[str, Any]] | None = None,
    focused_field_provider: Callable[[], dict[str, str]] | None = None,
    clipboard_runner: Any = subprocess.run,
    script_runner: Callable[[str, float], tuple[bool, str, str]] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """
    Focuses the active app's search bar using Cmd+F (or Cmd+L for browser address bar,
    Cmd+Space for Spotlight), then invokes `type_text_anywhere(query, press_enter=True)`.
    Never opens a new browser tab unless requested.
    """
    cleaned = (query or "").strip()
    if not cleaned:
        return {
            "ok": False,
            "errorCode": "EMPTY_QUERY",
            "reason": "search_in_active_app requires a non-empty query.",
        }

    state_fn = state_provider or get_active_window_state
    active = state_fn()
    if not active.get("ok"):
        return active

    app_name = str(active.get("appName") or "")
    app_lower = app_name.lower()
    is_browser = any(b in app_lower for b in BROWSER_APP_NAMES)
    target_key = (target or "auto").strip().lower()

    if target_key == "spotlight":
        shortcut_label = "Cmd+Space"
        shortcut_script = 'tell application "System Events" to key code 49 using {command down}'
    elif target_key in ("address_bar", "address", "url") or (
        target_key == "auto"
        and is_browser
        and (cleaned.startswith(("http://", "https://")) or (" " not in cleaned and "." in cleaned))
    ):
        shortcut_label = "Cmd+L"
        shortcut_script = 'tell application "System Events" to keystroke "l" using {command down}'
    else:
        shortcut_label = "Cmd+F"
        shortcut_script = 'tell application "System Events" to keystroke "f" using {command down}'

    run_script = script_runner or (lambda s, t: _run_osascript(s, timeout=t))
    ok, _out, err = run_script(shortcut_script, 4.0)
    if not ok:
        return {
            "ok": False,
            "errorCode": "SEARCH_SHORTCUT_FAILED",
            "appName": app_name,
            "shortcut": shortcut_label,
            "reason": err or f"Failed to press {shortcut_label} in {app_name}.",
        }

    sleep_fn(0.16)
    typed = type_text_anywhere(
        cleaned,
        method="clipboard_paste",
        press_enter=True,
        confirmed=confirmed,
        intent_hint=f"search in {app_name} via {shortcut_label}",
        state_provider=state_fn,
        focused_field_provider=focused_field_provider,
        clipboard_runner=clipboard_runner,
        script_runner=run_script,
        sleep_fn=sleep_fn,
    )
    if not typed.get("ok"):
        typed["shortcut"] = shortcut_label
        return typed

    return {
        **typed,
        "action": "search_in_active_app",
        "query": cleaned,
        "shortcut": shortcut_label,
        "target": target_key,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa macOS UI Automation CLI.")
    parser.add_argument("action", choices=(
        "active-window",
        "last-app",
        "wait-focus",
        "focus-app",
        "hotkey",
        "type-text",
        "type-anywhere",
        "search-active",
        "click-element",
        "move-mouse",
        "scroll-screen",
        "switch-tab",
        "menu-action",
        "inspect-ui",
        "classify",
    ))
    parser.add_argument("--payload", default="{}", help="JSON payload for the action")
    args = parser.parse_args()

    try:
        payload = json.loads(args.payload or "{}")
    except json.JSONDecodeError as exc:
        print(json.dumps({"ok": False, "error": f"Invalid JSON payload: {exc}"}))
        return 1

    if args.action == "active-window":
        res = get_active_window_state()
    elif args.action == "last-app":
        prev = get_last_non_mayra_app(exclude_app=str(payload.get("exclude_app", "")))
        res = {"ok": bool(prev), "app": prev}
    elif args.action == "wait-focus":
        res = wait_for_focus(
            str(payload.get("target", "")),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "focus-app":
        res = focus_app(
            str(payload.get("target", "")),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "hotkey":
        res = hotkey(
            payload.get("keys", []),
            target_app=payload.get("target_app"),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "type-text":
        res = type_text(
            str(payload.get("text", "")),
            target_app=payload.get("target_app"),
            press_enter=bool(payload.get("press_enter", False)),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "type-anywhere":
        res = type_text_anywhere(
            str(payload.get("text", "")),
            method=str(payload.get("method", "clipboard_paste")),
            press_enter=bool(payload.get("press_enter", False)),
            target_app=payload.get("target_app"),
            confirmed=bool(payload.get("confirmed", False)),
            intent_hint=str(payload.get("intent_hint", "")),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "search-active":
        res = search_in_active_app(
            str(payload.get("query", "")),
            target=str(payload.get("target", "auto")),
            confirmed=bool(payload.get("confirmed", False)),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "click-element":
        res = click_element(
            str(payload.get("label", "")),
            role=payload.get("role"),
            target_app=payload.get("target_app"),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "move-mouse":
        res = move_mouse(
            payload.get("x"),
            payload.get("y"),
            relative=bool(payload.get("relative", False)),
            anchor=payload.get("anchor"),
            click=bool(payload.get("click", False)),
            button=str(payload.get("button", "left")),
            double_click=bool(payload.get("double_click", False)),
        )
    elif args.action == "scroll-screen":
        res = scroll_screen(
            dy=int(payload.get("dy", -300)),
            dx=int(payload.get("dx", 0)),
        )
    elif args.action == "switch-tab":
        res = switch_tab(
            direction=str(payload.get("direction", "next")),
            target_app=payload.get("target_app"),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "menu-action":
        res = menu_action(
            payload.get("menu_path", []),
            target_app=payload.get("target_app"),
            timeout_s=float(payload.get("timeout_s", 4.5)),
        )
    elif args.action == "inspect-ui":
        res = inspect_ui(
            target_app=payload.get("target_app"),
            include_screenshot=bool(payload.get("include_screenshot", False)),
            max_elements=int(payload.get("max_elements", 28)),
        )
    elif args.action == "classify":
        res = classify_action_safety(
            str(payload.get("action", "")),
            payload.get("params") if isinstance(payload.get("params"), dict) else {},
        )
        res["ok"] = True
    else:
        res = {"ok": False, "error": f"Unknown action: {args.action}"}

    print(json.dumps(res, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
