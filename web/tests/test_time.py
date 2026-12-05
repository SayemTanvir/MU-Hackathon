"""Run with uv run pytest web/tests/test_time.py."""

import os
import subprocess
from pathlib import Path

WEB = Path(__file__).resolve().parents[1]


def test_console_displays_bangladesh_time_across_midnight(tmp_path):
    subprocess.run(
        [
            str(WEB / "node_modules" / ".bin" / "tsc"),
            "--ignoreConfig",
            "--target",
            "es2023",
            "--module",
            "esnext",
            "--outDir",
            str(tmp_path),
            str(WEB / "src" / "time.ts"),
        ],
        cwd=WEB,
        check=True,
    )
    compiled = (tmp_path / "time.js").rename(tmp_path / "time.mjs")
    subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            """
            import assert from 'node:assert/strict';
            const { fmtDateTime, fmtShortTime, fmtTime } = await import(process.argv[1]);
            const utc = '2026-12-04T18:27:04.019692+00:00';
            const dhaka = '2026-12-05T00:27:04.019692+06:00';
            assert.equal(fmtTime(utc), '00:27:04');
            assert.equal(fmtTime(dhaka), '00:27:04');
            assert.equal(fmtTime('2026-12-04T18:27:04'), '00:27:04');
            assert.equal(fmtTime('2026-12-04T18:00:00Z'), '00:00:00');
            assert.equal(fmtShortTime(utc), '00:27');
            assert.equal(fmtDateTime(utc), '05 Dec 2026, 00:27:04');
            assert.equal(fmtTime(null), '–');
            assert.equal(fmtTime('invalid'), '–');
            """,
            compiled.as_uri(),
        ],
        env={**os.environ, "TZ": "America/Los_Angeles"},
        cwd=WEB,
        check=True,
    )
