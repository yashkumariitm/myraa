import unittest

from scripts import yt_guard as yg


class TestYtGuard(unittest.TestCase):
    def test_blocks_shorts_music_and_unverified_feeds_immediately(self):
        for url in (
            "https://www.youtube.com/shorts/abc123XYZ",
            "https://music.youtube.com/watch?v=abc123XYZ",
            "https://www.youtube.com/",
            "https://www.youtube.com/feed/trending",
            "https://www.youtube.com/gaming",
        ):
            res = yg.check_youtube_video(url, fetcher=lambda *_: None)
            self.assertEqual(res["status"], "BLOCKED", url)

    def test_allows_whitelisted_channels_and_playlists(self):
        cfg = {
            "allowed_yt_channels": ["NeetCode", "IIT Madras BS"],
            "allowed_yt_playlists": ["PL_STUDY_DSA"],
        }
        pl_res = yg.check_youtube_video(
            "https://www.youtube.com/watch?v=xyz123456&list=PL_STUDY_DSA",
            cfg,
            fetcher=lambda *_: None,
        )
        self.assertEqual(pl_res["status"], "ALLOWED")

        ch_res = yg.check_youtube_video(
            "https://www.youtube.com/watch?v=dp123456",
            cfg,
            fetcher=lambda *_: {
                "title": "Dynamic Programming Intro",
                "channel": "NeetCode",
                "category": "Education",
                "description": "DP patterns tutorial",
                "tags": [],
            },
        )
        self.assertEqual(ch_res["status"], "ALLOWED")

    def test_blocks_gaming_music_entertainment(self):
        res = yg.check_youtube_video(
            "https://www.youtube.com/watch?v=game99999",
            fetcher=lambda *_: {
                "title": "Valorant Ranked Clutch Highlights",
                "channel": "RandomGamer",
                "category": "Gaming",
                "description": "Epic match",
                "tags": ["valorant", "gaming"],
            },
        )
        self.assertEqual(res["status"], "BLOCKED")

    def test_allows_verified_study_transcript_and_holds_ambiguous_or_failed_fetch(self):
        edu = yg.check_youtube_video(
            "https://www.youtube.com/watch?v=algo12345",
            fetcher=lambda *_: {
                "title": "Understanding Graphs and BFS",
                "channel": "Unknown Educator",
                "category": "Education",
                "description": "Data structures and algorithms lecture on BFS traversal and time complexity.",
                "tags": ["dsa", "algorithms"],
            },
        )
        self.assertEqual(edu["status"], "ALLOWED")

        # Ambiguous video -> HOLD_FOR_REVIEW with summary
        amb = yg.check_youtube_video(
            "https://www.youtube.com/watch?v=ambig1234",
            fetcher=lambda *_: {
                "title": "A Quick Update About My Week",
                "channel": "Someone Random",
                "category": "",
                "description": "Talking about a few things I tried this week and sharing thoughts.",
                "tags": [],
            },
        )
        self.assertEqual(amb["status"], "HOLD_FOR_REVIEW")
        self.assertIn("Talking about", amb["summary"])

        # Metadata/transcript fetch failure -> MUST be HOLD_FOR_REVIEW (never open-allow!)
        failed = yg.check_youtube_video(
            "https://www.youtube.com/watch?v=offline99",
            fetcher=lambda *_: None,
        )
        self.assertEqual(failed["status"], "HOLD_FOR_REVIEW")
        self.assertIn("Emergency Unlock", failed["reason"])


if __name__ == "__main__":
    unittest.main()
