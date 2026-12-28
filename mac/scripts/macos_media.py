#!/usr/bin/env python3
"""
Myraa macOS Web Search & Music Playback Tools.

Safe, shell=False macOS launchers:
  - web_search(query, engine="google"|"youtube"|"github"):
      URL-encodes query with urllib.parse.quote_plus and opens via subprocess.run(["open", url]).
  - play_song(query, platform="youtube"|"spotify"|"apple_music", action="play"):
      - YouTube: resolves top playable video via `yt-dlp ytsearch1:<query>` (with HTML fallback),
        opens direct `https://www.youtube.com/watch?v=<id>&autoplay=1`, detects browser autoplay
        blocks, logs exact yt-dlp timeout / autoplay errors, and falls back to Music/Spotify
        via AppleScript if needed.
      - Spotify: resolves top direct `spotify:track:<id>` URI (via Spotify open search scrape)
        and plays directly via AppleScript (`play track "spotify:track:<id>"`), plus playback
        controls (`play`, `pause`, `resume`, `toggle`, `next`, `previous`).
      - Apple Music: plays matching local library track via AppleScript, or resolves top direct
        Apple Music song URL via iTunes Search API (never stopping at bare search results),
        plus playback controls via AppleScript.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any, Callable

SEARCH_ENGINE_URLS: dict[str, str] = {
    "google": "https://www.google.com/search?q={q}",
    "youtube": "https://www.youtube.com/results?search_query={q}",
    "github": "https://github.com/search?q={q}",
}

ENGINE_ALIASES: dict[str, str] = {
    "google": "google",
    "g": "google",
    "web": "google",
    "youtube": "youtube",
    "yt": "youtube",
    "github": "github",
    "gh": "github",
}

PLATFORM_ALIASES: dict[str, str] = {
    "youtube": "youtube",
    "yt": "youtube",
    "youtube music": "youtube",
    "spotify": "spotify",
    "apple_music": "apple_music",
    "apple music": "apple_music",
    "applemusic": "apple_music",
    "music": "apple_music",
}

PLAYBACK_ACTIONS: dict[str, str] = {
    "play": "play",
    "resume": "play",
    "pause": "pause",
    "stop": "pause",
    "toggle": "playpause",
    "playpause": "playpause",
    "next": "next track",
    "skip": "next track",
    "next_track": "next track",
    "previous": "previous track",
    "prev": "previous track",
    "previous_track": "previous track",
}

YOUTUBE_VIDEO_ID_RE = re.compile(r'"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"')
YOUTUBE_VIDEO_RENDERER_RE = re.compile(r'"videoRenderer"\s*:\s*\{\s*"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"')
SPOTIFY_TRACK_ID_RE = re.compile(r"(?:spotify:track:|open\.spotify\.com/track/|/track/)([A-Za-z0-9]{22})")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")

DEFAULT_HTTP_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9,hi;q=0.8",
}


def _applescript_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"', '\\"').replace("\r", " ").replace("\n", " ")


def _find_yt_dlp_bin() -> str | None:
    candidates = [
        Path(__file__).resolve().parent.parent / ".venv" / "bin" / "yt-dlp",
        Path.home() / ".local" / "bin" / "yt-dlp",
        Path("/opt/homebrew/bin/yt-dlp"),
        Path("/usr/local/bin/yt-dlp"),
    ]
    for cand in candidates:
        if cand.exists():
            return str(cand)
    return shutil.which("yt-dlp")


def build_search_url(query: str, engine: str = "google") -> tuple[str, str]:
    """Builds a properly URL-encoded search URL using urllib.parse.quote_plus."""
    cleaned = query.strip()
    if not cleaned:
        raise ValueError("Search query cannot be empty.")
    if CONTROL_RE.search(cleaned):
        raise ValueError("Search query contains invalid control characters.")

    eng_key = ENGINE_ALIASES.get((engine or "google").strip().lower())
    if not eng_key or eng_key not in SEARCH_ENGINE_URLS:
        raise ValueError(
            f'Unsupported search engine "{engine}". Supported engines: google, youtube, github.'
        )

    encoded = urllib.parse.quote_plus(cleaned)
    return SEARCH_ENGINE_URLS[eng_key].format(q=encoded), eng_key


def find_youtube_app(home_dir: Path | None = None) -> str | None:
    """Finds an installed YouTube desktop app / PWA on macOS (e.g. Brave/Chrome YouTube.app)."""
    home = home_dir or Path.home()
    candidates = [
        home / "Applications" / "Brave Browser Apps.localized" / "YouTube.app",
        home / "Applications" / "Chrome Apps.localized" / "YouTube.app",
        home / "Applications" / "YouTube.app",
        Path("/Applications/YouTube.app"),
        home / "Applications" / "Brave Browser Apps.localized" / "YouTube Music.app",
        home / "Applications" / "Chrome Apps.localized" / "YouTube Music.app",
        Path("/Applications/YouTube Music.app"),
    ]
    for cand in candidates:
        if cand.exists():
            return str(cand)
    return None


def _open_in_standalone_youtube_app(
    url: str,
    *,
    runner: Any = subprocess.run,
) -> tuple[bool, str]:
    """
    Opens a YouTube watch URL in a standalone borderless app window (Brave `--app=<url>`)
    instead of passing URLs to `open -a YouTube.app` (which forwards to Chrome/default browser
    via macOS LaunchServices on PWA wrappers).
    """
    brave_bin = Path("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser")
    if brave_bin.exists():
        try:
            subprocess.Popen(
                [str(brave_bin), f"--app={url}"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            return True, "macos_app:Brave_YouTube_PWA"
        except OSError:
            pass

    # Fallback: launch the installed YouTube.app directly ONLY if no watch query needs forwarding
    yt_app = find_youtube_app()
    if yt_app:
        try:
            runner(["open", "-a", yt_app], check=True, capture_output=True, text=True, timeout=6.0)
            return True, f"macos_app:{Path(yt_app).name}"
        except (subprocess.SubprocessError, OSError):
            pass

    return False, "failed"


def _open_url_safely(
    url: str,
    *,
    platform: str | None = None,
    prefer_app: str | None = None,
    runner: Any = subprocess.run,
    browser_opener: Any = webbrowser.open,
) -> tuple[bool, str]:
    """Launches a URL directly via subprocess.run(['open', ...]) without shell=True."""
    active_os = platform if platform is not None else sys.platform
    if active_os == "darwin":
        if prefer_app == "youtube_standalone":
            if runner is subprocess.run:
                ok_yt, via_yt = _open_in_standalone_youtube_app(url, runner=runner)
                if ok_yt:
                    return True, via_yt
        elif prefer_app:
            try:
                runner(["open", "-a", prefer_app, url], check=True, capture_output=True, text=True, timeout=6.0)
                return True, f"macos_app:{Path(prefer_app).name}"
            except (subprocess.SubprocessError, OSError):
                pass
        try:
            runner(["open", url], check=True, capture_output=True, text=True, timeout=6.0)
            return True, "macos_open"
        except (subprocess.SubprocessError, OSError):
            if browser_opener(url):
                return True, "webbrowser_fallback"
            return False, "failed"

    if browser_opener(url):
        return True, "webbrowser_fallback"
    return False, "failed"


def _run_applescript(
    script: str,
    *,
    runner: Any = subprocess.run,
    timeout: float = 5.0,
) -> tuple[bool, str, str]:
    try:
        proc = runner(
            ["/usr/bin/osascript", "-e", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return proc.returncode == 0, (proc.stdout or "").strip(), (proc.stderr or "").strip()
    except subprocess.TimeoutExpired as exc:
        return False, "", f"AppleScript timed out after {exc.timeout}s."
    except (subprocess.SubprocessError, OSError) as exc:
        return False, "", str(exc)


def web_search(
    query: str,
    engine: str = "google",
    *,
    platform: str | None = None,
    runner: Any = subprocess.run,
    browser_opener: Any = webbrowser.open,
) -> dict[str, Any]:
    """URL-encodes query with quote_plus and opens Google, YouTube, or GitHub search."""
    try:
        url, resolved_engine = build_search_url(query, engine)
    except ValueError as exc:
        return {"ok": False, "errorCode": "INVALID_QUERY", "error": str(exc)}

    opened, via = _open_url_safely(
        url,
        platform=platform,
        runner=runner,
        browser_opener=browser_opener,
    )
    if not opened:
        return {
            "ok": False,
            "errorCode": "OPEN_FAILED",
            "engine": resolved_engine,
            "query": query.strip(),
            "url": url,
            "error": f"Could not open {resolved_engine} search in browser.",
        }

    engine_labels = {"google": "Google", "youtube": "YouTube", "github": "GitHub"}
    label = engine_labels.get(resolved_engine, resolved_engine)
    return {
        "ok": True,
        "engine": resolved_engine,
        "query": query.strip(),
        "url": url,
        "launchedVia": via,
        "confirmation": f'Searching {label} for "{query.strip()}"',
    }


def resolve_youtube_via_ytdlp(
    query: str,
    *,
    timeout_s: float = 6.0,
    ytdlp_bin: str | None = None,
    runner: Any = subprocess.run,
) -> dict[str, Any]:
    """
    Resolves the top playable YouTube video via `yt-dlp ytsearch1:<query>`.
    Returns `{ok, videoId, title, url, timedOut, error}`.
    """
    bin_path = ytdlp_bin if ytdlp_bin is not None else _find_yt_dlp_bin()
    if not bin_path:
        return {
            "ok": False,
            "timedOut": False,
            "error": "yt-dlp binary not found in .venv/bin or PATH.",
        }

    search_spec = f"ytsearch1:{query}"
    cmd = [
        bin_path,
        "--no-warnings",
        "--no-playlist",
        "--skip-download",
        "--socket-timeout",
        str(max(2, int(timeout_s))),
        "--print",
        "%(id)s|||%(title)s|||%(webpage_url)s",
        search_spec,
    ]
    try:
        proc = runner(
            cmd,
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "timedOut": True,
            "error": f'yt-dlp timed out after {timeout_s:.1f}s resolving "{search_spec}".',
        }
    except OSError as exc:
        return {
            "ok": False,
            "timedOut": False,
            "error": f"yt-dlp failed to execute: {exc}",
        }

    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip() or f"exit code {proc.returncode}"
        return {
            "ok": False,
            "timedOut": False,
            "error": f"yt-dlp failed: {detail[:260]}",
        }

    first_line = next((ln.strip() for ln in (proc.stdout or "").splitlines() if "|||" in ln), "")
    if not first_line:
        return {
            "ok": False,
            "timedOut": False,
            "error": f'yt-dlp returned no results for "{search_spec}".',
        }

    parts = first_line.split("|||", 2)
    video_id = parts[0].strip()
    title = parts[1].strip() if len(parts) > 1 else query
    webpage_url = parts[2].strip() if len(parts) > 2 else f"https://www.youtube.com/watch?v={video_id}"
    if not re.match(r"^[A-Za-z0-9_-]{11}$", video_id):
        return {
            "ok": False,
            "timedOut": False,
            "error": f'yt-dlp returned an invalid video ID "{video_id}".',
        }

    return {
        "ok": True,
        "videoId": video_id,
        "title": title,
        "url": webpage_url,
        "timedOut": False,
        "error": None,
    }


def resolve_first_youtube_video_id(
    query: str,
    *,
    timeout_s: float = 5.0,
    fetcher: Callable[[str, float], str] | None = None,
) -> tuple[str | None, str | None]:
    """
    Fetches YouTube search HTML and extracts the first playable 11-char videoId.
    Returns (video_id, error_reason).
    """
    search_url, _ = build_search_url(query, "youtube")

    if fetcher is not None:
        try:
            html = fetcher(search_url, timeout_s)
        except Exception as exc:
            return None, f"YouTube HTML fetch failed: {exc}"
    else:
        req = urllib.request.Request(search_url, headers=DEFAULT_HTTP_HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                # YouTube ytInitialData (~1.8 MB) puts the first videoId past 800 KB
                raw_bytes = resp.read(2_500_000)
                html = raw_bytes.decode("utf-8", errors="ignore")
        except Exception as exc:
            return None, f"YouTube HTML fetch failed: {exc}"

    match = YOUTUBE_VIDEO_RENDERER_RE.search(html or "") or YOUTUBE_VIDEO_ID_RE.search(html or "")
    if not match:
        return None, "No playable videoId found in YouTube search HTML."
    return match.group(1), None


def resolve_spotify_track_uri(
    query: str,
    *,
    timeout_s: float = 3.5,
    fetcher: Callable[[str, float], str] | None = None,
) -> tuple[str | None, str | None]:
    """
    Resolves the top playable Spotify track URI (`spotify:track:<22-char-id>`).
    Returns (track_uri, error_reason).
    """
    cleaned = query.strip()
    if cleaned.startswith("spotify:track:"):
        m = SPOTIFY_TRACK_ID_RE.search(cleaned)
        if m:
            return f"spotify:track:{m.group(1)}", None

    encoded = urllib.parse.quote(cleaned, safe="")
    search_url = f"https://open.spotify.com/search/{encoded}"

    if fetcher is not None:
        try:
            html = fetcher(search_url, timeout_s)
        except Exception as exc:
            return None, f"Spotify track lookup failed: {exc}"
    else:
        req = urllib.request.Request(search_url, headers=DEFAULT_HTTP_HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                raw_bytes = resp.read(600_000)
                html = raw_bytes.decode("utf-8", errors="ignore")
        except Exception as exc:
            return None, f"Spotify track lookup failed: {exc}"

    match = SPOTIFY_TRACK_ID_RE.search(html or "")
    if not match:
        return None, "No direct spotify:track URI found in Spotify web search response."
    return f"spotify:track:{match.group(1)}", None


def resolve_apple_music_song(
    query: str,
    *,
    timeout_s: float = 3.5,
    fetcher: Callable[[str, float], str] | None = None,
) -> tuple[dict[str, str] | None, str | None]:
    """
    Resolves the top playable Apple Music track via Apple's public iTunes Search API.
    Returns ({trackName, artistName, trackViewUrl}, error_reason).
    """
    encoded = urllib.parse.quote_plus(query.strip())
    api_url = f"https://itunes.apple.com/search?term={encoded}&entity=song&limit=1"

    if fetcher is not None:
        try:
            raw = fetcher(api_url, timeout_s)
        except Exception as exc:
            return None, f"Apple Music search API failed: {exc}"
    else:
        req = urllib.request.Request(api_url, headers=DEFAULT_HTTP_HEADERS)
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                raw = resp.read(120_000).decode("utf-8", errors="ignore")
        except Exception as exc:
            return None, f"Apple Music search API failed: {exc}"

    try:
        parsed = json.loads(raw)
        results = parsed.get("results") or []
        if not results:
            return None, f'No Apple Music track found for "{query}".'
        top = results[0]
        track_url = str(top.get("trackViewUrl") or "")
        track_name = str(top.get("trackName") or query)
        artist_name = str(top.get("artistName") or "")
        if not track_url:
            return None, "Apple Music API result missing trackViewUrl."
        return {
            "trackName": track_name,
            "artistName": artist_name,
            "trackViewUrl": track_url,
        }, None
    except (json.JSONDecodeError, KeyError, TypeError) as exc:
        return None, f"Apple Music API returned invalid JSON: {exc}"


def check_browser_autoplay_blocked(
    *,
    runner: Any = subprocess.run,
    os_platform: str | None = None,
) -> tuple[bool, str | None]:
    """
    Best-effort macOS check: inspects active Chrome/Brave/Safari tab JS (when allowed)
    to detect whether YouTube <video> is paused right after opening due to browser autoplay policy.
    Returns (is_blocked, exact_reason).
    """
    active_os = os_platform if os_platform is not None else sys.platform
    if active_os != "darwin":
        return False, None

    probe_scripts = [
        (
            "Brave Browser",
            'if application "Brave Browser" is running then\n'
            '  tell application "Brave Browser" to if (count of windows) > 0 then '
            'execute active tab of front window javascript '
            '"(function(){var v=document.querySelector(\'video\');'
            'if(!v) return \'NO_VIDEO\'; return v.paused ? \'PAUSED\' : \'PLAYING\';})()"\n'
            'end if',
        ),
        (
            "Google Chrome",
            'if application "Google Chrome" is running then\n'
            '  tell application "Google Chrome" to if (count of windows) > 0 then '
            'execute active tab of front window javascript '
            '"(function(){var v=document.querySelector(\'video\');'
            'if(!v) return \'NO_VIDEO\'; return v.paused ? \'PAUSED\' : \'PLAYING\';})()"\n'
            'end if',
        ),
    ]

    for browser_name, script in probe_scripts:
        ok, out, _err = _run_applescript(script, runner=runner, timeout=2.0)
        if ok and out == "PAUSED":
            return (
                True,
                f"Browser autoplay policy blocked video playback in {browser_name} (<video>.paused === true).",
            )
        if ok and out == "PLAYING":
            return False, None

    return False, None


def control_youtube_browser(
    action: str,
    *,
    runner: Any = subprocess.run,
) -> dict[str, Any]:
    """
    Controls YouTube playback directly inside Brave Browser, Google Chrome, or Safari
    (finds any open youtube.com tab, even in the background without stealing focus).
    """
    act = (action or "toggle").strip().lower()
    if act in ("pause", "stop"):
        js = "(function(){var v=document.querySelector('video');if(!v)return 'NO_VIDEO';v.pause();return 'PAUSED';})()"
    elif act in ("play", "resume"):
        js = "(function(){var v=document.querySelector('video');if(!v)return 'NO_VIDEO';v.play();return 'PLAYING';})()"
    elif act in ("toggle", "playpause"):
        js = "(function(){var v=document.querySelector('video');if(!v)return 'NO_VIDEO';if(v.paused){v.play();return 'PLAYING';}v.pause();return 'PAUSED';})()"
    elif act in ("next", "skip", "next_track"):
        js = "(function(){var b=document.querySelector('.ytp-next-button');if(b){b.click();return 'NEXT';}return 'NO_NEXT';})()"
    elif act in ("previous", "prev", "previous_track"):
        js = "(function(){history.back();return 'PREV';})()"
    else:
        return {"ok": False, "error": f'Unsupported YouTube control "{action}".'}

    js_esc = _applescript_escape(js)
    browsers = ("Brave Browser", "Google Chrome")
    last_err = ""

    for browser_name in browsers:
        script = "\n".join([
            f'if application "{browser_name}" is running then',
            f'  tell application "{browser_name}"',
            "    repeat with w in windows",
            "      repeat with t in tabs of w",
            '        if (URL of t) contains "youtube.com" then',
            f'          return execute t javascript "{js_esc}"',
            "        end if",
            "      end repeat",
            "    end repeat",
            '    return "NO_YT_TAB"',
            "  end tell",
            "else",
            '  return "NOT_RUNNING"',
            "end if",
        ])
        ok, out, err = _run_applescript(script, runner=runner, timeout=3.5)
        if not ok:
            last_err = err
            # If Chrome/Brave blocks "Allow JavaScript from Apple Events", try focusing YT tab & sending 'k' / 'Shift+N'
            if "JavaScript" in err or "Apple Events" in err:
                focus_script = "\n".join([
                    f'tell application "{browser_name}"',
                    "  repeat with w in windows",
                    "    set idx to 1",
                    "    repeat with t in tabs of w",
                    '      if (URL of t) contains "youtube.com" then',
                    "        set active tab index of w to idx",
                    "        set index of w to 1",
                    "        activate",
                    '        return "FOCUSED"',
                    "      end if",
                    "      set idx to idx + 1",
                    "    end repeat",
                    "  end repeat",
                    '  return "NO_YT_TAB"',
                    "end tell",
                ])
                ok_f, out_f, _err_f = _run_applescript(focus_script, runner=runner, timeout=3.5)
                if ok_f and out_f == "FOCUSED":
                    time.sleep(0.18)
                    key_stmt = (
                        'keystroke "k"'
                        if act in ("pause", "stop", "play", "resume", "toggle", "playpause")
                        else 'keystroke "N" using {shift down}'
                        if act in ("next", "skip", "next_track")
                        else 'keystroke "P" using {shift down}'
                    )
                    ok_k, _ok_out, _ok_err = _run_applescript(
                        f'tell application "System Events" to {key_stmt}',
                        runner=runner,
                        timeout=3.0,
                    )
                    if ok_k:
                        return {
                            "ok": True,
                            "platform": "youtube",
                            "action": act,
                            "browser": browser_name,
                            "launchedVia": "browser_tab_focus_hotkey",
                            "confirmation": f"YouTube ({browser_name}): {act}",
                        }
            continue

        if out in ("PAUSED", "PLAYING", "NEXT", "PREV"):
            return {
                "ok": True,
                "platform": "youtube",
                "action": act,
                "browser": browser_name,
                "state": out,
                "launchedVia": "applescript_tab_js",
                "confirmation": f"YouTube ({browser_name}): {out.lower()}",
            }

    # Safari fallback
    safari_script = "\n".join([
        'if application "Safari" is running then',
        '  tell application "Safari"',
        "    repeat with w in windows",
        "      repeat with t in tabs of w",
        '        if (URL of t) contains "youtube.com" then',
        f'          return do JavaScript "{js_esc}" in t',
        "        end if",
        "      end repeat",
        "    end repeat",
        '    return "NO_YT_TAB"',
        "  end tell",
        "else",
        '  return "NOT_RUNNING"',
        "end if",
    ])
    ok_s, out_s, err_s = _run_applescript(safari_script, runner=runner, timeout=3.5)
    if ok_s and out_s in ("PAUSED", "PLAYING", "NEXT", "PREV"):
        return {
            "ok": True,
            "platform": "youtube",
            "action": act,
            "browser": "Safari",
            "state": out_s,
            "launchedVia": "safari_tab_js",
            "confirmation": f"YouTube (Safari): {out_s.lower()}",
        }

    return {
        "ok": False,
        "errorCode": "YT_CONTROL_FAILED",
        "platform": "youtube",
        "error": last_err or err_s or "No open YouTube tab found in Brave, Chrome, or Safari.",
    }


def is_spotify_installed(home_dir: Path | None = None) -> bool:
    """Checks whether Spotify.app is installed on this Mac."""
    base_home = (home_dir or Path.home()).expanduser()
    candidates = [
        Path("/Applications/Spotify.app"),
        base_home / "Applications" / "Spotify.app",
    ]
    return any(p.exists() for p in candidates)


def is_apple_music_available() -> bool:
    return Path("/System/Applications/Music.app").exists() or Path("/Applications/Music.app").exists()


def _try_spotify_applescript_play(
    query: str,
    *,
    logs: list[str],
    runner: Any = subprocess.run,
    spotify_fetcher: Callable[[str, float], str] | None = None,
    spotify_installed_fn: Callable[[], bool] | None = None,
) -> dict[str, Any] | None:
    """Attempts direct `spotify:track:` playback via AppleScript (or `open` URI + `play`)."""
    check_sp = spotify_installed_fn or is_spotify_installed
    if not check_sp():
        logs.append("Spotify fallback skipped: Spotify.app is not installed.")
        return None

    track_uri, err = resolve_spotify_track_uri(query, fetcher=spotify_fetcher)
    if track_uri:
        script = (
            'tell application "Spotify"\n'
            "  activate\n"
            f'  play track "{track_uri}"\n'
            "  delay 0.3\n"
            "  return (player state as string)\n"
            "end tell"
        )
        ok, out, script_err = _run_applescript(script, runner=runner, timeout=6.0)
        if ok:
            logs.append(f'Spotify AppleScript playing direct URI {track_uri} (state={out or "playing"}).')
            return {
                "ok": True,
                "platform": "spotify",
                "action": "play",
                "query": query,
                "uri": track_uri,
                "playerState": out or "playing",
                "launchedVia": "applescript_direct_track",
                "confirmation": f'Playing "{query}" on Spotify',
            }
        logs.append(f"Spotify AppleScript play track failed: {script_err}")
    elif err:
        logs.append(f"Spotify direct track resolution note: {err}")

    # Open Spotify desktop search URI directly so the requested song is ACTUALLY searched
    encoded_q = urllib.parse.quote(query.strip(), safe="")
    search_uri = f"spotify:search:{encoded_q}"
    launched, launch_err = _open_url_safely(search_uri, runner=runner)
    if launched:
        logs.append(f"Opened Spotify search URI {search_uri} (direct track ID not found in SPA HTML).")
        return {
            "ok": True,
            "platform": "spotify",
            "action": "play",
            "query": query,
            "uri": search_uri,
            "launchedVia": "spotify_search_uri",
            "confirmation": f'Opened "{query}" search in Spotify — press Play on the top result',
        }
    if launch_err:
        logs.append(f"Spotify search URI launch failed: {launch_err}")

    # Last-resort Spotify AppleScript play (resumes Spotify playback)
    ok_play, out_play, err_play = _run_applescript(
        'tell application "Spotify" to activate\n'
        'tell application "Spotify" to play\n'
        'tell application "Spotify" to get player state as string',
        runner=runner,
        timeout=5.0,
    )
    if ok_play:
        logs.append(f"Spotify AppleScript `play` fallback triggered (state={out_play or 'playing'}).")
        return {
            "ok": True,
            "platform": "spotify",
            "action": "play",
            "query": query,
            "playerState": out_play or "playing",
            "launchedVia": "applescript_play_fallback",
            "confirmation": f'Started Spotify playback via AppleScript for "{query}"',
        }
    logs.append(f"Spotify AppleScript `play` fallback failed: {err_play}")
    return None


def _try_apple_music_applescript_play(
    query: str,
    *,
    logs: list[str],
    runner: Any = subprocess.run,
) -> dict[str, Any] | None:
    """Attempts to play a matching song in Apple Music via AppleScript."""
    escaped_q = _applescript_escape(query)
    lib_script = "\n".join(
        [
            'tell application "Music"',
            "  activate",
            "  try",
            f'    set matches to (tracks of library playlist 1 whose name contains "{escaped_q}" or artist contains "{escaped_q}")',
            "    if (count of matches) > 0 then",
            "      play item 1 of matches",
            '      return "PLAYED|||" & (name of item 1 of matches as string)',
            "    end if",
            "  end try",
            '  return "NOT_IN_LIBRARY"',
            "end tell",
        ]
    )
    ok, out, err = _run_applescript(lib_script, runner=runner, timeout=6.0)
    if ok and out.startswith("PLAYED|||"):
        track_name = out.split("|||", 1)[1].strip() or query
        logs.append(f'Apple Music playing local library track "{track_name}".')
        return {
            "ok": True,
            "platform": "apple_music",
            "action": "play",
            "query": query,
            "trackName": track_name,
            "launchedVia": "applescript",
            "confirmation": f'Playing "{track_name}" in Apple Music',
        }
    if not ok:
        logs.append(f"Apple Music library AppleScript error: {err}")
    else:
        logs.append(f'Apple Music library had no track matching "{query}".')
    return None


def play_song(
    query: str = "",
    platform: str = "youtube",
    action: str = "play",
    *,
    autoplay: bool = True,
    allow_app_fallback: bool = True,
    ytdlp_timeout_s: float = 6.0,
    os_platform: str | None = None,
    runner: Any = subprocess.run,
    browser_opener: Any = webbrowser.open,
    ytdlp_bin: str | None = None,
    youtube_fetcher: Callable[[str, float], str] | None = None,
    spotify_fetcher: Callable[[str, float], str] | None = None,
    apple_music_fetcher: Callable[[str, float], str] | None = None,
    spotify_installed_fn: Callable[[], bool] | None = None,
    autoplay_probe_fn: Callable[[], tuple[bool, str | None]] | None = None,
    probe_delay_s: float = 0.0,
) -> dict[str, Any]:
    """
    Resolves the top playable direct URL/URI (ytsearch1 / spotify:track: / iTunes track URL)
    and plays it on macOS with AppleScript fallbacks and exact diagnostic logs.
    """
    active_os = os_platform if os_platform is not None else sys.platform
    cleaned_query = (query or "").strip()
    logs: list[str] = []

    if CONTROL_RE.search(cleaned_query):
        return {
            "ok": False,
            "errorCode": "INVALID_QUERY",
            "error": "Song query contains invalid characters.",
            "logs": ["Rejected query with control characters."],
        }

    plat_key = PLATFORM_ALIASES.get((platform or "youtube").strip().lower())
    if not plat_key:
        return {
            "ok": False,
            "errorCode": "UNSUPPORTED_PLATFORM",
            "error": f'Unsupported platform "{platform}". Use youtube, spotify, or apple_music.',
            "logs": [f'Unsupported platform "{platform}".'],
        }

    act_key = (action or "play").strip().lower()
    applescript_cmd = PLAYBACK_ACTIONS.get(act_key)
    if not applescript_cmd:
        return {
            "ok": False,
            "errorCode": "UNSUPPORTED_ACTION",
            "error": f'Unsupported playback action "{action}". Use play, pause, resume, toggle, next, or previous.',
            "logs": [f'Unsupported action "{action}".'],
        }

    # -------------------- YOUTUBE --------------------
    if plat_key == "youtube":
        if act_key != "play" and not cleaned_query:
            if active_os == "darwin":
                yt_ctrl = control_youtube_browser(act_key, runner=runner)
                if yt_ctrl.get("ok"):
                    yt_ctrl["logs"] = [f'Controlled YouTube tab directly via {yt_ctrl.get("launchedVia")}.']
                    return yt_ctrl
                # If Spotify is playing, fall back nicely for pause/next/prev
                sp_ok, sp_out, _sp_err = _run_applescript(
                    f'tell application "Spotify" to if it is running then {applescript_cmd}',
                    runner=runner,
                    timeout=3.0,
                )
                if sp_ok and sp_out is not None:
                    return {
                        "ok": False,
                        "errorCode": "PLAYBACK_CONTROL_UNSUPPORTED",
                        "platform": "youtube",
                        "error": str(yt_ctrl.get("error") or f'Could not run "{act_key}" on YouTube.'),
                        "logs": [str(yt_ctrl.get("error") or "No YouTube tab controlled.")],
                    }
                return {
                    **yt_ctrl,
                    "logs": [str(yt_ctrl.get("error") or "YouTube control failed.")],
                }
            return {
                "ok": False,
                "errorCode": "PLAYBACK_CONTROL_UNSUPPORTED",
                "platform": "youtube",
                "error": f'YouTube browser playback does not support "{act_key}" directly without focus. Use Spotify or Apple Music for direct controls.',
                "logs": [f'Direct "{act_key}" control requested on YouTube without app target.'],
            }
        if not cleaned_query:
            return {
                "ok": False,
                "errorCode": "EMPTY_QUERY",
                "error": "Song query is required for YouTube.",
                "logs": ["Empty query supplied for YouTube."],
            }

        video_id: str | None = None
        video_title: str | None = None
        ytdlp_timed_out = False
        resolver_used = "none"

        if autoplay:
            yt_res = resolve_youtube_via_ytdlp(
                cleaned_query,
                timeout_s=ytdlp_timeout_s,
                ytdlp_bin=ytdlp_bin,
                runner=runner,
            )
            if yt_res.get("ok"):
                video_id = str(yt_res["videoId"])
                video_title = str(yt_res.get("title") or cleaned_query)
                resolver_used = "yt-dlp:ytsearch1"
                logs.append(f'Resolved top YouTube video via ytsearch1: "{video_title}" ({video_id}).')
            else:
                ytdlp_timed_out = bool(yt_res.get("timedOut"))
                err_msg = str(yt_res.get("error") or "yt-dlp resolution failed.")
                logs.append(err_msg)
                print(f"[Myraa play_song] {err_msg}", file=sys.stderr, flush=True)

                # Secondary HTML videoId resolution before falling back to apps or search results
                html_id, html_err = resolve_first_youtube_video_id(
                    cleaned_query,
                    fetcher=youtube_fetcher,
                )
                if html_id:
                    video_id = html_id
                    resolver_used = "youtube_html"
                    logs.append(f"Fallback HTML scrape resolved videoId={html_id}.")
                elif html_err:
                    logs.append(html_err)

        # If yt-dlp timed out / failed to resolve a direct videoId, try Music / Spotify AppleScript fallback
        if not video_id and allow_app_fallback and active_os == "darwin":
            music_fb = _try_apple_music_applescript_play(cleaned_query, logs=logs, runner=runner)
            if music_fb:
                music_fb["fallbackFrom"] = "youtube"
                music_fb["ytDlpTimedOut"] = ytdlp_timed_out
                music_fb["fallbackReason"] = logs[0] if logs else "Could not resolve YouTube video."
                music_fb["logs"] = logs
                return music_fb

            spotify_fb = _try_spotify_applescript_play(
                cleaned_query,
                logs=logs,
                runner=runner,
                spotify_fetcher=spotify_fetcher,
                spotify_installed_fn=spotify_installed_fn,
            )
            if spotify_fb:
                spotify_fb["fallbackFrom"] = "youtube"
                spotify_fb["ytDlpTimedOut"] = ytdlp_timed_out
                spotify_fb["fallbackReason"] = logs[0] if logs else "Could not resolve YouTube video."
                spotify_fb["logs"] = logs
                return spotify_fb

        search_url, _ = build_search_url(cleaned_query, "youtube")
        target_url = (
            f"https://www.youtube.com/watch?v={video_id}&autoplay=1"
            if video_id
            else search_url
        )

        yt_app = find_youtube_app() if active_os == "darwin" else None
        prefer_target = "youtube_standalone" if (active_os == "darwin" and yt_app) else yt_app
        if yt_app:
            logs.append("Launching YouTube video directly in standalone Brave YouTube app window (--app=, zero Chrome).")
        opened, via = _open_url_safely(
            target_url,
            platform=active_os,
            prefer_app=prefer_target,
            runner=runner,
            browser_opener=browser_opener,
        )
        if not opened:
            reason = f'Could not launch YouTube URL "{target_url}".'
            logs.append(reason)
            return {
                "ok": False,
                "errorCode": "OPEN_FAILED",
                "platform": "youtube",
                "query": cleaned_query,
                "url": target_url,
                "ytDlpTimedOut": ytdlp_timed_out,
                "error": reason,
                "logs": logs,
            }

        # Check browser autoplay policy block after launching direct watch URL
        autoplay_blocked = False
        autoplay_reason: str | None = None
        if video_id and autoplay and active_os == "darwin":
            if probe_delay_s > 0:
                time.sleep(probe_delay_s)
            probe = autoplay_probe_fn or (lambda: check_browser_autoplay_blocked(runner=runner, os_platform=active_os))
            autoplay_blocked, autoplay_reason = probe()
            if autoplay_blocked and autoplay_reason:
                logs.append(autoplay_reason)
                print(f"[Myraa play_song] {autoplay_reason}", file=sys.stderr, flush=True)

        return {
            "ok": True,
            "platform": "youtube",
            "action": "play",
            "query": cleaned_query,
            "title": video_title or cleaned_query,
            "url": target_url,
            "videoId": video_id,
            "directUrl": bool(video_id),
            "resolver": resolver_used,
            "autoplay": bool(video_id and autoplay and not autoplay_blocked),
            "autoplayBlocked": autoplay_blocked,
            "autoplayReason": autoplay_reason,
            "ytDlpTimedOut": ytdlp_timed_out,
            "launchedVia": via,
            "logs": logs,
            "confirmation": (
                f'Playing "{video_title or cleaned_query}" on YouTube'
                if video_id and not autoplay_blocked
                else f'Opened "{video_title or cleaned_query}" on YouTube (autoplay blocked by browser)'
                if autoplay_blocked
                else f'Opening YouTube results for "{cleaned_query}"'
            ),
        }

    # -------------------- SPOTIFY --------------------
    if plat_key == "spotify":
        check_installed = spotify_installed_fn or is_spotify_installed
        if not check_installed():
            logs.append("Spotify.app is not installed on this Mac.")
            if cleaned_query and act_key == "play":
                yt_fallback = play_song(
                    cleaned_query,
                    platform="youtube",
                    action="play",
                    autoplay=autoplay,
                    allow_app_fallback=False,
                    ytdlp_timeout_s=ytdlp_timeout_s,
                    os_platform=active_os,
                    runner=runner,
                    browser_opener=browser_opener,
                    ytdlp_bin=ytdlp_bin,
                    youtube_fetcher=youtube_fetcher,
                    autoplay_probe_fn=autoplay_probe_fn,
                )
                yt_fallback["fallbackFrom"] = "spotify"
                yt_fallback["note"] = "Spotify app is not installed on this Mac; playing direct YouTube URL instead."
                yt_fallback["logs"] = logs + list(yt_fallback.get("logs", []))
                return yt_fallback
            return {
                "ok": False,
                "errorCode": "SPOTIFY_NOT_INSTALLED",
                "platform": "spotify",
                "error": "Spotify is not installed on this Mac.",
                "logs": logs,
            }

        if act_key != "play" or not cleaned_query:
            if active_os != "darwin":
                return {"ok": False, "errorCode": "UNSUPPORTED_OS", "error": "Spotify AppleScript requires macOS.", "logs": logs}
            ok, _out, err = _run_applescript(
                f'tell application "Spotify" to {applescript_cmd}',
                runner=runner,
            )
            if not ok:
                logs.append(f'Spotify AppleScript "{act_key}" error: {err}')
                return {
                    "ok": False,
                    "errorCode": "SPOTIFY_SCRIPT_ERROR",
                    "platform": "spotify",
                    "error": err or f'Could not run Spotify "{act_key}".',
                    "logs": logs,
                }
            return {
                "ok": True,
                "platform": "spotify",
                "action": act_key,
                "launchedVia": "applescript",
                "logs": logs,
                "confirmation": f"Spotify: {act_key}",
            }

        # Resolve direct spotify:track:<id> URI and play immediately via AppleScript
        track_uri, resolve_err = resolve_spotify_track_uri(cleaned_query, fetcher=spotify_fetcher)
        if track_uri:
            logs.append(f"Resolved direct Spotify URI: {track_uri}.")
            if active_os == "darwin":
                ok_sp, state_out, err_sp = _run_applescript(
                    'tell application "Spotify"\n'
                    "  activate\n"
                    f'  play track "{track_uri}"\n'
                    "  return (player state as string)\n"
                    "end tell",
                    runner=runner,
                    timeout=6.0,
                )
                if ok_sp:
                    return {
                        "ok": True,
                        "platform": "spotify",
                        "action": "play",
                        "query": cleaned_query,
                        "uri": track_uri,
                        "directUrl": True,
                        "resolver": "spotify:track",
                        "playerState": state_out or "playing",
                        "launchedVia": "applescript_direct_track",
                        "logs": logs,
                        "confirmation": f'Playing "{cleaned_query}" on Spotify',
                    }
                logs.append(f"Spotify AppleScript play track failed ({err_sp}); trying open URI.")

            opened_uri, via_uri = _open_url_safely(
                track_uri,
                platform=active_os,
                runner=runner,
                browser_opener=browser_opener,
            )
            if opened_uri:
                return {
                    "ok": True,
                    "platform": "spotify",
                    "action": "play",
                    "query": cleaned_query,
                    "uri": track_uri,
                    "directUrl": True,
                    "resolver": "spotify:track",
                    "launchedVia": via_uri,
                    "logs": logs,
                    "confirmation": f'Playing "{cleaned_query}" on Spotify',
                }
        elif resolve_err:
            logs.append(resolve_err)
            print(f"[Myraa play_song] {resolve_err}", file=sys.stderr, flush=True)

        # Fallback: open spotify:search:<encoded> and trigger AppleScript `play` fallback
        encoded_spotify = urllib.parse.quote(cleaned_query, safe="")
        spotify_search_uri = f"spotify:search:{encoded_spotify}"
        opened, via = _open_url_safely(
            spotify_search_uri,
            platform=active_os,
            runner=runner,
            browser_opener=browser_opener,
        )
        if not opened:
            return {
                "ok": False,
                "errorCode": "OPEN_FAILED",
                "platform": "spotify",
                "uri": spotify_search_uri,
                "error": "Could not open Spotify.",
                "logs": logs,
            }
        if active_os == "darwin":
            ok_play, _out, play_err = _run_applescript(
                'tell application "Spotify" to play',
                runner=runner,
                timeout=4.0,
            )
            if ok_play:
                logs.append("Triggered Spotify AppleScript `play` fallback after opening search.")
            elif play_err:
                logs.append(f"Spotify AppleScript `play` fallback error: {play_err}")

        return {
            "ok": True,
            "platform": "spotify",
            "action": "play",
            "query": cleaned_query,
            "uri": spotify_search_uri,
            "directUrl": False,
            "resolver": "spotify:search_fallback",
            "launchedVia": via,
            "logs": logs,
            "confirmation": f'Opened Spotify for "{cleaned_query}"',
        }

    # -------------------- APPLE MUSIC --------------------
    if active_os != "darwin":
        return {"ok": False, "errorCode": "UNSUPPORTED_OS", "error": "Apple Music AppleScript requires macOS.", "logs": logs}

    if act_key != "play" or not cleaned_query:
        ok, _out, err = _run_applescript(
            f'tell application "Music" to {applescript_cmd}',
            runner=runner,
        )
        if not ok:
            logs.append(f'Apple Music AppleScript "{act_key}" error: {err}')
            return {
                "ok": False,
                "errorCode": "MUSIC_SCRIPT_ERROR",
                "platform": "apple_music",
                "error": err or f'Could not run Apple Music "{act_key}".',
                "logs": logs,
            }
        return {
            "ok": True,
            "platform": "apple_music",
            "action": act_key,
            "launchedVia": "applescript",
            "logs": logs,
            "confirmation": f"Apple Music: {act_key}",
        }

    # 1. Try local Apple Music library play via AppleScript
    local_hit = _try_apple_music_applescript_play(cleaned_query, logs=logs, runner=runner)
    if local_hit:
        local_hit["directUrl"] = True
        local_hit["resolver"] = "music_library_applescript"
        local_hit["logs"] = logs
        return local_hit

    # 2. Resolve direct Apple Music song URL via iTunes Search API
    song_meta, am_err = resolve_apple_music_song(cleaned_query, fetcher=apple_music_fetcher)
    if song_meta:
        direct_music_url = song_meta["trackViewUrl"]
        logs.append(f'Resolved direct Apple Music song URL: "{song_meta["trackName"]}" ({direct_music_url}).')
        opened, via = _open_url_safely(
            direct_music_url,
            platform=active_os,
            runner=runner,
            browser_opener=browser_opener,
        )
        if opened:
            return {
                "ok": True,
                "platform": "apple_music",
                "action": "play",
                "query": cleaned_query,
                "trackName": song_meta["trackName"],
                "artistName": song_meta["artistName"],
                "url": direct_music_url,
                "directUrl": True,
                "resolver": "itunes_search_api",
                "launchedVia": via,
                "logs": logs,
                "confirmation": f'Playing "{song_meta["trackName"]}" on Apple Music',
            }
    elif am_err:
        logs.append(am_err)

    # 3. Fallback: open Apple Music search URL and try AppleScript play
    music_url = f"https://music.apple.com/search?term={urllib.parse.quote_plus(cleaned_query)}"
    opened, via = _open_url_safely(
        music_url,
        platform=active_os,
        runner=runner,
        browser_opener=browser_opener,
    )
    if not opened:
        return {
            "ok": False,
            "errorCode": "OPEN_FAILED",
            "platform": "apple_music",
            "url": music_url,
            "error": "Could not open Apple Music search.",
            "logs": logs,
        }

    return {
        "ok": True,
        "platform": "apple_music",
        "action": "play",
        "query": cleaned_query,
        "url": music_url,
        "directUrl": False,
        "resolver": "apple_music_search_fallback",
        "launchedVia": via,
        "logs": logs,
        "confirmation": f'Searching Apple Music for "{cleaned_query}"',
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa macOS web_search & play_song CLI.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("search", help="Open encoded search URL in browser.")
    sp.add_argument("--query", required=True)
    sp.add_argument("--engine", default="google")

    pp = sub.add_parser("play", help="Resolve direct playable URL/URI and play song on macOS.")
    pp.add_argument("--query", default="")
    pp.add_argument("--platform", default="youtube")
    pp.add_argument("--action", default="play")
    pp.add_argument("--no-autoplay", action="store_true")
    pp.add_argument("--no-app-fallback", action="store_true")
    pp.add_argument("--ytdlp-timeout", type=float, default=6.0)

    args = parser.parse_args()

    if args.cmd == "search":
        res = web_search(args.query, args.engine)
    else:
        res = play_song(
            query=args.query,
            platform=args.platform,
            action=args.action,
            autoplay=not args.no_autoplay,
            allow_app_fallback=not args.no_app_fallback,
            ytdlp_timeout_s=args.ytdlp_timeout,
            probe_delay_s=0.9,
        )

    print(json.dumps(res, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
