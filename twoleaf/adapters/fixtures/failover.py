"""Two independent paths to one incident's telemetry (statement 14C), behind the Telemetry port.

Preferred: the copy stored in the database at ingest. Backup: a file on disk, written at ingest (uploads) or the
fixture the replay came from. If the preferred path fails, the backup is used and the switch is reported; if both
fail, analysis and remediation stop with TELEMETRY_UNAVAILABLE and /status shows read-only mode.
An operator can take a path down on purpose (POST /chaos) to show the failover live.
"""

import json
import os
from collections.abc import Callable
from pathlib import Path

from twoleaf.adapters.fixtures import loader
from twoleaf.core.errors import TelemetryUnavailable

PATHS = ("database", "file")


class FailoverTelemetry:
    def __init__(self, store, mirror_dir: Path, fixture_for: Callable[[str], Path | None]):
        self.store, self.mirror_dir, self.fixture_for = store, Path(mirror_dir), fixture_for
        self.load = loader.load  # parse a raw document (uploads are checked with it before they are stored)

    def mirror(self, key: str, raw: dict) -> None:
        """The backup copy, written beside the database copy at ingest (atomic rename)."""
        self.mirror_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.mirror_dir / f".{key}.tmp"
        tmp.write_text(json.dumps(raw))
        os.replace(tmp, self.mirror_dir / f"{key}.json")

    def _read(self, path: str, key: str) -> dict:
        if path == "database":
            raw = self.store.observation(key)
            if raw is None:
                raise LookupError("no stored observations")
            return raw
        f = self.mirror_dir / f"{key}.json"
        f = f if f.exists() else self.fixture_for(key)
        if f is None or not f.exists():
            raise LookupError("no file copy")
        return json.loads(f.read_text())

    def health(self) -> dict:
        down = set(self.store.setting("chaos_telemetry_down", []) or [])
        return {p: "down (fault injected)" if p in down else "up" for p in PATHS}

    def fetch(self, key: str) -> tuple[dict, dict]:
        """(parsed telemetry, {"path": used, "failed": [why each earlier path failed]})."""
        down, failed = set(self.store.setting("chaos_telemetry_down", []) or []), []
        for p in PATHS:
            if p in down:
                failed.append(f"{p}: down (fault injected)")
                continue
            try:
                return loader.load(self._read(p, key)), {"path": p, "failed": failed}
            except (OSError, LookupError, ValueError, KeyError, TypeError) as e:
                failed.append(f"{p}: {type(e).__name__}: {e}")
        raise TelemetryUnavailable("both telemetry paths failed: analysis stops, read-only mode",
                                   {"key": key, "failed": failed, "mode": "read-only"})
