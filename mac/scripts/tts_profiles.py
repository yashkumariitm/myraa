#!/usr/bin/env python3
"""
TTS Voice Profiles & One-Time Calibration Persistence for Myraa.

Presets:
  - calibration: Calm, slow voice (rate ~0.82, slightly lower pitch, gentle galaxy core pulse).
  - normal: Standard pace voice for replies, tool confirmations, and live captions.

Config persistence:
  - Stores {"calibrated": true|false} atomically in ~/.mayra/config.json.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Callable

DEFAULT_CONFIG_PATH = Path.home() / ".mayra" / "config.json"


@dataclass(frozen=True)
class TtsVoiceProfile:
    name: str
    rate: float
    wpm: int
    pitch: float
    pulse: str
    style_hint: str
    fallback_profile: str = "normal"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


TTS_PROFILES: dict[str, TtsVoiceProfile] = {
    "calibration": TtsVoiceProfile(
        name="calibration",
        rate=0.82,
        wpm=144,
        pitch=-0.12,
        pulse="gentle",
        style_hint="Speak calmly, slowly (around 0.82x pace), with a slightly lower warm tone and gentle pauses.",
        fallback_profile="normal",
    ),
    "normal": TtsVoiceProfile(
        name="normal",
        rate=1.0,
        wpm=175,
        pitch=0.0,
        pulse="active",
        style_hint="Crisp, loyal, witty tone addressing the user as Boss.",
        fallback_profile="normal",
    ),
    "gf": TtsVoiceProfile(
        name="gf",
        rate=0.96,
        wpm=166,
        pitch=-0.04,
        pulse="active",
        style_hint="Warm, playful, affectionate girlfriend tone.",
        fallback_profile="normal",
    ),
}


def get_voice_profile(name: str | None = "normal") -> TtsVoiceProfile:
    key = (name or "normal").strip().lower()
    return TTS_PROFILES.get(key, TTS_PROFILES["normal"])


def list_voice_profiles() -> dict[str, dict[str, Any]]:
    return {k: v.to_dict() for k, v in TTS_PROFILES.items()}


def load_config(config_path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    if not config_path.exists():
        return {"calibrated": False}
    try:
        data = json.loads(config_path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data.setdefault("calibrated", False)
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return {"calibrated": False}


def save_config(patch: dict[str, Any], config_path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    current = load_config(config_path)
    merged = {**current, **patch, "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    config_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = config_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(merged, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(config_path)
    return merged


def is_calibrated(config_path: Path = DEFAULT_CONFIG_PATH) -> bool:
    return bool(load_config(config_path).get("calibrated", False))


def set_calibrated(value: bool, config_path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any]:
    return save_config({"calibrated": bool(value)}, config_path=config_path)


def synthesize_with_profile_fallback(
    text: str,
    *,
    profile_name: str = "normal",
    synthesizer: Callable[[str, TtsVoiceProfile], dict[str, Any]],
) -> dict[str, Any]:
    """
    Calls `synthesizer(text, profile)`.
    If a non-normal profile (e.g., calibration rate/pitch override) is rejected or fails,
    safely falls back to the `normal` profile, and if that also fails, degrades cleanly
    to live captions without crashing the voice loop.
    """
    requested = get_voice_profile(profile_name)
    try:
        res = synthesizer(text, requested)
        if res.get("ok"):
            return {
                **res,
                "profileRequested": requested.name,
                "profileUsed": requested.name,
                "rate": requested.rate,
                "pitch": requested.pitch,
                "pulse": requested.pulse,
                "fallbackUsed": False,
            }
        first_err = str(res.get("error") or "TTS synthesis rejected overrides.")
    except Exception as exc:
        first_err = str(exc)

    if requested.name != "normal":
        normal = TTS_PROFILES["normal"]
        try:
            fb = synthesizer(text, normal)
            if fb.get("ok"):
                return {
                    **fb,
                    "profileRequested": requested.name,
                    "profileUsed": normal.name,
                    "rate": normal.rate,
                    "pitch": normal.pitch,
                    "pulse": requested.pulse,
                    "fallbackUsed": True,
                    "fallbackReason": first_err,
                }
            second_err = str(fb.get("error") or first_err)
        except Exception as exc2:
            second_err = str(exc2)
    else:
        second_err = first_err

    return {
        "ok": False,
        "fallbackToCaptions": True,
        "text": text,
        "profileRequested": requested.name,
        "profileUsed": "normal",
        "rate": TTS_PROFILES["normal"].rate,
        "pitch": TTS_PROFILES["normal"].pitch,
        "pulse": requested.pulse,
        "fallbackUsed": True,
        "error": second_err,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa TTS Voice Profiles & Calibration Config CLI.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("profiles")
    sub.add_parser("config")

    set_cal = sub.add_parser("set-calibrated")
    set_cal.add_argument("--value", required=True, choices=("true", "false"))

    args = parser.parse_args()
    if args.command == "profiles":
        print(json.dumps({"ok": True, "profiles": list_voice_profiles()}, indent=2))
        return 0
    if args.command == "config":
        cfg = load_config()
        print(json.dumps({"ok": True, "calibrated": bool(cfg.get("calibrated")), "config": cfg, "profiles": list_voice_profiles()}, indent=2))
        return 0
    cfg = set_calibrated(args.value == "true")
    print(json.dumps({"ok": True, "calibrated": bool(cfg.get("calibrated")), "config": cfg}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
