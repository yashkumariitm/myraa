import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pypdf import PdfWriter

from scripts import macos_backend


class TestMacOSBackend(unittest.TestCase):
    def test_list_or_search_defaults_to_home_when_fda_granted_and_blocks_sensitive_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_home = Path(tmp)
            (fake_home / "Downloads").mkdir()
            (fake_home / "Documents").mkdir()
            (fake_home / ".ssh").mkdir()
            (fake_home / "Library" / "Keychains").mkdir(parents=True)

            (fake_home / "Downloads" / "Q4_Report.pdf").write_bytes(b"%PDF-1.4\n")
            (fake_home / "Documents" / "Project_Notes.md").write_text("notes", encoding="utf-8")
            (fake_home / "Documents" / ".env.local").write_text("SECRET=1", encoding="utf-8")
            (fake_home / ".ssh" / "id_rsa").write_text("PRIVATE", encoding="utf-8")
            (fake_home / "Library" / "Keychains" / "login.keychain-db").write_text(
                "KEYS", encoding="utf-8"
            )

            # With FDA granted and root_dir omitted -> defaults to ~ (fake_home)
            res_fda = macos_backend.list_or_search_files(
                None,
                query=None,
                extensions=None,
                home_dir=fake_home,
                full_disk_access_granted=True,
            )
            self.assertTrue(res_fda["ok"])
            self.assertEqual(Path(res_fda["rootDir"]), fake_home.resolve())
            names = {item["name"] for item in res_fda["files"]}
            self.assertIn("Q4_Report.pdf", names)
            self.assertIn("Project_Notes.md", names)
            # Credentials and hidden keys must never appear
            self.assertNotIn("id_rsa", names)
            self.assertNotIn(".env.local", names)
            self.assertNotIn("login.keychain-db", names)

            # Filter by extension + query
            res_pdf = macos_backend.list_or_search_files(
                None,
                query="q4",
                extensions=["pdf"],
                home_dir=fake_home,
                full_disk_access_granted=True,
            )
            self.assertTrue(res_pdf["ok"])
            self.assertEqual(len(res_pdf["files"]), 1)
            self.assertEqual(res_pdf["files"][0]["name"], "Q4_Report.pdf")

            # Blocking ~/.ssh, ~/Library/Keychains, and /System unless explicitly_approved=True
            blocked_ssh = macos_backend.list_or_search_files(
                "~/.ssh",
                home_dir=fake_home,
                full_disk_access_granted=True,
            )
            self.assertFalse(blocked_ssh["ok"])
            self.assertEqual(blocked_ssh["errorCode"], "INVALID_ROOT")

            blocked_keychain = macos_backend.list_or_search_files(
                "~/Library/Keychains",
                home_dir=fake_home,
                full_disk_access_granted=True,
            )
            self.assertFalse(blocked_keychain["ok"])

            blocked_sys = macos_backend.list_or_search_files(
                "/System",
                home_dir=fake_home,
                full_disk_access_granted=True,
            )
            self.assertFalse(blocked_sys["ok"])

            # Explicit approval permits accessing ~/.ssh if user explicitly approved
            approved_ssh = macos_backend.list_or_search_files(
                "~/.ssh",
                home_dir=fake_home,
                full_disk_access_granted=True,
                explicitly_approved=True,
            )
            self.assertTrue(approved_ssh["ok"])

    def test_permission_error_returns_clear_fda_guidance(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_home = Path(tmp)
            protected = fake_home / "Documents"
            protected.mkdir()

            orig_iterdir = Path.iterdir

            def fake_iterdir(self_path: Path):
                if self_path.resolve() == protected.resolve():
                    raise PermissionError(1, "Operation not permitted", str(self_path))
                return orig_iterdir(self_path)

            with mock.patch.object(Path, "iterdir", fake_iterdir):
                res = macos_backend.list_or_search_files(
                    "~/Documents",
                    home_dir=fake_home,
                )
                self.assertFalse(res["ok"])
                self.assertEqual(res["errorCode"], "PERMISSION_DENIED")
                self.assertIn("Full Disk Access", res["error"])
                self.assertIn("System Settings", res["instructions"])

    def test_read_pdf_text_detects_scanned_pdf_and_supports_ocr_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_home = Path(tmp)
            downloads = fake_home / "Downloads"
            downloads.mkdir()
            blank_pdf = downloads / "scanned_receipt.pdf"

            writer = PdfWriter()
            writer.add_blank_page(width=612, height=792)
            with blank_pdf.open("wb") as fh:
                writer.write(fh)

            # Without OCR fallback: flags isScanned=True and ocrFallbackRecommended=True
            res_scan = macos_backend.read_pdf_text(
                "scanned_receipt.pdf",
                max_pages=5,
                home_dir=fake_home,
            )
            self.assertTrue(res_scan["ok"])
            self.assertEqual(res_scan["totalPages"], 1)
            self.assertTrue(res_scan["isScanned"])
            self.assertTrue(res_scan["ocrFallbackRecommended"])
            self.assertIn("OCR fallback", res_scan["note"])

            # With OCR fallback triggered
            res_ocr = macos_backend.read_pdf_text(
                "scanned_receipt.pdf",
                max_pages=5,
                home_dir=fake_home,
                trigger_ocr_fallback=True,
                ocr_runner=lambda _p, _m: [
                    {"page": 1, "text": "Invoice Total: Rs 4,500 paid via UPI on 21 Dec 2026."}
                ],
            )
            self.assertTrue(res_ocr["ok"])
            self.assertTrue(res_ocr["ocrTriggered"])
            self.assertEqual(res_ocr["extractor"], "macos_vision_ocr")
            self.assertIn("Invoice Total: Rs 4,500", res_ocr["text"])

    def test_chunk_text_for_narration_keeps_chunks_around_400_to_600_chars(self):
        paragraph = (
            "यह रिपोर्ट चौथी तिमाही के मुख्य नतीजों के बारे में बताती है। "
            "कंपनी की कुल आय में इस बार पच्चीस प्रतिशत की शानदार बढ़त देखी गई है, जो उम्मीद से कहीं बेहतर रही। "
            "नए प्रोडक्ट लॉन्च और मोबाइल यूज़र्स की बढ़ती संख्या ने इस ग्रोथ में सबसे बड़ा रोल निभाया है। "
        ) * 5
        chunks = macos_backend.chunk_text_for_narration(paragraph, min_chars=400, max_chars=600)
        self.assertGreaterEqual(len(chunks), 2)
        for chunk in chunks[:-1]:
            self.assertGreaterEqual(len(chunk), 320)
            self.assertLessEqual(len(chunk), 600)
        self.assertLessEqual(len(chunks[-1]), 600)

    def test_organize_folder_by_type_dry_run_collisions_skip_hidden_and_undo(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_home = Path(tmp)
            downloads = fake_home / "Downloads"
            downloads.mkdir()

            # Pre-existing PDFs/report.pdf + PDFs/report_1.pdf to verify _2 collision avoidance
            (downloads / "PDFs").mkdir()
            (downloads / "PDFs" / "report.pdf").write_text("existing-0", encoding="utf-8")
            (downloads / "PDFs" / "report_1.pdf").write_text("existing-1", encoding="utf-8")

            # Loose files covering all 8 by_type categories
            (downloads / "report.pdf").write_text("new-report", encoding="utf-8")
            (downloads / "photo.png").write_bytes(b"PNG")
            (downloads / "clip.mp4").write_bytes(b"MP4")
            (downloads / "notes.docx").write_bytes(b"DOCX")
            (downloads / "backup.zip").write_bytes(b"ZIP")
            (downloads / "song.mp3").write_bytes(b"MP3")
            (downloads / "script.py").write_text("print(1)", encoding="utf-8")
            (downloads / "mystery.xyz").write_text("other", encoding="utf-8")

            # Hidden/system items that MUST be skipped
            (downloads / ".DS_Store").write_bytes(b"DS")
            (downloads / ".env").write_text("SECRET=1", encoding="utf-8")
            (downloads / ".git").mkdir()
            (downloads / "Library").mkdir()

            # 1. Dry-run first: returns planned {source, destination} moves without touching disk
            dry = macos_backend.organize_folder(
                "~/Downloads",
                rules="by_type",
                dry_run=True,
                home_dir=fake_home,
            )
            self.assertTrue(dry["ok"])
            self.assertTrue(dry["dryRun"])
            self.assertEqual(dry["moveCount"], 8)
            self.assertTrue((downloads / "report.pdf").exists())
            self.assertFalse((downloads / "Images").exists())

            # Check collision destination preview for report.pdf -> PDFs/report_2.pdf
            report_plan = next(m for m in dry["moves"] if m["fileName"] == "report.pdf")
            self.assertTrue(report_plan["destination"].endswith("PDFs/report_2.pdf"))

            # 2. Execute (dry_run=False): creates folders, avoids overwrite, writes ~/.mayra/move_logs/<id>.json
            exec_res = macos_backend.organize_folder(
                "~/Downloads",
                rules="by_type",
                dry_run=False,
                home_dir=fake_home,
            )
            self.assertTrue(exec_res["ok"])
            self.assertFalse(exec_res["dryRun"])
            self.assertEqual(exec_res["moveCount"], 8)
            log_id = exec_res["logId"]
            self.assertTrue(log_id)

            log_path = fake_home / ".mayra" / "move_logs" / f"{log_id}.json"
            self.assertTrue(log_path.exists())

            # Verify files moved and existing files untouched
            self.assertEqual(
                (downloads / "PDFs" / "report.pdf").read_text(encoding="utf-8"), "existing-0"
            )
            self.assertEqual(
                (downloads / "PDFs" / "report_2.pdf").read_text(encoding="utf-8"), "new-report"
            )
            self.assertTrue((downloads / "Images" / "photo.png").exists())
            self.assertTrue((downloads / "Videos" / "clip.mp4").exists())
            self.assertTrue((downloads / "Docs" / "notes.docx").exists())
            self.assertTrue((downloads / "Archives" / "backup.zip").exists())
            self.assertTrue((downloads / "Audio" / "song.mp3").exists())
            self.assertTrue((downloads / "Code" / "script.py").exists())
            self.assertTrue((downloads / "Other" / "mystery.xyz").exists())

            # Hidden/system files untouched at root
            self.assertTrue((downloads / ".DS_Store").exists())
            self.assertTrue((downloads / ".env").exists())

            # 3. Undo moves via undo_organize(log_id)
            undo_res = macos_backend.undo_organize(log_id, home_dir=fake_home)
            self.assertTrue(undo_res["ok"])
            self.assertEqual(undo_res["restoredCount"], 8)
            self.assertEqual(
                (downloads / "report.pdf").read_text(encoding="utf-8"), "new-report"
            )
            self.assertTrue((downloads / "photo.png").exists())
            self.assertFalse((downloads / "Images").exists())  # newly created empty dir cleaned up
            self.assertTrue((downloads / "PDFs" / "report.pdf").exists())  # pre-existing dir kept

            # Second undo of same log_id reports ALREADY_UNDONE
            undo_again = macos_backend.undo_organize(log_id, home_dir=fake_home)
            self.assertFalse(undo_again["ok"])
            self.assertEqual(undo_again["errorCode"], "ALREADY_UNDONE")

    def test_organize_folder_by_date_custom_rules_and_protected_path_blocks(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_home = Path(tmp)
            desk = fake_home / "Desktop"
            desk.mkdir()
            (fake_home / ".ssh").mkdir()
            (fake_home / "Library" / "Keychains").mkdir(parents=True)
            (fake_home / "Applications").mkdir()

            f1 = desk / "invoice_dec.pdf"
            f2 = desk / "avatar.jpg"
            f1.write_text("pdf", encoding="utf-8")
            f2.write_text("jpg", encoding="utf-8")

            # Custom mapping
            custom_dry = macos_backend.organize_folder(
                "~/Desktop",
                rules={"Billing": ["*invoice*"], "Snapshots": ["jpg", "png"]},
                dry_run=True,
                home_dir=fake_home,
            )
            self.assertTrue(custom_dry["ok"])
            self.assertEqual(custom_dry["categoryCounts"], {"Billing": 1, "Snapshots": 1})

            # by_date (YYYY-MM)
            date_dry = macos_backend.organize_folder(
                "~/Desktop",
                rules="by_date",
                dry_run=True,
                home_dir=fake_home,
            )
            self.assertTrue(date_dry["ok"])
            self.assertEqual(date_dry["moveCount"], 2)
            for folder_key in date_dry["categoryCounts"]:
                self.assertRegex(folder_key, r"^\d{4}-\d{2}$")

            # Protected / system paths must NEVER be allowed
            for protected_target in (
                "/Applications",
                "~/Applications",
                "/System",
                "~/Library/Keychains",
                "~/.ssh",
            ):
                blocked = macos_backend.organize_folder(
                    protected_target,
                    rules="by_type",
                    dry_run=True,
                    home_dir=fake_home,
                )
                self.assertFalse(
                    blocked["ok"], f"Expected {protected_target} to be blocked"
                )

    def test_organize_folder_streams_events_skips_open_files_and_cancels_safely(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_home = Path(tmp)
            downloads = fake_home / "Downloads"
            downloads.mkdir()
            for name in ("a.pdf", "b.png", "c.mp3", "busy.docx"):
                (downloads / name).write_text(name, encoding="utf-8")
            (downloads / ".DS_Store").write_bytes(b"DS")

            events: list[dict] = []
            busy_path = str((downloads / "busy.docx").resolve())

            res = macos_backend.organize_folder(
                "~/Downloads",
                rules="by_type",
                dry_run=False,
                home_dir=fake_home,
                event_sink=events.append,
                open_files_provider=lambda _d: {busy_path},
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["moveCount"], 3)
            self.assertEqual(res["skippedOpenFiles"], ["busy.docx"])
            self.assertTrue((downloads / "busy.docx").exists())  # open file untouched
            self.assertTrue((downloads / ".DS_Store").exists())

            kinds = [e["event"] for e in events]
            self.assertEqual(kinds[0], "scan_start")
            self.assertEqual(kinds[-1], "scan_complete")
            self.assertIn("scanning_file", kinds)
            moving = [e for e in events if e["event"] == "moving_file"]
            self.assertEqual(len(moving), 3)
            self.assertTrue(all("from" in e and "to" in e for e in moving))
            self.assertEqual(events[-1]["logId"], res["logId"])
            self.assertTrue((fake_home / ".mayra" / "move_logs" / f"{res['logId']}.json").exists())

            # Cancel after first move: still writes undo log for completed moves
            for name in ("d.pdf", "e.pdf", "f.pdf"):
                (downloads / name).write_text(name, encoding="utf-8")
            moved_so_far = {"n": 0}

            def sink(evt: dict) -> None:
                if evt["event"] == "moving_file":
                    moved_so_far["n"] += 1

            cancel_res = macos_backend.organize_folder(
                "~/Downloads",
                rules="by_type",
                dry_run=False,
                home_dir=fake_home,
                event_sink=sink,
                cancel_check=lambda: moved_so_far["n"] >= 1,
                open_files_provider=lambda _d: {busy_path},
            )
            self.assertTrue(cancel_res["ok"])
            self.assertTrue(cancel_res["cancelled"])
            self.assertEqual(cancel_res["moveCount"], 1)
            self.assertTrue(cancel_res["logId"])


if __name__ == "__main__":
    unittest.main()
