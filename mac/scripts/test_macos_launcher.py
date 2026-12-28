import unittest
import tempfile
from pathlib import Path
import subprocess

from scripts import macos_launcher


class TestMacOSLauncher(unittest.TestCase):
    def test_open_url_uses_macos_open_without_shell(self):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append((cmd, kwargs))
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        res = macos_launcher.launch_target(
            "url",
            "youtube.com",
            "YouTube",
            platform="darwin",
            runner=fake_run,
            browser_opener=lambda _: False,
        )

        self.assertTrue(res["ok"])
        self.assertEqual(res["confirmation"], "Opening YouTube")
        self.assertEqual(res["launchedVia"], "macos_open")
        self.assertEqual(len(calls), 1)
        cmd, kwargs = calls[0]
        self.assertEqual(cmd, ["open", "https://youtube.com"])
        self.assertNotIn("shell", kwargs)

    def test_open_url_falls_back_to_webbrowser_when_open_fails(self):
        fallback_urls = []

        def failing_run(cmd, **kwargs):
            raise subprocess.CalledProcessError(1, cmd, stderr="open failed")

        def fake_browser(url):
            fallback_urls.append(url)
            return True

        res = macos_launcher.launch_target(
            "url",
            "https://github.com",
            "GitHub",
            platform="darwin",
            runner=failing_run,
            browser_opener=fake_browser,
        )

        self.assertTrue(res["ok"])
        self.assertEqual(res["launchedVia"], "webbrowser_fallback")
        self.assertEqual(res["confirmation"], "Opening GitHub")
        self.assertEqual(fallback_urls, ["https://github.com"])

    def test_open_app_uses_open_dash_a_and_resolves_alias(self):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append((cmd, kwargs))
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        res = macos_launcher.launch_target(
            "app",
            "chrome",
            platform="darwin",
            runner=fake_run,
        )

        self.assertTrue(res["ok"])
        self.assertEqual(res["displayName"], "Google Chrome")
        self.assertEqual(res["confirmation"], "Opening Google Chrome")
        self.assertEqual(calls[0][0], ["open", "-a", "Google Chrome"])
        self.assertNotIn("shell", calls[0][1])

    def test_open_app_handles_not_found_cleanly(self):
        def failing_run(cmd, **kwargs):
            raise subprocess.CalledProcessError(
                1, cmd, stderr="Unable to find application named 'NonExistentApp'"
            )

        res = macos_launcher.launch_target(
            "app",
            "NonExistentApp",
            platform="darwin",
            runner=failing_run,
        )

        self.assertFalse(res["ok"])
        self.assertFalse(res["launched"])
        self.assertIn("Unable to find application", res["error"])

    def test_open_file_resolves_safe_home_path_and_blocks_sensitive_or_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_home = Path(tmp)
            downloads = fake_home / "Downloads"
            downloads.mkdir()
            pdf = downloads / "report.pdf"
            pdf.write_bytes(b"%PDF-1.4\n")

            calls = []

            def fake_run(cmd, **kwargs):
                calls.append((cmd, kwargs))
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

            res = macos_launcher.launch_target(
                "file",
                "report.pdf",
                platform="darwin",
                runner=fake_run,
                home_dir=fake_home,
            )

            self.assertTrue(res["ok"])
            self.assertEqual(res["confirmation"], "Opened report.pdf")
            self.assertEqual(calls[0][0], ["open", str(pdf.resolve())])

            with self.assertRaises(FileNotFoundError):
                macos_launcher.launch_target(
                    "file",
                    "missing.pdf",
                    platform="darwin",
                    runner=fake_run,
                    home_dir=fake_home,
                )

            with self.assertRaises(ValueError):
                macos_launcher.launch_target(
                    "file",
                    "~/.ssh/id_rsa",
                    platform="darwin",
                    runner=fake_run,
                    home_dir=fake_home,
                )

            with self.assertRaises(ValueError):
                macos_launcher.launch_target(
                    "file",
                    "../../etc/passwd",
                    platform="darwin",
                    runner=fake_run,
                    home_dir=fake_home,
                )

    def test_rejects_flag_and_shell_injection(self):
        with self.assertRaises(ValueError):
            macos_launcher.validate_app_name("-e /etc/passwd")
        with self.assertRaises(ValueError):
            macos_launcher.validate_app_name("Safari; rm -rf /")
        with self.assertRaises(ValueError):
            macos_launcher.validate_url("javascript:alert(1)")
        with self.assertRaises(ValueError):
            macos_launcher.validate_url("-a Safari")


if __name__ == "__main__":
    unittest.main()
