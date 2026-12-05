"""docs/API.md documents every route of the API, so the reference never falls behind the code."""

import re
from pathlib import Path

from twoleaf.app.api import r

DOC = (Path(__file__).resolve().parents[1] / "docs" / "API.md").read_text()
ROW = re.compile(r"^\| (GET|POST|PUT|PATCH|DELETE) \| `([^`]+)` \|", re.MULTILINE)


def documented() -> set[tuple[str, str]]:
    return set(ROW.findall(DOC))


def routes() -> set[tuple[str, str]]:
    return {(m, x.path.replace(":path}", "}")) for x in r.routes for m in x.methods - {"HEAD"}}


def test_every_route_is_documented():
    missing = sorted(routes() - documented())
    assert not missing, f"add these routes to docs/API.md: {missing}"


def test_no_documented_route_is_stale():
    stale = sorted(documented() - routes())
    assert not stale, f"docs/API.md lists routes the API no longer has: {stale}"
