# -*- coding: utf-8 -*-
"""4.2 source audit: no live reader of the retired reverse-injected K names.

The behavioural checks live in ``tests/unit/python/test_paths_migration.py``;
this integration-level scan reads the product sources (the layer policy allows
that here, not in unit tests) and fails if a retired name returns.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
ADDON = ROOT / "blender" / "addon" / "dsh_blender_bridge"
RUNTIME = ROOT / "blender" / "python" / "dsh_blender_runtime"

LEGACY_STAGING = (
    "env_from_session",
    "settings_apply",
    "LAST_ENV",
    "LAST_DIAGNOSTICS",
    "LAST_FEATURES",
    "LAST_ENGINE",
    "LAST_CAPTURE",
    "LAST_RUNTIME",
)


def test_no_settings_scan_or_legacy_staging_remains():
    runtime = "\n".join(
        path.read_text(encoding="utf-8") for path in RUNTIME.rglob("*.py")
    )
    addon = "\n".join(path.read_text(encoding="utf-8") for path in ADDON.rglob("*.py"))
    for token in LEGACY_STAGING:
        assert token not in runtime, token
        assert token not in addon, token

    # The remaining sys.modules use in the runtime is module reloading, not a
    # scan for add-on settings state.
    for line in runtime.splitlines():
        if "sys.modules" in line:
            lowered = line.lower()
            assert "settings" not in lowered, line
            assert "last_" not in lowered, line


def test_listed_call_sites_have_no_legacy_path_reads():
    files = [
        RUNTIME / "workflow" / "gate" / "run.py",
        RUNTIME / "workflow" / "gate" / "plan.py",
        RUNTIME / "geometry" / "blockout" / "common.py",
        RUNTIME / "render" / "visualreport" / "common.py",
        RUNTIME / "kernel" / "paths.py",
    ]
    for path in files:
        source = path.read_text(encoding="utf-8")
        assert not re.search(r'(?<!paths)\.win_path\(', source), path
        assert 'hasattr(K, "win_path")' not in source, path
        assert 'hasattr(_K, "win_path")' not in source, path
        assert 'getattr(_K, "out_dir"' not in source, path
        assert 'getattr(_kernel(), "out_dir"' not in source, path


def test_retired_dsh_names_live_only_in_the_migration_error():
    pattern = re.compile(r"K\.dsh_(?:kit|measure|render_guard|[a-z_]+_api|\*_api|<name>_api)")
    bad = []
    for path in RUNTIME.rglob("*.py"):
        if path.name == "_migration.py":
            continue
        source = path.read_text(encoding="utf-8")
        for match in pattern.finditer(source):
            line = source.count("\n", 0, match.start()) + 1
            bad.append("%s:%d:%s" % (path.relative_to(RUNTIME), line, match.group(0)))
    assert bad == [], "retired K.dsh_* names outside _migration.py: %r" % (bad,)
    assert not (RUNTIME / "_kit.py").exists()


def test_no_implementation_path_points_at_the_retired_core_tree():
    bad = []
    for path in RUNTIME.rglob("*.py"):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if "core/" in line:
                bad.append("%s:%d:%s" % (path.relative_to(RUNTIME), number, line.strip()))
    assert bad == [], "stale core/ implementation paths: %r" % (bad,)


def test_no_retired_paths_live_or_session_reads():
    """The deleted package-root helpers must not return as live reads.

    ``blender_session`` and local helpers such as ``_session_side`` are not the
    retired module; word boundaries keep them out while still catching
    ``_paths_live`` / ``_session`` as standalone names.
    """
    pattern = re.compile(r"\b_paths_live\b|\b_session\b")
    bad = []
    for path in RUNTIME.rglob("*.py"):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if pattern.search(line):
                bad.append("%s:%d:%s" % (path.relative_to(RUNTIME), number, line.strip()))
    assert bad == [], "retired _paths_live/_session reads: %r" % (bad,)
