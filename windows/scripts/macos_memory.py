#!/usr/bin/env python3
"""
Myraa Permanent Local Memory System (~/.mayra/memory/).

Stores:
  - turns.jsonl: Append-only user/assistant turn store with timestamp, session_id, and tags.
  - facts.json: Deduplicated durable preferences & decisions with updated_at.
  - index.sqlite: SQLite FTS5 hybrid search index over facts + turns.
  - settings.json: Pause-memory toggle and privacy settings.

Privacy Guardrails:
  - Automatically scrubs/blocks secrets, API keys, tokens, passwords, OTPs, private keys, and card numbers.
  - Supports `/forget <topic>` across facts.json, turns.jsonl, and SQLite FTS5.
  - Supports pause-memory toggle so nothing is persisted while paused.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sqlite3
import sys
import uuid
from pathlib import Path
from typing import Any

# Patterns for sensitive secrets that MUST NEVER be written to disk
SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)"),
    re.compile(r"\bAIza[0-9A-Za-z\-_]{30,}\b"),  # Google API keys
    re.compile(r"\bsk-[A-Za-z0-9\-_]{20,}\b"),  # OpenAI / Anthropic / similar API keys
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"),  # GitHub tokens
    re.compile(r"\bxox[baprs]-[A-Za-z0-9\-]{10,}\b"),  # Slack tokens
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),  # AWS Access Key ID
    re.compile(r"\bBearer\s+[A-Za-z0-9\-_\.=]{16,}\b", re.IGNORECASE),
    re.compile(
        r"\b(password|passwd|pwd|api[_\s-]?key|access[_\s-]?token|refresh[_\s-]?token|auth[_\s-]?token|secret[_\s-]?key|client[_\s-]?secret|cvv|otp|pin)\s*(?:is|hai|=|:)\s*['\"]?([^\s,;'\"]{4,})['\"]?",
        re.IGNORECASE,
    ),
    re.compile(r"\b(?:\d[ -]*?){13,19}\b"),  # Credit/debit card numbers
)

# Explicit remember triggers (English + Hindi/Hinglish)
EXPLICIT_REMEMBER_RE = re.compile(
    r"(?:\bremember(?:\s+that|\s+this)?\b|\byaad\s+r(?:a)?kh(?:na|o|lo)?\b|याद\s+रख(?:ना|ो|लो)?|मेरा\s+.*?\s+याद\s+रख)",
    re.IGNORECASE,
)

# Lightweight durable preference/fact patterns for automatic local extraction
AUTO_FACT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("identity", re.compile(r"\b(?:my name is|call me|mera naam)\s+([A-Za-z\u0900-\u097F][A-Za-z\u0900-\u097F\s]{1,36}?)(?:\s+hai)?(?:[.!?,]|$)", re.I)),
    ("preference", re.compile(r"\b(?:i prefer|i always use|my default (?:browser|editor|music app) is|my favorite\s+[a-z\s]{1,24}\s+is)\s+([^.!?\n]{2,80})", re.I)),
    ("preference", re.compile(r"\b(?:mera\s+fav(?:ourite|orite)\s+\w+\s+[^.!?\n]{2,60}|mujhe\s+[^.!?\n]{2,50}\s+pasand\s+hai)", re.I)),
    ("location", re.compile(r"\b(?:i live in|i am from|main\s+[^.!?\n]{2,30}\s+mein\s+rehta\s+hoon)\s*([^.!?\n]{0,40})", re.I)),
    ("decision", re.compile(r"\b(?:we decided|let'?s always|from now on|aaj se)\s+([^.!?\n]{4,100})", re.I)),
)

TOKEN_RE = re.compile(r"[a-zA-Z0-9\u0900-\u097F]{2,}")
STOP_WORDS = frozenset(
    {
        "the", "is", "are", "was", "were", "and", "or", "for", "to", "of", "in", "on", "at",
        "my", "me", "i", "you", "it", "this", "that", "what", "when", "where", "how", "hai",
        "mera", "meri", "mere", "ko", "ka", "ki", "ke", "se", "par", "pe", "main", "tum",
        "yaad", "rakh", "rkh", "remember", "please", "karo", "kar", "do",
    }
)


def now_iso() -> str:
    return dt.datetime.now(tz=dt.timezone.utc).isoformat()


def default_memory_dir(user_id: str | None = None) -> Path:
    base = Path.home() / ".mayra" / "memory"
    if user_id:
        clean = str(user_id).strip().lower()
        if re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", clean):
            return base / "users" / clean
        if clean == "guest":
            return base / "users" / "guest"
    return base


def scrub_secrets(text: str) -> tuple[str, bool]:
    """
    Redacts any detected API keys, tokens, passwords, OTPs, private keys, or card numbers
    before persisting to disk. Returns (scrubbed_text, had_secret).
    """
    if not text:
        return "", False
    had_secret = False
    result = text
    for pattern in SECRET_PATTERNS:
        if pattern.search(result):
            had_secret = True
            if pattern.groups >= 2:
                # Preserve label (e.g. "password =") while redacting value
                result = pattern.sub(lambda m: f"{m.group(1)}=[REDACTED_SECRET]", result)
            else:
                result = pattern.sub("[REDACTED_SECRET]", result)
    return result, had_secret


def _tokenize(text: str) -> set[str]:
    return {
        tok.lower()
        for tok in TOKEN_RE.findall(text or "")
        if tok.lower() not in STOP_WORDS
    }


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    union = len(a | b)
    return inter / union if union else 0.0


def _fts5_query(raw_query: str) -> str:
    tokens = [tok for tok in TOKEN_RE.findall(raw_query or "") if tok.lower() not in STOP_WORDS]
    if not tokens:
        tokens = TOKEN_RE.findall(raw_query or "")
    # Prefix-OR query safely quoted for SQLite FTS5
    cleaned = [re.sub(r'["\'*^()\-:]', "", tok) for tok in tokens[:10]]
    cleaned = [tok for tok in cleaned if len(tok) >= 2]
    if not cleaned:
        return ""
    return " OR ".join(f'"{tok}"*' for tok in cleaned)


class LocalMemoryStore:
    def __init__(self, memory_dir: Path | str | None = None):
        self.memory_dir = Path(memory_dir).expanduser().resolve() if memory_dir else default_memory_dir()
        self.turns_path = self.memory_dir / "turns.jsonl"
        self.facts_path = self.memory_dir / "facts.json"
        self.settings_path = self.memory_dir / "settings.json"
        self.db_path = self.memory_dir / "index.sqlite"
        self._ensure_storage()

    def _ensure_storage(self) -> None:
        self.memory_dir.mkdir(parents=True, exist_ok=True)
        if not self.facts_path.exists():
            self.facts_path.write_text("[]\n", encoding="utf-8")
        if not self.settings_path.exists():
            self.settings_path.write_text(
                json.dumps({"paused": False, "updated_at": now_iso()}, indent=2) + "\n",
                encoding="utf-8",
            )
        conn = self._connect_db()
        try:
            conn.execute(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
                    item_id UNINDEXED,
                    kind UNINDEXED,
                    text,
                    tags,
                    timestamp UNINDEXED
                )
                """
            )
            conn.commit()
        finally:
            conn.close()

    def _connect_db(self) -> sqlite3.Connection:
        return sqlite3.connect(str(self.db_path), timeout=5.0)

    def _load_settings(self) -> dict[str, Any]:
        try:
            return json.loads(self.settings_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {"paused": False, "updated_at": now_iso()}

    def is_paused(self) -> bool:
        return bool(self._load_settings().get("paused", False))

    def set_paused(self, paused: bool) -> dict[str, Any]:
        settings = {"paused": bool(paused), "updated_at": now_iso()}
        self.settings_path.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
        return {"ok": True, **settings}

    def _load_facts(self) -> list[dict[str, Any]]:
        try:
            data = json.loads(self.facts_path.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except (OSError, json.JSONDecodeError):
            return []

    def _save_facts(self, facts: list[dict[str, Any]]) -> None:
        self.facts_path.write_text(
            json.dumps(facts, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    def _load_turns(self) -> list[dict[str, Any]]:
        if not self.turns_path.exists():
            return []
        out: list[dict[str, Any]] = []
        try:
            for line in self.turns_path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
        except OSError:
            return []
        return out

    def _index_fts(self, item_id: str, kind: str, text: str, tags: list[str], timestamp: str) -> None:
        conn = self._connect_db()
        try:
            conn.execute("DELETE FROM memory_fts WHERE item_id = ?", (item_id,))
            conn.execute(
                "INSERT INTO memory_fts (item_id, kind, text, tags, timestamp) VALUES (?, ?, ?, ?, ?)",
                (item_id, kind, text, " ".join(tags), timestamp),
            )
            conn.commit()
        finally:
            conn.close()

    def _rebuild_fts(self, facts: list[dict[str, Any]], turns: list[dict[str, Any]]) -> None:
        conn = self._connect_db()
        try:
            conn.execute("DELETE FROM memory_fts")
            for f in facts:
                conn.execute(
                    "INSERT INTO memory_fts (item_id, kind, text, tags, timestamp) VALUES (?, ?, ?, ?, ?)",
                    (
                        str(f.get("id", "")),
                        "fact",
                        str(f.get("fact", "")),
                        " ".join(f.get("tags", [])),
                        str(f.get("updated_at", "")),
                    ),
                )
            for t in turns:
                conn.execute(
                    "INSERT INTO memory_fts (item_id, kind, text, tags, timestamp) VALUES (?, ?, ?, ?, ?)",
                    (
                        str(t.get("id", "")),
                        "turn",
                        str(t.get("text", "")),
                        " ".join(t.get("tags", [])),
                        str(t.get("timestamp", "")),
                    ),
                )
            conn.commit()
        finally:
            conn.close()

    def upsert_fact(
        self,
        fact_text: str,
        *,
        key: str | None = None,
        category: str = "preference",
        tags: list[str] | None = None,
    ) -> dict[str, Any]:
        if self.is_paused():
            return {"ok": True, "skipped": True, "reason": "memory_paused"}

        cleaned_raw = (fact_text or "").strip()
        if not cleaned_raw:
            return {"ok": False, "error": "Fact text cannot be empty."}

        scrubbed, had_secret = scrub_secrets(cleaned_raw)
        if had_secret and "[REDACTED_SECRET]" in scrubbed:
            # Never store secrets/tokens/passwords inside durable facts.json!
            return {
                "ok": True,
                "skipped": True,
                "reason": "secret_excluded",
                "message": "Sensitive secret/password/token excluded from local memory.",
            }

        facts = self._load_facts()
        norm_key = (key or "").strip().lower()
        new_tokens = _tokenize(scrubbed)
        ts = now_iso()
        tag_list = sorted({str(t).strip().lower() for t in (tags or [category]) if str(t).strip()})

        # Deduplicate by exact key OR high token Jaccard overlap
        existing_idx: int | None = None
        for idx, item in enumerate(facts):
            if norm_key and str(item.get("key", "")).strip().lower() == norm_key:
                existing_idx = idx
                break
            if str(item.get("fact", "")).strip().lower() == scrubbed.lower():
                existing_idx = idx
                break
            if _jaccard(_tokenize(str(item.get("fact", ""))), new_tokens) >= 0.72:
                existing_idx = idx
                break

        if existing_idx is not None:
            record = facts[existing_idx]
            record["fact"] = scrubbed
            record["category"] = category or record.get("category", "preference")
            if norm_key:
                record["key"] = norm_key
            merged_tags = sorted(set(record.get("tags", [])) | set(tag_list))
            record["tags"] = merged_tags
            record["updated_at"] = ts
            fact_id = str(record.get("id") or f"fact_{uuid.uuid4().hex[:10]}")
            record["id"] = fact_id
            action = "updated"
        else:
            fact_id = f"fact_{uuid.uuid4().hex[:10]}"
            record = {
                "id": fact_id,
                "key": norm_key or f"{category}_{fact_id[-6:]}",
                "fact": scrubbed,
                "category": category,
                "tags": tag_list,
                "updated_at": ts,
            }
            facts.append(record)
            action = "created"

        self._save_facts(facts)
        self._index_fts(fact_id, "fact", scrubbed, record["tags"], ts)
        return {"ok": True, "action": action, "fact": record}

    def extract_local_facts(self, text: str) -> list[dict[str, Any]]:
        """
        Deterministically extracts explicit (`yaad rkh` / `remember`) and durable preference facts.
        """
        extracted: list[dict[str, Any]] = []
        if not text:
            return extracted

        scrubbed, had_secret = scrub_secrets(text)
        if had_secret and "[REDACTED_SECRET]" in scrubbed:
            return extracted

        if EXPLICIT_REMEMBER_RE.search(text):
            cleaned_explicit = re.sub(
                r"^(?:hey\s+myraa[,!\s]*|myraa[,!\s]*|please\s+)?(?:remember(?:\s+that|\s+this)?|yaad\s+r(?:a)?kh(?:na|o|lo)?|याद\s+रख(?:ना|ो|लो)?)\s*[:,-]?\s*",
                "",
                text.strip(),
                flags=re.IGNORECASE,
            ).strip()
            if len(cleaned_explicit) >= 4:
                res = self.upsert_fact(
                    cleaned_explicit,
                    category="explicit",
                    tags=["explicit", "remember"],
                )
                if res.get("fact"):
                    extracted.append(res["fact"])
            return extracted

        for category, pattern in AUTO_FACT_PATTERNS:
            m = pattern.search(text)
            if m:
                snippet = m.group(0).strip(" .,:;")
                if len(snippet) >= 6:
                    res = self.upsert_fact(snippet, category=category, tags=[category])
                    if res.get("fact"):
                        extracted.append(res["fact"])
        return extracted

    def append_turn(
        self,
        session_id: str,
        role: str,
        text: str,
        *,
        tags: list[str] | None = None,
    ) -> dict[str, Any]:
        if self.is_paused():
            return {"ok": True, "skipped": True, "reason": "memory_paused"}

        cleaned = (text or "").strip()
        if not cleaned:
            return {"ok": False, "error": "Turn text cannot be empty."}

        scrubbed, had_secret = scrub_secrets(cleaned)
        role_norm = "assistant" if role.strip().lower() in ("assistant", "model", "myraa") else "user"
        turn_id = f"turn_{uuid.uuid4().hex[:12]}"
        ts = now_iso()
        tag_list = sorted({str(t).strip().lower() for t in (tags or []) if str(t).strip()})
        if had_secret and "redacted" not in tag_list:
            tag_list.append("redacted")

        record = {
            "id": turn_id,
            "session_id": (session_id or "default").strip(),
            "role": role_norm,
            "text": scrubbed,
            "tags": tag_list,
            "timestamp": ts,
        }

        with self.turns_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")

        self._index_fts(turn_id, "turn", scrubbed, tag_list, ts)

        extracted_facts: list[dict[str, Any]] = []
        if role_norm == "user" and not had_secret:
            extracted_facts = self.extract_local_facts(cleaned)

        return {
            "ok": True,
            "turn": record,
            "secretRedacted": had_secret,
            "extractedFacts": extracted_facts,
        }

    def recall_memory(self, query: str = "", k: int = 6) -> dict[str, Any]:
        """
        Hybrid recall combining SQLite FTS5 BM25 + facts.json keyword match + recent turns.
        Returns top `k` relevant snippets and a compact `promptSnippet` ready for system prompt injection.
        """
        limit = max(1, min(20, int(k or 6)))
        facts = self._load_facts()
        turns = self._load_turns()
        q_tokens = _tokenize(query)

        scored: dict[str, dict[str, Any]] = {}

        # 1. SQLite FTS5 search across facts + turns
        fts_expr = _fts5_query(query)
        if fts_expr:
            conn = self._connect_db()
            try:
                rows = conn.execute(
                    """
                    SELECT item_id, kind, text, tags, timestamp, bm25(memory_fts) AS rank
                    FROM memory_fts
                    WHERE memory_fts MATCH ?
                    ORDER BY rank ASC
                    LIMIT ?
                    """,
                    (fts_expr, limit * 3),
                ).fetchall()
                for item_id, kind, text, tags_str, ts, rank in rows:
                    # SQLite bm25 returns negative numbers where smaller is better
                    bm25_score = max(0.1, min(10.0, abs(float(rank or 0)) + 1.0))
                    boost = 1.6 if kind == "fact" else 1.0
                    scored[item_id] = {
                        "id": item_id,
                        "kind": kind,
                        "text": text,
                        "tags": tags_str.split() if tags_str else [],
                        "timestamp": ts,
                        "score": round(bm25_score * boost, 4),
                        "source": "fts5",
                    }
            except sqlite3.OperationalError:
                pass
            finally:
                conn.close()

        # 2. Facts boost & direct keyword overlap from facts.json
        for f in reversed(facts):
            fid = str(f.get("id", ""))
            ftext = str(f.get("fact", ""))
            overlap = len(_tokenize(ftext) & q_tokens) if q_tokens else 0
            base_fact_score = (2.2 + overlap * 1.4) if q_tokens else 1.8
            if fid in scored:
                scored[fid]["score"] = round(scored[fid]["score"] + base_fact_score, 4)
                scored[fid]["category"] = f.get("category", "preference")
            elif not q_tokens or overlap > 0 or f.get("category") == "explicit":
                scored[fid] = {
                    "id": fid,
                    "kind": "fact",
                    "text": ftext,
                    "category": f.get("category", "preference"),
                    "tags": f.get("tags", []),
                    "timestamp": f.get("updated_at", ""),
                    "score": round(base_fact_score, 4),
                    "source": "facts",
                }

        # 3. Recent turns recency backfill (last 10 turns)
        recent_turns = turns[-10:]
        for idx, t in enumerate(recent_turns):
            tid = str(t.get("id", ""))
            ttext = str(t.get("text", ""))
            recency_bonus = 0.25 + (idx / max(1, len(recent_turns))) * 0.75
            if tid in scored:
                scored[tid]["score"] = round(scored[tid]["score"] + recency_bonus, 4)
                scored[tid]["role"] = t.get("role", "user")
                scored[tid]["session_id"] = t.get("session_id", "")
            elif not q_tokens or (_tokenize(ttext) & q_tokens):
                scored[tid] = {
                    "id": tid,
                    "kind": "turn",
                    "role": t.get("role", "user"),
                    "session_id": t.get("session_id", ""),
                    "text": ttext,
                    "tags": t.get("tags", []),
                    "timestamp": t.get("timestamp", ""),
                    "score": round(recency_bonus, 4),
                    "source": "recent",
                }

        ranked = sorted(
            scored.values(),
            key=lambda item: (item["score"], item.get("timestamp", "")),
            reverse=True,
        )[:limit]

        lines: list[str] = []
        for item in ranked:
            if item["kind"] == "fact":
                lines.append(f"- [Fact] {item['text']}")
            else:
                speaker = "User" if item.get("role") == "user" else "Myraa"
                lines.append(f"- [{speaker}] {item['text']}")

        prompt_snippet = (
            "Relevant Local Memory (~/.mayra/memory):\n" + "\n".join(lines)
            if lines
            else ""
        )
        return {
            "ok": True,
            "query": query,
            "k": limit,
            "paused": self.is_paused(),
            "count": len(ranked),
            "items": ranked,
            "promptSnippet": prompt_snippet,
        }

    def forget_topic(self, topic: str) -> dict[str, Any]:
        """Removes all facts and turns matching `topic` from facts.json, turns.jsonl, and SQLite FTS5."""
        cleaned = (topic or "").strip().lower()
        if not cleaned or len(cleaned) < 2:
            return {"ok": False, "error": "Please provide a topic (at least 2 characters) to forget."}

        topic_tokens = _tokenize(cleaned)

        def matches(text: str, tags: list[str]) -> bool:
            hay = (text + " " + " ".join(tags)).lower()
            if cleaned in hay:
                return True
            if topic_tokens and topic_tokens.issubset(_tokenize(hay)):
                return True
            return False

        facts = self._load_facts()
        kept_facts = [
            f for f in facts
            if not matches(f"{f.get('key', '')} {f.get('fact', '')}", f.get("tags", []))
        ]
        removed_facts = len(facts) - len(kept_facts)
        self._save_facts(kept_facts)

        turns = self._load_turns()
        kept_turns = [
            t for t in turns
            if not matches(str(t.get("text", "")), t.get("tags", []))
        ]
        removed_turns = len(turns) - len(kept_turns)
        if kept_turns:
            self.turns_path.write_text(
                "\n".join(json.dumps(t, ensure_ascii=False) for t in kept_turns) + "\n",
                encoding="utf-8",
            )
        elif self.turns_path.exists():
            self.turns_path.write_text("", encoding="utf-8")

        self._rebuild_fts(kept_facts, kept_turns)

        return {
            "ok": True,
            "topic": topic.strip(),
            "removedFacts": removed_facts,
            "removedTurns": removed_turns,
            "remainingFacts": len(kept_facts),
            "remainingTurns": len(kept_turns),
        }

    def get_status(self) -> dict[str, Any]:
        facts = self._load_facts()
        turns = self._load_turns()
        return {
            "ok": True,
            "memoryDir": str(self.memory_dir),
            "paused": self.is_paused(),
            "factCount": len(facts),
            "turnCount": len(turns),
            "facts": facts[-25:],
        }


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa permanent local memory CLI.")
    parser.add_argument("action", choices=("status", "append-turn", "remember", "recall", "forget", "pause"))
    parser.add_argument("--payload", default="{}", help="JSON payload")
    args = parser.parse_args()

    try:
        payload = json.loads(args.payload or "{}")
    except json.JSONDecodeError as exc:
        print(json.dumps({"ok": False, "error": f"Invalid JSON: {exc}"}))
        return 1

    raw_uid = payload.get("user_id")
    user_id = str(raw_uid).strip() if isinstance(raw_uid, str) and raw_uid.strip() else None
    store = LocalMemoryStore(memory_dir=default_memory_dir(user_id))
    if args.action == "status":
        res = store.get_status()
    elif args.action == "append-turn":
        res = store.append_turn(
            str(payload.get("session_id", "default")),
            str(payload.get("role", "user")),
            str(payload.get("text", "")),
            tags=payload.get("tags") if isinstance(payload.get("tags"), list) else None,
        )
    elif args.action == "remember":
        res = store.upsert_fact(
            str(payload.get("fact", payload.get("text", ""))),
            key=payload.get("key"),
            category=str(payload.get("category", "preference")),
            tags=payload.get("tags") if isinstance(payload.get("tags"), list) else None,
        )
    elif args.action == "recall":
        res = store.recall_memory(
            str(payload.get("query", "")),
            k=int(payload.get("k", 6)),
        )
    elif args.action == "forget":
        res = store.forget_topic(str(payload.get("topic", "")))
    elif args.action == "pause":
        res = store.set_paused(bool(payload.get("paused", False)))
    else:
        res = {"ok": False, "error": f"Unknown action: {args.action}"}

    print(json.dumps(res, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
