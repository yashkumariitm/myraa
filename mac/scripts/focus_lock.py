#!/usr/bin/env python3
"""
Hard time-based Focus Mode Lock (`focus_lock.py`) for Myraa.

Stores `focus_enabled` and `locked_until` (ISO-8601 timestamp) in `~/.mayra/focus_config.json`.
Blocks early disable from voice, WebSocket/HTTP, and HUD toggles while `now < locked_until`.
Emergency escape requires explicit CLI or file override containing `CONFIRM_EMERGENCY_UNLOCK`,
logged to `~/.mayra/focus_audit.log`.

Zero System Events keystrokes — never triggers macOS error 1002.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

DEFAULT_CONFIG_PATH = Path.home() / ".mayra" / "focus_config.json"
DEFAULT_AUDIT_LOG_PATH = Path.home() / ".mayra" / "focus_audit.log"
DEFAULT_OVERRIDE_FILE = Path.home() / ".mayra" / "EMERGENCY_UNLOCK"
OVERRIDE_TOKEN = "CONFIRM_EMERGENCY_UNLOCK"


def _now_local() -> dt.datetime:
    return dt.datetime.now().astimezone()


def _read_config(config_path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    if not config_path.exists():
        return {"enabled": False, "focus_enabled": False, "locked_until": None}
    try:
        data = json.loads(config_path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return {"enabled": False, "focus_enabled": False, "locked_until": None}


def _write_config(config: dict[str, Any], config_path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    config_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = config_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(config, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(config_path)
    return config


def append_audit_log(event_type: str, detail: dict[str, Any], audit_path: Path = DEFAULT_AUDIT_LOG_PATH) -> None:
    record = {
        "ts": _now_local().isoformat(),
        "event": event_type,
        **detail,
    }
    try:
        audit_path.parent.mkdir(parents=True, exist_ok=True)
        with audit_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    except OSError:
        pass


def format_remaining(seconds: int) -> str:
    s = max(0, int(seconds))
    h, rem = divmod(s, 3600)
    m, sec = divmod(rem, 60)
    parts: list[str] = []
    if h > 0:
        parts.append(f"{h}h")
    if m > 0:
        parts.append(f"{m}m")
    if not parts or (h == 0 and m < 2 and sec > 0):
        parts.append(f"{sec}s")
    return " ".join(parts)


def parse_lock_until(expression: str, now: dt.datetime | None = None) -> dt.datetime:
    """
    Parses ISO timestamps, durations ("2 ghante ke liye", "90 min", "1h 30m"),
    or clock times ("10:30 baje tak", "22:30", "11 pm tak").
    """
    base = (now or _now_local())
    if base.tzinfo is None:
        base = base.astimezone()
    raw = (expression or "").strip()
    if not raw:
        raise ValueError("Specify a lock duration or end time (e.g. '2 hours' or '10:30 pm').")

    # 1. Direct ISO-8601 timestamp
    try:
        iso = raw.replace("Z", "+00:00")
        if "T" in iso:
            parsed_dt = dt.datetime.fromisoformat(iso)
            if parsed_dt.tzinfo is None:
                parsed_dt = parsed_dt.replace(tzinfo=base.tzinfo)
            if parsed_dt <= base:
                raise ValueError("Lock end time must be in the future.")
            return parsed_dt
    except ValueError as exc:
        if "future" in str(exc):
            raise

    low = raw.lower()

    # 2. Relative duration ("2 ghante", "1.5 hours", "45 min", "1h 30m")
    hours = 0.0
    mins = 0.0
    m_hr = re.search(r"(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|ghanta|ghante)\b", low)
    m_min = re.search(r"(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|minat)\b", low)
    if m_hr or m_min:
        if m_hr:
            hours = float(m_hr.group(1))
        if m_min:
            mins = float(m_min.group(1))
        total_sec = int(round(hours * 3600 + mins * 60))
        if total_sec < 60:
            raise ValueError("Minimum focus lock duration is 1 minute.")
        if total_sec > 24 * 3600:
            raise ValueError("Maximum single focus lock duration is 24 hours.")
        return base + dt.timedelta(seconds=total_sec)

    # 3. Clock time ("10:30 baje tak", "10:30 pm", "22:30", "11 baje")
    m_clk = re.search(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b", low)
    if m_clk:
        hh = int(m_clk.group(1))
        mm = int(m_clk.group(2) or "0")
        mer = m_clk.group(3)
        if not (0 <= mm <= 59):
            raise ValueError("Invalid minutes in lock time.")
        if mer == "pm" and hh < 12:
            hh += 12
        elif mer == "am" and hh == 12:
            hh = 0
        if not (0 <= hh <= 23):
            raise ValueError("Invalid hour in lock time.")
        target = base.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if target <= base:
            # If no explicit am/pm and 12h clock time would be past, pick next matching future time
            if mer is None and hh < 12 and target + dt.timedelta(hours=12) > base:
                target = target + dt.timedelta(hours=12)
            else:
                target = target + dt.timedelta(days=1)
        return target

    raise ValueError(f'Could not parse lock time "{raw}". Try "2 hours", "90 min", or "10:30 pm".')


def get_lock_status(
    *,
    config_path: Path = DEFAULT_CONFIG_PATH,
    override_file: Path = DEFAULT_OVERRIDE_FILE,
    audit_path: Path = DEFAULT_AUDIT_LOG_PATH,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    cur = now or _now_local()
    if cur.tzinfo is None:
        cur = cur.astimezone()

    # Check explicit file-drop emergency override
    if override_file.exists():
        try:
            content = override_file.read_text(encoding="utf-8").strip()
            if OVERRIDE_TOKEN in content:
                override_file.unlink(missing_ok=True)
                cfg = _read_config(config_path)
                prev_until = cfg.get("locked_until")
                cfg["locked_until"] = None
                cfg["focus_enabled"] = False
                cfg["enabled"] = False
                _write_config(cfg, config_path)
                append_audit_log(
                    "emergency_unlock_file",
                    {"previous_locked_until": prev_until, "token_verified": True},
                    audit_path=audit_path,
                )
        except OSError:
            pass

    cfg = _read_config(config_path)
    raw_until = cfg.get("locked_until")
    locked = False
    remaining_s = 0
    locked_until_iso: str | None = None

    if isinstance(raw_until, str) and raw_until.strip():
        try:
            until_dt = dt.datetime.fromisoformat(raw_until.replace("Z", "+00:00"))
            if until_dt.tzinfo is None:
                until_dt = until_dt.replace(tzinfo=cur.tzinfo)
            diff = int((until_dt - cur).total_seconds())
            if diff > 0:
                locked = True
                remaining_s = diff
                locked_until_iso = until_dt.isoformat()
            else:
                # Expired lock -> clear stale locked_until cleanly
                cfg["locked_until"] = None
                _write_config(cfg, config_path)
        except ValueError:
            pass

    return {
        "locked": locked,
        "focus_enabled": bool(cfg.get("focus_enabled", cfg.get("enabled", False)) or locked),
        "locked_until": locked_until_iso,
        "remaining_seconds": remaining_s,
        "remaining_human": format_remaining(remaining_s) if locked else None,
        "configPath": str(config_path),
        "auditLogPath": str(audit_path),
    }


def lock_focus(
    expression: str,
    *,
    source: str = "voice",
    config_path: Path = DEFAULT_CONFIG_PATH,
    audit_path: Path = DEFAULT_AUDIT_LOG_PATH,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    cur = now or _now_local()
    if cur.tzinfo is None:
        cur = cur.astimezone()
    until_dt = parse_lock_until(expression, now=cur)
    cfg = _read_config(config_path)
    cfg["focus_enabled"] = True
    cfg["enabled"] = True
    cfg["locked_until"] = until_dt.isoformat()
    _write_config(cfg, config_path)

    rem_s = max(1, int((until_dt - cur).total_seconds()))
    rem_human = format_remaining(rem_s)
    end_clock = until_dt.strftime("%I:%M %p").lstrip("0")
    append_audit_log(
        "focus_locked",
        {"source": source, "expression": expression, "locked_until": until_dt.isoformat(), "remaining_seconds": rem_s},
        audit_path=audit_path,
    )
    return {
        "ok": True,
        "locked": True,
        "focus_enabled": True,
        "locked_until": until_dt.isoformat(),
        "remaining_seconds": rem_s,
        "remaining_human": rem_human,
        "end_clock": end_clock,
        "hudBadge": "LOCKED",
        "speechText": f"Focus Mode locked until {end_clock} ({rem_human}). Early disable is blocked.",
    }


def emergency_override_unlock(
    confirm_token: str,
    *,
    reason: str = "urgent override",
    method: str = "cli",
    config_path: Path = DEFAULT_CONFIG_PATH,
    audit_path: Path = DEFAULT_AUDIT_LOG_PATH,
) -> dict[str, Any]:
    if (confirm_token or "").strip() != OVERRIDE_TOKEN:
        append_audit_log(
            "emergency_unlock_rejected",
            {"method": method, "reason": "invalid_token"},
            audit_path=audit_path,
        )
        return {
            "ok": False,
            "errorCode": "INVALID_OVERRIDE_TOKEN",
            "error": f'Explicit confirmation token "{OVERRIDE_TOKEN}" is required.',
        }

    cfg = _read_config(config_path)
    prev_until = cfg.get("locked_until")
    cfg["locked_until"] = None
    cfg["focus_enabled"] = False
    cfg["enabled"] = False
    _write_config(cfg, config_path)
    append_audit_log(
        "emergency_unlock_override",
        {"method": method, "reason": reason.strip()[:200], "previous_locked_until": prev_until},
        audit_path=audit_path,
    )
    return {
        "ok": True,
        "locked": False,
        "focus_enabled": False,
        "locked_until": None,
        "previous_locked_until": prev_until,
        "auditLogPath": str(audit_path),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa Hard Time-Based Focus Lock CLI.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status")

    lk = sub.add_parser("lock")
    lk.add_argument("--until", required=True, help='Duration or time (e.g. "2 hours", "10:30 baje tak", ISO).')
    lk.add_argument("--source", default="cli")

    ul = sub.add_parser("unlock")
    ul.add_argument("--confirm", required=True, help=f"Must be {OVERRIDE_TOKEN}")
    ul.add_argument("--reason", default="urgent cli override")

    args = parser.parse_args()
    if args.command == "status":
        print(json.dumps({"ok": True, **get_lock_status()}, indent=2))
        return 0
    if args.command == "lock":
        try:
            res = lock_focus(args.until, source=args.source)
            print(json.dumps(res, indent=2))
            return 0
        except ValueError as exc:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
            return 1
    res = emergency_override_unlock(args.confirm, reason=args.reason, method="cli")
    print(json.dumps(res, indent=2))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
