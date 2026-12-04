"""Hexagonal rule (AGENTS.md §3): twoleaf/core imports only the stdlib and itself."""

import ast
import sys
from pathlib import Path

CORE = Path(__file__).resolve().parents[1] / "twoleaf" / "core"


def forbidden_imports(source: str) -> list[str]:
    bad = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            names = [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            if node.level:  # relative import inside core
                continue
            names = [node.module or ""]
        else:
            continue
        for name in names:
            top = name.split(".")[0]
            if top in sys.stdlib_module_names:
                continue
            if name == "twoleaf.core" or name.startswith("twoleaf.core."):
                continue
            bad.append(name)
    return bad


def test_core_imports_only_stdlib_and_itself():
    offenders = {
        str(p.relative_to(CORE)): bad
        for p in CORE.rglob("*.py")
        if (bad := forbidden_imports(p.read_text()))
    }
    assert not offenders, f"core/ must not import frameworks or adapters: {offenders}"


def test_checker_catches_violations():
    assert forbidden_imports("import fastapi") == ["fastapi"]
    assert forbidden_imports("from twoleaf.adapters.store import x") == ["twoleaf.adapters.store"]
    assert forbidden_imports("import json\nfrom . import model\nfrom twoleaf.core import ports") == []
