import tempfile
import unittest
from pathlib import Path

from scripts import code_editor


class TestCodeEditorBridge(unittest.TestCase):
    def test_write_creates_backup_diff_and_opens_with_goto_line(self):
        launched = []

        def fake_launcher(cmd):
            launched.append(cmd)
            return True, "ok"

        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            # First write (new file, no .bak)
            r1 = code_editor.write_code_file(
                "hello.py",
                "print('hello')\n",
                editor="vscode",
                line=1,
                workspace_dir=ws,
                launcher_fn=fake_launcher,
            )
            self.assertTrue(r1["ok"])
            self.assertEqual(r1["action"], "created")
            self.assertFalse(r1["hasBackup"])
            self.assertTrue((ws / "hello.py").exists())
            self.assertTrue(r1["opened"])
            self.assertIn("@@ new file", r1["diffPreview"])

            # Second write (existing file -> saves .bak backup)
            r2 = code_editor.write_code_file(
                "hello.py",
                "print('updated')\nprint('line 2')\n",
                editor="antigravity",
                line=2,
                workspace_dir=ws,
                launcher_fn=fake_launcher,
            )
            self.assertTrue(r2["ok"])
            self.assertEqual(r2["action"], "updated")
            self.assertTrue(r2["hasBackup"])
            self.assertEqual((ws / "hello.py.bak").read_text(encoding="utf-8"), "print('hello')\n")
            self.assertIn("-print('hello')", r2["diffPreview"])
            self.assertIn("+print('updated')", r2["diffPreview"])
            self.assertEqual(r2["editor"], "antigravity")

            # Undo restores .bak content cleanly
            r_undo = code_editor.undo_code_backup("hello.py", workspace_dir=ws)
            self.assertTrue(r_undo["ok"])
            self.assertEqual((ws / "hello.py").read_text(encoding="utf-8"), "print('hello')\n")

    def test_patch_code_file_replaces_exact_snippet_and_rejects_missing_or_ambiguous(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            sample = ws / "app.py"
            sample.write_text("a = 1\nb = 2\nc = 3\n", encoding="utf-8")

            r_ok = code_editor.patch_code_file(
                "app.py",
                "b = 2",
                "b = 42",
                editor="vscode",
                workspace_dir=ws,
                open_editor=False,
            )
            self.assertTrue(r_ok["ok"])
            self.assertEqual(r_ok["line"], 2)
            self.assertEqual(sample.read_text(encoding="utf-8"), "a = 1\nb = 42\nc = 3\n")
            self.assertTrue((ws / "app.py.bak").exists())

            r_missing = code_editor.patch_code_file(
                "app.py",
                "does_not_exist()",
                "x()",
                workspace_dir=ws,
                open_editor=False,
            )
            self.assertFalse(r_missing["ok"])
            self.assertEqual(r_missing["errorCode"], "SNIPPET_NOT_FOUND")

            sample.write_text("dup = 1\ndup = 1\n", encoding="utf-8")
            r_ambig = code_editor.patch_code_file(
                "app.py",
                "dup = 1",
                "dup = 2",
                workspace_dir=ws,
                open_editor=False,
            )
            self.assertFalse(r_ambig["ok"])
            self.assertEqual(r_ambig["errorCode"], "AMBIGUOUS_SNIPPET")

    def test_blocks_sensitive_and_system_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            for bad in (".env.local", "~/.ssh/id_rsa", "/System/Library/foo.py"):
                r = code_editor.write_code_file(bad, "x=1", workspace_dir=ws, open_editor=False)
                self.assertFalse(r["ok"])
                self.assertEqual(r["errorCode"], "INVALID_PATH")


if __name__ == "__main__":
    unittest.main()
