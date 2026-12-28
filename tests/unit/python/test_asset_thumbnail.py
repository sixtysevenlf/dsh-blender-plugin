"""Task 2.3 unit tests for asset thumbnail receipt generation."""
from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.workflow.asset import thumbs  # noqa: E402


class FakeID:
    def __init__(self, id_type: str = "OBJECT", name: str = "Item"):
        self.id_type = id_type
        self.name = name
        self.preview_calls = 0
        self.preview = None
        self.fail_preview = False

    def asset_generate_preview(self):
        self.preview_calls += 1
        if self.fail_preview:
            raise RuntimeError("preview failed")


def test_generate_thumbnail_success_returns_available_and_ms():
    item = FakeID()
    result = thumbs.generate_thumbnail(item, enabled=True)
    assert item.preview_calls == 1
    assert result["available"] is True
    assert isinstance(result["ms"], (int, float)) and result["ms"] >= 0
    assert "reason" not in result
    assert set(result) <= {"available", "ms", "reason"}


def test_generate_thumbnail_failure_returns_structured_reason_without_raising():
    item = FakeID()
    item.fail_preview = True
    result = thumbs.generate_thumbnail(item, enabled=True)
    assert item.preview_calls == 1
    assert result["available"] is False
    assert isinstance(result["ms"], (int, float))
    assert isinstance(result["reason"], str) and result["reason"]


def test_generate_thumbnail_empty_collection_skips_preview():
    item = SimpleNamespace(id_type="COLLECTION", name="Empty", objects=[], asset_generate_preview=lambda: (_ for _ in ()).throw(AssertionError("must not call")))
    result = thumbs.generate_thumbnail(item, enabled=True)
    assert result["available"] is False
    assert result["reason"] == "empty_collection"
    assert isinstance(result["ms"], (int, float))


def test_generate_thumbnail_disabled_fast_path_skips_preview():
    item = FakeID()
    result = thumbs.generate_thumbnail(item, enabled=False)
    assert item.preview_calls == 0
    assert result["available"] is False
    assert result["reason"] == "disabled"
