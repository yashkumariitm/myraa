import json
import subprocess
import unittest

from scripts import macos_media


class TestMacOSMedia(unittest.TestCase):
    def test_web_search_encodes_urls_and_uses_open_without_shell(self):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append((cmd, kwargs))
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        g = macos_media.web_search(
            "best ramen near me & open now",
            engine="google",
            platform="darwin",
            runner=fake_run,
            browser_opener=lambda _: False,
        )
        self.assertTrue(g["ok"])
        self.assertEqual(g["engine"], "google")
        self.assertEqual(
            g["url"], "https://www.google.com/search?q=best+ramen+near+me+%26+open+now"
        )
        self.assertEqual(calls[0][0], ["open", g["url"]])
        self.assertNotIn("shell", calls[0][1])

        yt = macos_media.web_search(
            "lofi hip hop",
            engine="yt",
            platform="darwin",
            runner=fake_run,
            browser_opener=lambda _: False,
        )
        self.assertTrue(yt["ok"])
        self.assertEqual(yt["engine"], "youtube")
        self.assertEqual(yt["url"], "https://www.youtube.com/results?search_query=lofi+hip+hop")

        gh = macos_media.web_search(
            "gemini live api",
            engine="github",
            platform="darwin",
            runner=fake_run,
            browser_opener=lambda _: False,
        )
        self.assertTrue(gh["ok"])
        self.assertEqual(gh["url"], "https://github.com/search?q=gemini+live+api")

        bad = macos_media.web_search("hello", engine="bing", platform="darwin", runner=fake_run)
        self.assertFalse(bad["ok"])
        self.assertEqual(bad["errorCode"], "INVALID_QUERY")

    def test_play_song_youtube_ytsearch1_direct_url_and_autoplay_block_log(self):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd)
            if "ytsearch1:" in " ".join(cmd):
                return subprocess.CompletedProcess(
                    cmd,
                    0,
                    stdout="BddP6PYo2gs|||Kesariya - Brahmastra|||https://www.youtube.com/watch?v=BddP6PYo2gs\n",
                    stderr="",
                )
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        res = macos_media.play_song(
            "kesariya",
            platform="youtube",
            os_platform="darwin",
            runner=fake_run,
            ytdlp_bin="/fake/yt-dlp",
            autoplay_probe_fn=lambda: (False, None),
        )
        self.assertTrue(res["ok"])
        self.assertTrue(res["directUrl"])
        self.assertEqual(res["resolver"], "yt-dlp:ytsearch1")
        self.assertEqual(res["videoId"], "BddP6PYo2gs")
        self.assertEqual(res["url"], "https://www.youtube.com/watch?v=BddP6PYo2gs&autoplay=1")
        self.assertEqual(calls[1][0], "open")
        self.assertEqual(calls[1][-1], "https://www.youtube.com/watch?v=BddP6PYo2gs&autoplay=1")
        if len(calls[1]) == 4:
            self.assertEqual(calls[1][1], "-a")
            self.assertIn("YouTube", calls[1][2])

        # Autoplay blocked by browser -> logged with exact reason
        blocked = macos_media.play_song(
            "kesariya",
            platform="youtube",
            os_platform="darwin",
            runner=fake_run,
            ytdlp_bin="/fake/yt-dlp",
            autoplay_probe_fn=lambda: (
                True,
                "Browser autoplay policy blocked video playback in Google Chrome (<video>.paused === true).",
            ),
        )
        self.assertTrue(blocked["ok"])
        self.assertTrue(blocked["autoplayBlocked"])
        self.assertFalse(blocked["autoplay"])
        self.assertIn("autoplay policy blocked", blocked["autoplayReason"])
        self.assertTrue(any("autoplay policy blocked" in line for line in blocked["logs"]))

    def test_play_song_ytdlp_timeout_logs_exact_reason_and_falls_back_to_applescript(self):
        cmds = []

        def fake_run(cmd, **kwargs):
            cmds.append(cmd)
            if "ytsearch1:" in " ".join(cmd):
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=6.0)
            if "library playlist 1" in " ".join(cmd):
                return subprocess.CompletedProcess(cmd, 0, stdout="PLAYED|||Tum Hi Ho", stderr="")
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        res = macos_media.play_song(
            "tum hi ho",
            platform="youtube",
            os_platform="darwin",
            runner=fake_run,
            ytdlp_bin="/fake/yt-dlp",
            youtube_fetcher=lambda _u, _t: "<html>no video id here</html>",
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["platform"], "apple_music")
        self.assertEqual(res["fallbackFrom"], "youtube")
        self.assertTrue(res["ytDlpTimedOut"])
        self.assertIn("timed out", res["fallbackReason"])
        self.assertTrue(any("yt-dlp timed out" in line for line in res["logs"]))

    def test_play_song_spotify_direct_track_uri_and_apple_music_itunes_url(self):
        cmds = []

        def fake_run(cmd, **kwargs):
            cmds.append(cmd)
            if "Spotify" in " ".join(cmd):
                return subprocess.CompletedProcess(cmd, 0, stdout="playing", stderr="")
            return subprocess.CompletedProcess(cmd, 0, stdout="NOT_IN_LIBRARY", stderr="")

        # Spotify resolves direct spotify:track:<22> and plays via AppleScript
        sp_direct = macos_media.play_song(
            "apna bana le",
            platform="spotify",
            os_platform="darwin",
            runner=fake_run,
            spotify_installed_fn=lambda: True,
            spotify_fetcher=lambda _u, _t: '{"uri":"spotify:track:7f8yJ2sQ1K9mN3pR5tV0xZ"}',
        )
        self.assertTrue(sp_direct["ok"])
        self.assertTrue(sp_direct["directUrl"])
        self.assertEqual(sp_direct["uri"], "spotify:track:7f8yJ2sQ1K9mN3pR5tV0xZ")
        self.assertEqual(sp_direct["launchedVia"], "applescript_direct_track")
        self.assertTrue(any("play track \"spotify:track:7f8yJ2sQ1K9mN3pR5tV0xZ\"" in " ".join(c) for c in cmds))

        # Spotify playback control via AppleScript
        sp_pause = macos_media.play_song(
            "",
            platform="spotify",
            action="pause",
            os_platform="darwin",
            runner=fake_run,
            spotify_installed_fn=lambda: True,
        )
        self.assertTrue(sp_pause["ok"])
        self.assertEqual(cmds[-1], ["/usr/bin/osascript", "-e", 'tell application "Spotify" to pause'])

        # Apple Music resolves direct song URL via iTunes Search API when not in local library
        itunes_json = json.dumps(
            {
                "results": [
                    {
                        "trackName": "Blinding Lights",
                        "artistName": "The Weeknd",
                        "trackViewUrl": "https://music.apple.com/us/album/blinding-lights/1488408555?i=1488408568",
                    }
                ]
            }
        )
        am_direct = macos_media.play_song(
            "Blinding Lights",
            platform="apple_music",
            os_platform="darwin",
            runner=fake_run,
            apple_music_fetcher=lambda _u, _t: itunes_json,
        )
        self.assertTrue(am_direct["ok"])
        self.assertTrue(am_direct["directUrl"])
        self.assertEqual(am_direct["resolver"], "itunes_search_api")
        self.assertEqual(
            am_direct["url"],
            "https://music.apple.com/us/album/blinding-lights/1488408555?i=1488408568",
        )


if __name__ == "__main__":
    unittest.main()
