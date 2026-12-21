"""2.6: every module uses the literal ``API = api({...})`` declaration.

The old forms (``_KIT.Api`` / ``_KIT.register`` / ``_DshApi``) are migration-only.
This is a static check plus the factory's own rejection of unknown compact keys.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.kernel.kit import api  # noqa: E402

OLD_FORMS = re.compile(r"^\s*API\s*=\s*(?:_KIT\.(?:Api|register)|_DshApi)\b", re.M)
OLD_NAMES = re.compile(r"^\s*_DshApi\s*=", re.M)


def declared_files() -> list[Path]:
    return sorted(p for p in RUNTIME.rglob("*.py") if "\nAPI = " in p.read_text(encoding="utf-8"))


def test_all_declarations_use_the_factory():
    files = declared_files()
    assert len(files) == 38, len(files)
    for path in files:
        source = path.read_text(encoding="utf-8")
        assert "API = api({" in source, path
        assert not OLD_FORMS.search(source), path
        assert not OLD_NAMES.search(source), path


def test_factory_rejects_unknown_compact_keys():
    with pytest.raises(TypeError, match="unknown keys"):
        api({"version": 1, "ops": {}, "bogus": True})


def test_factory_rejects_unknown_call_arguments():
    with pytest.raises(TypeError, match="unexpected arguments"):
        api({"version": 1, "ops": {}}, 1)
