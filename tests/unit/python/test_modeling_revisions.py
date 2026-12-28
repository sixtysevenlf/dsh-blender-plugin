# -*- coding: utf-8 -*-
"""Pure-logic rules for revision write discrimination and dependency staleness."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import dependencies, revisions  # noqa: E402


def _rid(n):
    return "00000000-0000-4000-8000-%012d" % n


def _entry(revision=1, generation=0, kind="mesh", status="live"):
    return {"kind": kind, "generation": generation, "revision": revision, "status": status, "name": "n"}


def test_classify_fields_separates_metadata_from_geometry_relevant_fields():
    result = revisions.classify_fields("object", ["name", "location", "custom_properties", "mystery"])
    assert result["metadata"] == ["custom_properties", "name"]
    assert result["relevant"] == ["location", "mystery"]

    for kind, metadata_field, relevant_field in (
        ("object", "name", "location"),
        ("object", "custom_properties", "modifiers"),
        ("mesh", "name", "vertices"),
        ("material", "name", "diffuse_color"),
        ("modifier", "name", "show_viewport"),
        ("modifier", "show_expanded", "width"),
        ("node_tree", "name", "nodes"),
        ("scene_setting", "name", "unit_settings"),
    ):
        decision = revisions.commit_decision(kind, [metadata_field])
        assert decision["advance"] is False and decision["ignored"] is True, (kind, metadata_field, decision)
        assert decision["metadata_only"] is True
        relevant = revisions.commit_decision(kind, [relevant_field])
        assert relevant["advance"] is True and relevant["ignored"] is False, (kind, relevant_field, relevant)
        mixed = revisions.commit_decision(kind, [metadata_field, relevant_field])
        assert mixed["advance"] is True
        assert mixed["metadata"] == [metadata_field] and mixed["relevant"] == [relevant_field]

    empty = revisions.commit_decision("mesh", [])
    assert empty["advance"] is False and empty["ignored"] is True and empty["metadata_only"] is False

    for kind in revisions.resources.KINDS:
        assert isinstance(revisions.metadata_fields(kind), tuple)
        assert "name" in revisions.metadata_fields(kind)
    try:
        revisions.classify_fields("collection", ["name"])
    except revisions.resources.ModelingError as error:
        assert error.code == "invalid_params"
    else:
        raise AssertionError("unknown kind accepted")
    try:
        revisions.classify_fields("mesh", [1])
    except revisions.resources.ModelingError as error:
        assert error.code == "invalid_params"
    else:
        raise AssertionError("non-string field accepted")


def test_staleness_detects_revision_generation_added_removed_and_missing():
    a, b, c = _rid(1), _rid(2), _rid(3)
    base = {a: _entry(1), b: _entry(2, kind="object")}
    assert dependencies.staleness(base, {a: _entry(1), b: _entry(2, kind="object")}) == {
        "stale": False,
        "changed": [],
        "added": [],
        "removed": [],
        "missing": [],
    }

    changed = dependencies.staleness(base, {a: _entry(2), b: _entry(2, kind="object")})
    assert changed["stale"] is True and changed["changed"] == [a]
    assert changed["added"] == [] and changed["removed"] == [] and changed["missing"] == []

    generation = dependencies.staleness(base, {a: _entry(1, generation=1), b: _entry(2, kind="object")})
    assert generation["stale"] is True and generation["changed"] == [a]

    added = dependencies.staleness(base, {**base, c: _entry(1, kind="modifier")})
    assert added["stale"] is True and added["added"] == [c] and added["changed"] == []

    removed = dependencies.staleness(base, {a: _entry(1)})
    assert removed["stale"] is True and removed["removed"] == [b]

    missing = dependencies.staleness(base, {a: _entry(1, status="missing", revision=None), b: _entry(2, kind="object")})
    assert missing["stale"] is True and missing["missing"] == [a]

    deleted = dependencies.staleness(base, {a: _entry(1, status="deleted", revision=None), b: _entry(2, kind="object")})
    assert deleted["stale"] is True and deleted["missing"] == [a]

    kind_changed = dependencies.staleness(base, {a: _entry(1, kind="material"), b: _entry(2, kind="object")})
    assert kind_changed["stale"] is True and kind_changed["changed"] == [a]


def test_dependency_modules_import_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import dependencies, revisions",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "decision = revisions.commit_decision('object', ['name'])",
            "stale = dependencies.staleness({}, {})",
            "print(json.dumps({'advance': decision['advance'], 'stale': stale['stale']}))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload == {"advance": False, "stale": False}
