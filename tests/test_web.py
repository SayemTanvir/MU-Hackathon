"""The guided tour points at parts of the page: every step must have its anchor, or the tour silently skips it."""

import re
from pathlib import Path

SRC = Path(__file__).resolve().parent.parent / "web" / "src"


def test_every_tour_step_has_an_anchor_on_the_page():
    tour = (SRC / "Tour.tsx").read_text()
    steps = re.findall(r"target: '([\w-]+)'", tour)
    assert len(steps) >= 6, steps

    pages = "\n".join(p.read_text() for p in SRC.rglob("*.tsx") if p.name != "Tour.tsx")
    # anchors are written as data-tour="x" on an element or tour="x" on a Surface card
    anchors = set(re.findall(r'(?:data-tour|\btour)="([\w-]+)"', pages))
    missing = [s for s in steps if s not in anchors]
    assert not missing, f"tour steps with no anchor on the page: {missing}"
