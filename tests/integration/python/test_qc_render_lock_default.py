# -*- coding: utf-8 -*-
"""4.2 permanent guard for the default render-lock base.

The production kernel installs only ``K.paths``; the retired ``K.workdir`` /
``K.out_dir`` attributes no longer exist. These cases build that shape and never
set the old attributes, so a regression to the dead reads shows up as the temp
fallback instead of the session work directory.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))
sys.path.insert(0, str(ROOT / "tests" / "helpers"))

import bpy_stub  # noqa: E402

bpy_stub.install()

from dsh_blender_runtime.render.qc_render.lock import render_lock  # noqa: E402


def _kernel(monkeypatch, *, workdir=None, out_dir=None):
    """Install a production-like kernel with only ``K.paths``."""

    kernel = types.ModuleType("dsh_rt_kernel")
    paths = types.SimpleNamespace()
    if workdir is not None:
        paths.workdir = str(workdir)
    if out_dir is not None:
        paths.out_dir = str(out_dir)
    kernel.paths = paths
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", kernel)
    monkeypatch.delenv("DSH_OUTDIR", raising=False)
    return kernel


def _status(args=None):
    payload = {"action": "status"}
    payload.update(args or {})
    return json.loads(render_lock(payload))


def test_default_base_prefers_paths_workdir(monkeypatch, tmp_path):
    work = tmp_path / "workdir"
    out = tmp_path / "outdir"
    kernel = _kernel(monkeypatch, workdir=work, out_dir=out)
    assert not hasattr(kernel, "workdir")
    assert not hasattr(kernel, "out_dir")

    res = _status()

    assert res["ok"] is True, res
    assert res["lock_dir"] == str(work)
    assert res["path"] == str(work / "locks" / "render.lock")


def test_default_base_falls_back_to_paths_out_dir(monkeypatch, tmp_path):
    out = tmp_path / "outdir"
    _kernel(monkeypatch, out_dir=out)

    res = _status()

    assert res["ok"] is True, res
    assert res["lock_dir"] == str(out)
    assert res["path"] == str(out / "locks" / "render.lock")


def test_default_base_uses_dsh_outdir_without_paths(monkeypatch, tmp_path):
    _kernel(monkeypatch)
    env = tmp_path / "env-out"
    monkeypatch.setenv("DSH_OUTDIR", str(env))

    res = _status()

    assert res["ok"] is True, res
    assert res["lock_dir"] == str(env)


def test_default_base_never_raises_without_paths(monkeypatch):
    _kernel(monkeypatch)

    res = _status()

    assert res["ok"] is True, res
    assert res["lock_dir"] == os.path.join(tempfile.gettempdir(), "dsh_qc_render")


def test_explicit_dir_wins_over_paths(monkeypatch, tmp_path):
    _kernel(monkeypatch, workdir=tmp_path / "workdir", out_dir=tmp_path / "outdir")
    explicit = tmp_path / "explicit"

    res = _status({"dir": str(explicit)})

    assert res["ok"] is True, res
    assert res["lock_dir"] == str(explicit)


def test_acquire_writes_the_lock_under_the_default_base(monkeypatch, tmp_path):
    work = tmp_path / "workdir"
    _kernel(monkeypatch, workdir=work)

    res = json.loads(render_lock({"action": "acquire", "holder": "pi-test"}))
    try:
        assert res["ok"] is True, res
        assert res["path"] == str(work / "locks" / "render.lock")
        assert (work / "locks" / "render.lock").is_file()
    finally:
        json.loads(render_lock({"action": "release", "holder": "pi-test"}))
