"""Composition root: reads config/*.yaml and .env, builds the adapters and hands them to the core service."""

import copy
import os
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path

import yaml

from twoleaf.adapters.fixtures import loader
from twoleaf.adapters.reasoning.chain import ReasoningChain
from twoleaf.adapters.remediation.simulated import SimulatedRemediation
from twoleaf.adapters.store.sqlite import SqliteStore
from twoleaf.core.service import IncidentService

ROOT = Path(__file__).resolve().parents[2]
FIXTURE_SETS = {"corrected": ROOT / "fixtures/corrected", "part1": ROOT / "fixtures",
                "variants": ROOT / "fixtures/twoleaf-variants", "advanced": ROOT / "fixtures/advanced",
                "advanced-variants": ROOT / "fixtures/advanced/variants"}


def load_env(path: Path = ROOT / ".env") -> None:
    """KEY=VALUE lines into os.environ (never overrides what the shell already set)."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_CONFIG_NAMES = ("slo", "policy", "agent", "mechanisms")
_config_cache: dict = {}


def read_config() -> dict:
    """The four config files, parsed again only when one of them changes on disk (edits still apply live).
    Parsing on every call cost ~6 ms per incident and made GET /incidents take seconds under load."""
    stamp = tuple((ROOT / f"config/{n}.yaml").stat().st_mtime_ns for n in _CONFIG_NAMES)
    if _config_cache.get("stamp") != stamp:
        _config_cache.update(stamp=stamp, cfg={n: yaml.safe_load((ROOT / f"config/{n}.yaml").read_text())
                                               for n in _CONFIG_NAMES})
    return copy.deepcopy(_config_cache["cfg"])  # callers may adjust their copy


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


@lru_cache(maxsize=1)
def build(db: str | None = None) -> tuple[IncidentService, SqliteStore, ReasoningChain]:
    load_env()
    cfg = read_config()
    store = SqliteStore(db or os.environ.get("TWOLEAF_DB", str(ROOT / "var/twoleaf.db")))
    reasoning = ReasoningChain(cfg["agent"], root=ROOT)

    service = IncidentService(store, SystemClock(), read_config, loader, reasoning,
                              SimulatedRemediation(lambda key: loader.load(store.observation(key))))
    return service, store, reasoning


def fixture_path(scenario: str, reading: str = "corrected") -> Path:
    folder = FIXTURE_SETS.get(reading)
    if folder is None:
        raise KeyError(reading)
    hits = sorted(folder.glob(f"scenario-{scenario}.*json")) + sorted(folder.glob(f"scenario-{scenario}.json")) + \
        sorted(folder.glob(f"{scenario}.json"))  # Part II variants are named by case, not by letter
    if not hits:
        raise FileNotFoundError(scenario)
    return hits[0]
