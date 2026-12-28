#!/usr/bin/env python3
"""
Centralized single-channel voice bus (`MayraVoiceBus`) for the Python sidecar.

Mirrors `src/core/MayraVoiceBus.ts`:
  - Guarantees ONLY ONE utterance / alert / countdown plays at a time.
  - Cancels any active `/usr/bin/say` subprocess before starting a new utterance.
  - Enforces the 2-mode system (`normal` | `gf`) with pet-name leak sanitization
    whenever mode is `normal` or `focus_lock` is active.
  - Uses `tts_profiles.synthesize_with_profile_fallback` so rate/pitch override
    errors degrade safely to normal voice or captions.
  - Zero System Events keystrokes (never triggers macOS error 1002).
"""

from __future__ import annotations

import re
import subprocess
import threading
import time
import uuid
from typing import Any, Callable

try:
    from tts_profiles import TtsVoiceProfile, get_voice_profile, synthesize_with_profile_fallback
except ImportError:
    from scripts.tts_profiles import TtsVoiceProfile, get_voice_profile, synthesize_with_profile_fallback

PET_NAME_LEAK_RE = re.compile(
    r"\b(meri\s+jaan|baby|babe|jaan|jaanu|shona|sona|sweetheart|darling|honey|cutie|pyaare|love)\b"
    r"|(?:\b|\s|^)(जानू|जान|बेबी|शोना|डार्लिंग|स्वीटहार्ट)(?=\s|$|[,.!?।])",
    re.IGNORECASE,
)

SayRunner = Callable[[list[str]], subprocess.Popen[bytes]]


def sanitize_normal_mode_text(text: str) -> str:
    """Blocks romantic pet-name leaks in Normal / Boss mode."""
    if not text:
        return text
    replaced = PET_NAME_LEAK_RE.sub(
        lambda m: (m.group(0)[: len(m.group(0)) - len(m.group(0).lstrip())] + "Boss"),
        text,
    )
    return re.sub(r"\bBoss(?:\s+Boss)+\b", "Boss", replaced, flags=re.IGNORECASE).strip()


def _default_say_runner(cmd: list[str]) -> subprocess.Popen[bytes]:
    return subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


class MayraVoiceBus:
    """Thread-safe single-voice-channel controller for TTS, alerts, and countdowns."""

    def __init__(self, say_runner: SayRunner | None = None) -> None:
        self._lock = threading.Lock()
        self._active_owner: str | None = None
        self._active_utterance_id: str | None = None
        self._active_proc: subprocess.Popen[bytes] | None = None
        self._say_runner = say_runner or _default_say_runner
        self._counter = 0

    def _terminate_proc_locked(self) -> None:
        proc = self._active_proc
        self._active_proc = None
        if proc is None:
            return
        if proc.poll() is None:
            try:
                proc.terminate()
                try:
                    proc.wait(timeout=0.4)
                except subprocess.TimeoutExpired:
                    proc.kill()
            except OSError:
                pass

    def get_active(self) -> dict[str, str] | None:
        with self._lock:
            if not self._active_owner or not self._active_utterance_id:
                return None
            return {
                "owner": self._active_owner,
                "utterance_id": self._active_utterance_id,
            }

    def is_active(self, owner: str, utterance_id: str) -> bool:
        with self._lock:
            return self._active_owner == owner and self._active_utterance_id == utterance_id

    def stop(self, utterance_id: str | None = None) -> dict[str, Any]:
        with self._lock:
            if utterance_id and self._active_utterance_id and self._active_utterance_id != utterance_id:
                return {"ok": True, "stopped": False, "reason": "utterance_mismatch"}
            prev = self._active_utterance_id
            self._active_owner = None
            self._active_utterance_id = None
            self._terminate_proc_locked()
            return {"ok": True, "stopped": prev is not None, "previous_utterance_id": prev}

    def speak(
        self,
        text: str,
        *,
        owner: str = "narrator",
        profile_name: str = "normal",
        mode: str = "normal",
        focus_locked: bool = False,
        utterance_id: str | None = None,
        wait: bool = False,
        dry_run: bool = False,
    ) -> dict[str, Any]:
        cleaned = (text or "").strip()
        if not cleaned:
            return {"ok": False, "error": "Empty text cannot be spoken."}

        effective_mode = "normal" if focus_locked else ("gf" if mode == "gf" else "normal")
        if effective_mode == "normal":
            cleaned = sanitize_normal_mode_text(cleaned)

        resolved_profile = "calibration" if profile_name == "calibration" else effective_mode

        with self._lock:
            self._counter += 1
            utt_id = (utterance_id or "").strip() or f"utt_{owner}_{self._counter}_{uuid.uuid4().hex[:6]}"
            self._terminate_proc_locked()
            self._active_owner = owner
            self._active_utterance_id = utt_id

        def _synth(speech_text: str, prof: TtsVoiceProfile) -> dict[str, Any]:
            if dry_run:
                return {
                    "ok": True,
                    "dryRun": True,
                    "utterance_id": utt_id,
                    "owner": owner,
                    "text": speech_text,
                    "cmd": ["/usr/bin/say", "-r", str(prof.wpm), speech_text],
                }
            # Ensure this utterance still owns the bus before spawning OS TTS
            if not self.is_active(owner, utt_id):
                return {"ok": False, "error": "Superseded by a newer utterance."}
            cmd = ["/usr/bin/say", "-r", str(prof.wpm), speech_text]
            try:
                proc = self._say_runner(cmd)
            except OSError as exc:
                return {"ok": False, "error": str(exc)}
            with self._lock:
                if self._active_utterance_id != utt_id:
                    if proc.poll() is None:
                        try:
                            proc.terminate()
                        except OSError:
                            pass
                    return {"ok": False, "error": "Superseded during launch."}
                self._active_proc = proc
            if wait:
                try:
                    proc.wait(timeout=45)
                except subprocess.TimeoutExpired:
                    self.stop(utt_id)
                finally:
                    with self._lock:
                        if self._active_utterance_id == utt_id:
                            self._active_owner = None
                            self._active_utterance_id = None
                            self._active_proc = None
            return {
                "ok": True,
                "utterance_id": utt_id,
                "owner": owner,
                "pid": getattr(proc, "pid", None),
                "text": speech_text,
                "startedAt": time.time(),
            }

        res = synthesize_with_profile_fallback(
            cleaned,
            profile_name=resolved_profile,
            synthesizer=_synth,
        )
        res["effective_mode"] = effective_mode
        res["focus_lock_enforced"] = bool(focus_locked)
        res["voice_bus"] = "MayraVoiceBus"
        return res


_singleton_bus = MayraVoiceBus()


def get_voice_bus() -> MayraVoiceBus:
    return _singleton_bus


__all__ = [
    "MayraVoiceBus",
    "PET_NAME_LEAK_RE",
    "get_voice_bus",
    "sanitize_normal_mode_text",
]
