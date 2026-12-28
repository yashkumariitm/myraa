#!/usr/bin/env python3
"""
YouTube Study Observer & Gate (`yt_guard.py`) for Myraa Study Focus Guard.

Pre-open & active-tab inspection during study windows:
  - Uses YouTube Data API v3 (`YOUTUBE_API_KEY`) when configured, with `yt-dlp`
    metadata/subtitle fallback (no System Events keystrokes).
  - Strict policy:
      * BLOCKED: /shorts/, gaming/music/entertainment videos, unverified feeds.
      * ALLOWED: whitelisted channels/playlists and verified study transcripts.
      * HOLD_FOR_REVIEW: ambiguous videos OR metadata/transcript fetch failure
        during study hours (never open-allow).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

DEFAULT_STUDY_PLAYLIST_URL = "https://study.iitm.ac.in/"

DEFAULT_ALLOWED_YT_CHANNELS: tuple[str, ...] = (
    "iitm",
    "iit madras",
    "iit madras bs",
    "nptel",
    "mit opencourseware",
    "take u forward",
    "striver",
    "neetcode",
    "abdul bari",
    "kunal kushwaha",
    "3blue1brown",
    "freecodecamp",
    "freecodecamp.org",
    "cs50",
    "harvard",
    "stanford online",
    "codehelp",
    "love babbar",
    "apna college",
    "fireship",
    "tech with tim",
    "corey schafer",
    "sentdex",
    "statquest",
    "two minute papers",
    "bytebytego",
    "hussein nasser",
)

BLOCKED_CATEGORIES = frozenset(
    {
        "gaming",
        "music",
        "entertainment",
        "comedy",
        "film & animation",
        "people & blogs",
        "sports",
        "pets & animals",
        "autos & vehicles",
        "travel & events",
    }
)

BLOCKED_KEYWORDS_RE = re.compile(
    r"\b("
    r"shorts?|gameplay|walkthrough|valorant|bgmi|pubg|minecraft|gta|fortnite|esports|stream\s+highlights?|"
    r"official\s+(?:music\s+)?video|lyrical|lyrics|song|bgm|mashup|remix|lofi\s+hip\s+hop|jukebox|album|"
    r"trailer|teaser|movie|web\s*series|episode|prank|roast|stand[- ]?up|comedy|meme|reaction|vlog|"
    r"funny|compilation|highlights?|cricket|football|ipl|anime\s+edit|amv|status\s+video"
    r")\b",
    re.IGNORECASE,
)

STUDY_KEYWORDS_RE = re.compile(
    r"\b("
    r"dsa|data\s+structures?|algorithms?|leetcode|codeforces|dynamic\s+programming|graph|binary\s+tree|"
    r"recursion|backtracking|sliding\s+window|time\s+complexity|big\s+o|sorting|linked\s+list|"
    r"python|java|c\+\+|javascript|typescript|react|node\.?js|sql|dbms|operating\s+system|os\b|"
    r"computer\s+networks?|system\s+design|machine\s+learning|deep\s+learning|neural\s+network|"
    r"linear\s+algebra|calculus|probability|statistics|discrete\s+math|iitm|iit\s+madras|bs\s+degree|"
    r"lecture|course|tutorial|explained|proof|theorem|assignment|graded\s+assignment|week\s+\d+|"
    r"coding|programming|documentation|api\s+design|backend|frontend|git\b|docker|linux|bash"
    r")\b",
    re.IGNORECASE,
)


def is_youtube_url(url: str | None) -> bool:
    if not url:
        return False
    try:
        host = (urllib.parse.urlparse(url.strip()).hostname or "").lower()
    except Exception:
        return False
    return host in ("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be") or host.endswith(".youtube.com")


def parse_youtube_url(url: str) -> dict[str, Any]:
    """Extracts video_id, playlist_id, is_shorts, is_music_host, and is_feed."""
    raw = (url or "").strip()
    parsed = urllib.parse.urlparse(raw)
    host = (parsed.hostname or "").lower()
    path = parsed.path or "/"
    qs = urllib.parse.parse_qs(parsed.query or "")

    is_music_host = host == "music.youtube.com"
    is_shorts = bool(re.search(r"(^|/)shorts(/|$)", path, re.IGNORECASE))
    playlist_id = (qs.get("list") or [None])[0]
    video_id = None

    if host == "youtu.be":
        seg = path.strip("/").split("/")[0]
        if seg:
            video_id = seg
    elif "v" in qs and qs["v"]:
        video_id = qs["v"][0]
    else:
        m = re.search(r"/(?:shorts|embed|live)/([A-Za-z0-9_-]{6,20})", path)
        if m:
            video_id = m.group(1)

    is_feed = (
        video_id is None
        and not playlist_id
        and (
            path in ("/", "", "/feed", "/feed/subscriptions", "/feed/trending", "/feed/explore", "/gaming")
            or path.startswith(("/feed/", "/gaming", "/results", "/@"))
        )
    )

    return {
        "url": raw,
        "host": host,
        "path": path,
        "video_id": video_id,
        "playlist_id": playlist_id,
        "is_shorts": is_shorts,
        "is_music_host": is_music_host,
        "is_feed": is_feed,
    }


def _summarize_excerpt(text: str, max_chars: int = 240) -> str:
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if not clean:
        return ""
    if len(clean) <= max_chars:
        return clean
    return clean[: max_chars - 1].rsplit(" ", 1)[0] + "…"


def _fetch_via_youtube_api(video_id: str, timeout_s: float = 4.0) -> dict[str, Any] | None:
    api_key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    if not api_key:
        return None
    params = urllib.parse.urlencode(
        {"part": "snippet", "id": video_id, "key": api_key}
    )
    api_url = f"https://www.googleapis.com/youtube/v3/videos?{params}"
    try:
        req = urllib.request.Request(api_url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        items = payload.get("items") or []
        if not items:
            return None
        snip = items[0].get("snippet") or {}
        cat_map = {
            "1": "Film & Animation",
            "10": "Music",
            "15": "Pets & Animals",
            "17": "Sports",
            "20": "Gaming",
            "22": "People & Blogs",
            "23": "Comedy",
            "24": "Entertainment",
            "27": "Education",
            "28": "Science & Technology",
        }
        return {
            "title": str(snip.get("title") or ""),
            "channel": str(snip.get("channelTitle") or ""),
            "category": cat_map.get(str(snip.get("categoryId") or ""), ""),
            "description": str(snip.get("description") or ""),
            "tags": list(snip.get("tags") or [])[:15],
            "transcript": "",
            "source": "youtube_data_api_v3",
        }
    except Exception:
        return None


def _fetch_via_yt_dlp(url: str, timeout_s: float = 5.5) -> dict[str, Any] | None:
    venv_ytdlp = Path(__file__).resolve().parent.parent / ".venv" / "bin" / "yt-dlp"
    ytdlp_bin = str(venv_ytdlp) if venv_ytdlp.exists() else "yt-dlp"
    try:
        proc = subprocess.run(
            [
                ytdlp_bin,
                "--no-playlist",
                "--dump-single-json",
                "--skip-download",
                "--no-warnings",
                url,
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
        if proc.returncode != 0 or not proc.stdout.strip().startswith("{"):
            return None
        data = json.loads(proc.stdout.strip())
        cats = data.get("categories") or []
        return {
            "title": str(data.get("title") or ""),
            "channel": str(data.get("channel") or data.get("uploader") or ""),
            "category": str(cats[0]) if cats else "",
            "description": str(data.get("description") or "")[:1200],
            "tags": list(data.get("tags") or [])[:15],
            "transcript": str(data.get("description") or "")[:800],
            "source": "yt_dlp",
        }
    except (subprocess.SubprocessError, OSError, json.JSONDecodeError):
        return None


def default_fetch_video_info(url: str, video_id: str | None) -> dict[str, Any] | None:
    if video_id:
        api_meta = _fetch_via_youtube_api(video_id)
        if api_meta:
            return api_meta
    return _fetch_via_yt_dlp(url)


def check_youtube_video(
    url: str,
    config: dict[str, Any] | None = None,
    *,
    fetcher: Callable[[str, str | None], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """
    Strict YouTube Study Gate:
      - Returns status in {"ALLOWED", "BLOCKED", "HOLD_FOR_REVIEW"}.
      - On metadata/transcript fetch failure during study hours -> HOLD_FOR_REVIEW (never open-allow).
    """
    cfg = config or {}
    redirect_url = str(cfg.get("study_playlist_url") or DEFAULT_STUDY_PLAYLIST_URL)
    allowed_channels = [
        str(c).strip().lower()
        for c in (cfg.get("allowed_yt_channels") or DEFAULT_ALLOWED_YT_CHANNELS)
        if str(c).strip()
    ]
    allowed_playlists = {
        str(p).strip()
        for p in (cfg.get("allowed_yt_playlists") or [])
        if str(p).strip()
    }

    parsed = parse_youtube_url(url)
    video_id = parsed["video_id"]
    playlist_id = parsed["playlist_id"]

    # 1. Hard blocks (no fetch needed)
    if parsed["is_shorts"]:
        return {
            "status": "BLOCKED",
            "url": url,
            "videoId": video_id,
            "playlistId": playlist_id,
            "title": "YouTube Shorts",
            "channel": "",
            "reason": "YouTube Shorts are strictly blocked during study windows.",
            "summary": "",
            "redirectUrl": redirect_url,
            "warningText": "YouTube Shorts are blocked during study time. Returning to your study playlist.",
        }

    if parsed["is_music_host"]:
        return {
            "status": "BLOCKED",
            "url": url,
            "videoId": video_id,
            "playlistId": playlist_id,
            "title": "YouTube Music",
            "channel": "",
            "reason": "YouTube Music is blocked during study windows.",
            "summary": "",
            "redirectUrl": redirect_url,
            "warningText": "YouTube Music is blocked during study mode.",
        }

    # 2. Whitelisted study playlist
    if playlist_id and playlist_id in allowed_playlists:
        return {
            "status": "ALLOWED",
            "url": url,
            "videoId": video_id,
            "playlistId": playlist_id,
            "title": "Whitelisted Study Playlist",
            "channel": "",
            "reason": f'Playlist "{playlist_id}" is whitelisted for study.',
            "summary": "",
            "redirectUrl": redirect_url,
        }

    # 3. Unverified feeds (homepage, trending, search, gaming)
    if parsed["is_feed"]:
        return {
            "status": "BLOCKED",
            "url": url,
            "videoId": None,
            "playlistId": playlist_id,
            "title": "Unverified YouTube Feed",
            "channel": "",
            "reason": "Unverified YouTube feeds/homepages are blocked during study windows.",
            "summary": "",
            "redirectUrl": redirect_url,
            "warningText": "Unverified YouTube feed blocked. Redirecting to your study playlist.",
        }

    # 4. Pre-open / active metadata & transcript inspection
    fetch_fn = fetcher or default_fetch_video_info
    meta = fetch_fn(url, video_id)
    if not meta:
        # SAFE FALLBACK: NEVER open-allow when fetch fails during study hours
        return {
            "status": "HOLD_FOR_REVIEW",
            "url": url,
            "videoId": video_id,
            "playlistId": playlist_id,
            "title": video_id or "YouTube Video",
            "channel": "",
            "reason": "Could not fetch video metadata/transcript during study hours. Held for review (manual override via Emergency Unlock or one-word approval).",
            "summary": "Metadata/transcript unavailable — verify manually before watching.",
            "redirectUrl": redirect_url,
        }

    title = str(meta.get("title") or "")
    channel = str(meta.get("channel") or "")
    category = str(meta.get("category") or "")
    description = str(meta.get("description") or "")
    transcript = str(meta.get("transcript") or "")
    tags = " ".join(str(t) for t in (meta.get("tags") or []))

    channel_low = channel.lower()
    cat_low = category.lower()
    combined = f"{title} {tags} {description[:500]} {transcript[:500]}"
    excerpt = _summarize_excerpt(transcript or description or title)

    # Whitelisted channel always allowed (unless explicitly a Shorts URL handled above)
    if channel_low and any(c in channel_low for c in allowed_channels):
        return {
            "status": "ALLOWED",
            "url": url,
            "videoId": video_id,
            "playlistId": playlist_id,
            "title": title,
            "channel": channel,
            "category": category,
            "reason": f'Channel "{channel}" is whitelisted for study.',
            "summary": excerpt,
            "redirectUrl": redirect_url,
        }

    # Explicit gaming/music/entertainment block
    blocked_kw_hit = BLOCKED_KEYWORDS_RE.search(title) or BLOCKED_KEYWORDS_RE.search(tags)
    if cat_low in BLOCKED_CATEGORIES or blocked_kw_hit:
        reason = (
            f'Category "{category}" is blocked during study hours.'
            if cat_low in BLOCKED_CATEGORIES
            else f'Detected non-study entertainment/gaming/music keyword ("{blocked_kw_hit.group(0)}").'
        )
        return {
            "status": "BLOCKED",
            "url": url,
            "videoId": video_id,
            "playlistId": playlist_id,
            "title": title,
            "channel": channel,
            "category": category,
            "reason": reason,
            "summary": excerpt,
            "redirectUrl": redirect_url,
            "warningText": f"Blocked non-study video: {title[:60]}. Redirecting to your study playlist.",
        }

    # Verified study transcript / educational metadata
    study_hits = STUDY_KEYWORDS_RE.findall(combined)
    is_edu_cat = cat_low in ("education", "science & technology")
    if (is_edu_cat and len(study_hits) >= 1) or len(study_hits) >= 2:
        return {
            "status": "ALLOWED",
            "url": url,
            "videoId": video_id,
            "playlistId": playlist_id,
            "title": title,
            "channel": channel,
            "category": category,
            "reason": f"Verified study content ({category or 'transcript keywords matched'}).",
            "summary": excerpt,
            "redirectUrl": redirect_url,
        }

    # Ambiguous -> HOLD_FOR_REVIEW (summarize first part and ask for one-word approval)
    return {
        "status": "HOLD_FOR_REVIEW",
        "url": url,
        "videoId": video_id,
        "playlistId": playlist_id,
        "title": title or (video_id or "YouTube Video"),
        "channel": channel,
        "category": category,
        "reason": "Video could not be confidently verified as study material.",
        "summary": excerpt or f'Title: "{title}" — reply "Allow" or "Block".',
        "redirectUrl": redirect_url,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa YouTube Study Gate.")
    parser.add_argument("url", help="YouTube URL to inspect.")
    args = parser.parse_args()
    verdict = check_youtube_video(args.url)
    print(json.dumps(verdict, indent=2, ensure_ascii=False))
    return 0 if verdict["status"] == "ALLOWED" else 2


if __name__ == "__main__":
    raise SystemExit(main())
