"""Run with uv run pytest web/tests/test_landing.py."""

import subprocess
from pathlib import Path

WEB = Path(__file__).resolve().parents[1]


def test_landing_links_and_console_bookmarks_share_an_entry_point(tmp_path):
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
            str(WEB / "src" / "entry.ts"),
        ],
        cwd=WEB,
        check=True,
    )
    compiled = (tmp_path / "entry.js").rename(tmp_path / "entry.mjs")
    subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            """
            import assert from 'node:assert/strict';
            const { consoleEntry, CONSOLE_HREF, WORKFLOW_ID } = await import(process.argv[1]);

            const home = new URL('http://localhost/');
            const bookmark = new URL('#incident-from-a-bookmark', home);
            assert.equal(consoleEntry(home.href), null);
            assert.equal(consoleEntry(new URL('#' + WORKFLOW_ID, home).href), null);
            assert.equal(consoleEntry(new URL(CONSOLE_HREF, home).href).searchParams.get('view'), 'console');

            const consoleUrl = consoleEntry(bookmark.href);
            assert.equal(consoleUrl.hash, bookmark.hash);
            consoleUrl.hash = '';
            assert.equal(consoleEntry(consoleUrl.href).searchParams.get('view'), 'console');
            """,
            compiled.as_uri(),
        ],
        cwd=WEB,
        check=True,
    )
