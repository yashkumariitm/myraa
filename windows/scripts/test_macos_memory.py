import tempfile
import unittest
from pathlib import Path

from scripts import macos_memory


class TestMacOSMemory(unittest.TestCase):
    def test_append_turns_extract_facts_dedup_and_hybrid_recall(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = macos_memory.LocalMemoryStore(Path(tmp))

            # Explicit remember (Hindi/Hinglish)
            r1 = store.append_turn(
                "sess_1",
                "user",
                "yaad rkh meri favourite chai masala chai hai",
                tags=["drink", "preference"],
            )
            self.assertTrue(r1["ok"])
            self.assertEqual(len(r1["extractedFacts"]), 1)

            # Duplicate fact updates updated_at without multiplying facts.json
            store.upsert_fact("meri favourite chai masala chai hai", category="preference")
            status = store.get_status()
            self.assertEqual(status["factCount"], 1)
            self.assertEqual(status["turnCount"], 1)

            # Add more turns
            store.append_turn("sess_1", "assistant", "Haan bilkul yaad rakhungi jaan, masala chai!")
            store.append_turn("sess_2", "user", "My default browser is Brave Browser.")

            # Hybrid recall returns relevant top snippets
            recalled = store.recall_memory("masala chai", k=6)
            self.assertTrue(recalled["ok"])
            self.assertGreaterEqual(recalled["count"], 1)
            self.assertIn("masala chai", recalled["promptSnippet"].lower())

            # /forget <topic> purges facts, turns, and FTS index
            forgot = store.forget_topic("masala chai")
            self.assertTrue(forgot["ok"])
            self.assertEqual(forgot["removedFacts"], 1)
            self.assertGreaterEqual(forgot["removedTurns"], 2)

            after = store.recall_memory("masala chai", k=6)
            self.assertNotIn("masala chai", after["promptSnippet"].lower())
            # Unrelated fact survives
            surviving = store.recall_memory("Brave Browser", k=6)
            self.assertIn("brave browser", surviving["promptSnippet"].lower())

    def test_secret_scrubbing_and_pause_memory_toggle(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = macos_memory.LocalMemoryStore(Path(tmp))

            # Secrets/passwords/API keys are NEVER written raw to disk
            secret_turn = store.append_turn(
                "sess_sec",
                "user",
                "My api_key=AIzaSyDummyKey12345678901234567890123 and password=supersecretvalue",
            )
            self.assertTrue(secret_turn["ok"])
            self.assertTrue(secret_turn["secretRedacted"])
            raw_turns = store.turns_path.read_text(encoding="utf-8")
            self.assertNotIn("supersecretvalue", raw_turns)
            self.assertNotIn("AIzaSyDummyKey12345678901234567890123", raw_turns)

            # Facts reject secret payloads outright
            fact_res = store.upsert_fact("password=mybankpass123")
            self.assertTrue(fact_res["skipped"])
            self.assertEqual(store.get_status()["factCount"], 0)

            # Pause memory toggle blocks persistence
            store.set_paused(True)
            paused_res = store.append_turn("sess_p", "user", "Do not save this turn")
            self.assertTrue(paused_res["skipped"])
            self.assertEqual(paused_res["reason"], "memory_paused")
            self.assertEqual(store.get_status()["turnCount"], 1)


if __name__ == "__main__":
    unittest.main()
