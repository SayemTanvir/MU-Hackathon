"""AuditStore adapter on SQLite (WAL). Shared by both API instances and the worker.

Append-only events (event sourcing), an incident projection for fast reads (CQRS), a transactional outbox,
idempotency keys with a unique index, settings, stored observations and heartbeats.
"""

import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, incident_id TEXT, entity_id TEXT,
  kind TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ev_entity ON events(entity_id);
CREATE INDEX IF NOT EXISTS ev_incident ON events(incident_id);
CREATE TABLE IF NOT EXISTS incidents (id TEXT PRIMARY KEY, scenario_key TEXT, state TEXT, severity TEXT,
  updated_at TEXT, doc TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  claimed_by TEXT, claimed_at TEXT, done_at TEXT, note TEXT, not_before TEXT, progress TEXT);
CREATE TABLE IF NOT EXISTS idempotency (key TEXT PRIMARY KEY, outcome TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS observations (key TEXT PRIMARY KEY, raw TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS heartbeats (name TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, n INTEGER NOT NULL);
"""
STALE_CLAIM_SECONDS = 60  # a job claimed by a worker that died is handed out again (idempotency stops doubles)


def _now() -> str:
    return datetime.now(UTC).isoformat()


class SqliteStore:
    def __init__(self, path: str | Path):
        self.path = str(path)
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._local = threading.local()
        self.db.executescript(SCHEMA)  # executescript commits on its own; never inside tx()
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(outbox)")}
        for col in {"not_before", "progress"} - cols:  # databases created before job retries / live progress
            try:
                self.db.execute(f"ALTER TABLE outbox ADD COLUMN {col} TEXT")
            except sqlite3.OperationalError as e:  # both APIs and the worker start at once; one of them wins
                if "duplicate column" not in str(e):
                    raise

    @property
    def db(self) -> sqlite3.Connection:
        c = getattr(self._local, "c", None)
        if c is None:
            c = sqlite3.connect(self.path, timeout=10, isolation_level=None, check_same_thread=False)
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("PRAGMA busy_timeout=10000")
            c.execute("PRAGMA synchronous=NORMAL")
            self._local.c, self._local.depth = c, 0
        return c

    @contextmanager
    def tx(self):
        db = self.db
        if self._local.depth == 0:
            db.execute("BEGIN IMMEDIATE")
        self._local.depth += 1
        try:
            yield db
        except BaseException:
            self._local.depth -= 1
            if self._local.depth == 0:
                db.execute("ROLLBACK")
            raise
        self._local.depth -= 1
        if self._local.depth == 0:
            db.execute("COMMIT")

    def ping(self) -> bool:
        return self.db.execute("SELECT 1").fetchone()[0] == 1

    def writable(self, timeout: float = 0.5) -> bool:
        """Takes the write lock on a fresh connection and rolls back: True only if a write could land now."""
        if not os.access(self.path, os.W_OK):
            return False
        try:
            c = sqlite3.connect(self.path, timeout=timeout, isolation_level=None)
            try:
                c.execute("BEGIN IMMEDIATE")
                c.execute("ROLLBACK")
            finally:
                c.close()
            return True
        except sqlite3.Error:
            return False

    # events
    def append(self, incident_id, entity_id, kind, actor, data) -> dict:
        at = _now()
        cur = self.db.execute("INSERT INTO events(incident_id, entity_id, kind, actor, at, data) VALUES (?,?,?,?,?,?)",
                              (incident_id, entity_id, kind, actor, at, json.dumps(data, default=str)))
        return {"seq": cur.lastrowid, "incident_id": incident_id, "entity_id": entity_id, "kind": kind,
                "actor": actor, "at": at, "data": data}

    def _ev(self, rows) -> list[dict]:
        return [{**dict(r), "data": json.loads(r["data"])} for r in rows]

    def events(self, entity_id=None, incident_id=None) -> list[dict]:
        if entity_id:
            rows = self.db.execute("SELECT * FROM events WHERE entity_id=? OR entity_id LIKE ? OR incident_id=? "
                                   "ORDER BY seq", (entity_id, entity_id + "/%", entity_id)).fetchall()
        elif incident_id:
            rows = self.db.execute("SELECT * FROM events WHERE incident_id=? ORDER BY seq", (incident_id,)).fetchall()
        else:
            rows = self.db.execute("SELECT * FROM events ORDER BY seq DESC LIMIT 500").fetchall()
        return self._ev(rows)

    def iter_events(self):
        yield from self._ev(self.db.execute("SELECT * FROM events ORDER BY seq").fetchall())

    def count_events(self, kind: str) -> int:
        return self.db.execute("SELECT COUNT(*) FROM events WHERE kind=?", (kind,)).fetchone()[0]

    # incident projection
    def get(self, incident_id):
        r = self.db.execute("SELECT doc FROM incidents WHERE id=?", (incident_id,)).fetchone()
        return json.loads(r["doc"]) if r else None

    def put(self, inc: dict) -> None:
        self.db.execute("INSERT INTO incidents(id, scenario_key, state, severity, updated_at, doc) VALUES (?,?,?,?,?,?) "
                        "ON CONFLICT(id) DO UPDATE SET state=excluded.state, severity=excluded.severity, "
                        "updated_at=excluded.updated_at, doc=excluded.doc",
                        (inc["id"], inc["scenario_key"], inc["state"], inc["severity"], inc.get("updated_at"),
                         json.dumps(inc, default=str)))

    def incidents(self) -> list[dict]:
        return [json.loads(r["doc"]) for r in self.db.execute("SELECT doc FROM incidents ORDER BY id").fetchall()]

    def next_id(self, prefix: str) -> str:
        with self.tx():
            self.db.execute("INSERT INTO counters(name, n) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET n = n + 1",
                            (prefix,))
            n = self.db.execute("SELECT n FROM counters WHERE name=?", (prefix,)).fetchone()[0]
        return f"{prefix}-{n:04d}"

    # outbox
    def enqueue(self, kind: str, payload: dict) -> int:
        return self.db.execute("INSERT INTO outbox(kind, payload, created_at) VALUES (?,?,?)",
                               (kind, json.dumps(payload), _now())).lastrowid

    def claim(self, worker: str):
        with self.tx():
            r = self.db.execute(
                "SELECT * FROM outbox WHERE (status='pending' AND (not_before IS NULL OR not_before <= ?)) "
                "OR (status='claimed' AND claimed_at < ?) ORDER BY id LIMIT 1",
                (_now(), datetime.fromtimestamp(datetime.now(UTC).timestamp() - STALE_CLAIM_SECONDS,
                                                UTC).isoformat())
            ).fetchone()
            if not r:
                return None
            self.db.execute("UPDATE outbox SET status='claimed', claimed_by=?, claimed_at=?, attempts=attempts+1 "
                            "WHERE id=?", (worker, _now(), r["id"]))
        return {**dict(r), "payload": json.loads(r["payload"])}

    def release(self, job_id: int, note: str, delay_seconds: float) -> None:
        """Put a job that raised back in the queue; no worker may claim it for delay_seconds."""
        not_before = datetime.fromtimestamp(datetime.now(UTC).timestamp() + delay_seconds, UTC).isoformat()
        self.db.execute("UPDATE outbox SET status='pending', claimed_by=NULL, claimed_at=NULL, not_before=?, "
                        "note=? WHERE id=?", (not_before, note[:500], job_id))

    def finish(self, job_id: int, ok: bool, note: str = "") -> None:
        self.db.execute("UPDATE outbox SET status=?, done_at=?, note=? WHERE id=?",
                        ("done" if ok else "failed", _now(), note[:500], job_id))

    def job(self, job_id: int) -> dict | None:
        """One outbox job, the stages it has reported so far and how many unfinished jobs are ahead of it."""
        r = self.db.execute("SELECT id, kind, status, attempts, note, created_at, done_at, progress FROM outbox "
                            "WHERE id=?", (job_id,)).fetchone()
        if not r:
            return None
        ahead = self.db.execute("SELECT COUNT(*) FROM outbox WHERE id<? AND status IN ('pending','claimed')",
                                (job_id,)).fetchone()[0]
        return {**dict(r), "progress": json.loads(r["progress"] or "[]"), "ahead": ahead}

    def job_progress(self, job_id: int, stage: dict) -> None:
        """Add one stage a running job reached (the page shows them live); a retry starts the list again."""
        stages = json.loads((self.db.execute("SELECT progress FROM outbox WHERE id=?", (job_id,)).fetchone()
                             or {"progress": None})["progress"] or "[]")
        stages = [s for s in stages if s.get("attempt") == stage.get("attempt")] + [stage]
        self.db.execute("UPDATE outbox SET progress=? WHERE id=?", (json.dumps(stages)[:20000], job_id))

    def queue_stats(self) -> dict:
        r = self.db.execute("SELECT COUNT(*) n, MIN(created_at) oldest FROM outbox WHERE status IN "
                            "('pending','claimed')").fetchone()
        age = (datetime.now(UTC) - datetime.fromisoformat(r["oldest"])).total_seconds() if r["oldest"] else 0.0
        failed = self.db.execute("SELECT COUNT(*) FROM outbox WHERE status='failed'").fetchone()[0]
        return {"depth": r["n"], "oldest_age_seconds": round(age, 1), "failed": failed}

    # idempotency
    def idem_get(self, key: str):
        r = self.db.execute("SELECT outcome FROM idempotency WHERE key=?", (key,)).fetchone()
        return json.loads(r["outcome"]) if r else None

    def idem_put(self, key: str, outcome: dict) -> bool:
        self.db.execute("INSERT INTO idempotency(key, outcome, at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET "
                        "outcome=excluded.outcome", (key, json.dumps(outcome, default=str), _now()))
        return True

    # settings, observations, heartbeats
    def setting(self, key: str, default=None):
        r = self.db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(r["value"]) if r else default

    def set_setting(self, key: str, value) -> None:
        self.db.execute("INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET "
                        "value=excluded.value", (key, json.dumps(value, default=str)))

    def save_observation(self, key: str, raw: dict) -> None:
        self.db.execute("INSERT INTO observations(key, raw, at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET "
                        "raw=excluded.raw, at=excluded.at", (key, json.dumps(raw), _now()))

    def observation(self, key: str):
        r = self.db.execute("SELECT raw FROM observations WHERE key=?", (key,)).fetchone()
        return json.loads(r["raw"]) if r else None

    def observation_keys(self) -> list[str]:
        return [r[0] for r in self.db.execute("SELECT key FROM observations ORDER BY key").fetchall()]

    def heartbeat(self, name: str) -> None:
        self.db.execute("INSERT INTO heartbeats(name, at) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET at=excluded.at",
                        (name, _now()))

    def heartbeats(self) -> dict:
        now = datetime.now(UTC)
        return {r["name"]: round((now - datetime.fromisoformat(r["at"])).total_seconds(), 1)
                for r in self.db.execute("SELECT * FROM heartbeats").fetchall()}
