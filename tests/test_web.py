"""Checks for the tour's page anchors and viewport placement."""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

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


def test_guide_card_stays_in_view_after_drag_and_resize(tmp_path):
    compiler = SRC.parent / "node_modules" / ".bin" / "tsc"
    node = shutil.which("node")
    if not node or not compiler.exists():
        pytest.skip("Node and frontend dependencies are required to test tour placement")

    subprocess.run(
        [str(compiler), "--target", "ES2023", "--module", "commonjs", "--outDir", str(tmp_path),
         str(SRC / "tour-layout.ts")],
        cwd=tmp_path, check=True,
    )
    subprocess.run(
        [node, "-e", """
const assert = require('node:assert/strict')
const { keepTourInView, placeTourCard } = require(process.argv[1])
const desktop = { width: 1280, height: 820 }
const card = { width: 380, height: 300 }

assert.deepEqual(keepTourInView({ x: -35, y: 1300 }, desktop, card), { x: 12, y: 508 })
assert.deepEqual(keepTourInView({ x: 1020, y: -100 }, desktop, card), { x: 888, y: 12 })
assert.deepEqual(placeTourCard({ left: 84, top: 120, bottom: 205 }, desktop, card), { x: 84, y: 219 })
assert.deepEqual(placeTourCard({ left: 84, top: 620, bottom: 740 }, desktop, card), { x: 84, y: 306 })

const phone = { width: 375, height: 812 }
const phoneCard = { width: 351, height: 300 }
const docked = placeTourCard(null, phone, phoneCard)
assert.deepEqual(docked, { x: 12, y: 500 })
assert.deepEqual(keepTourInView({ x: 500, y: 180 }, phone, phoneCard), { x: 12, y: 180 })
assert.deepEqual(keepTourInView(docked, { ...phone, height: 480 }, phoneCard), { x: 12, y: 168 })
""", str(tmp_path / "tour-layout.js")],
        cwd=tmp_path, check=True,
    )
