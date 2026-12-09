# -*- coding: utf-8 -*-
"""3.4: gate modules and the QC/render-guard selftests resolve through K.api.

The kernel no longer mirrors module objects as ``K.dsh_<name>_api``. Availability
and dispatch must come from the module address (``K.api("workflow.audit")``),
and the render-guard flag path from ``K.paths``; this suite pins both.
"""

from __future__ import annotations

import importlib
import json
import sys
import types
from pathlib import Path

import bpy_stub

bpy = bpy_stub.install()

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))

gate = importlib.import_module("dsh_blender_runtime.workflow.gate")
gate_common = importlib.import_module("dsh_blender_runtime.workflow.gate.common")
gate_api = importlib.import_module("dsh_blender_runtime.workflow.gate.api")
kernel_paths = importlib.import_module("dsh_blender_runtime.kernel.paths")


def _fake_kernel(apis, monkeypatch):
    """A kernel with only ``api(addr)``; no retired ``dsh_*_api`` attributes."""
    calls = []

    def api(addr):
        calls.append(addr)
        if addr not in apis:
            raise LookupError("no module at " + addr)
        return apis[addr]

    K = types.ModuleType("dsh_rt_kernel")
    K.api = api
    K.paths = kernel_paths.Paths(K, env={"os": "windows", "distro": "Ubuntu"}, out_dir="C:/out")
    K.calls = calls
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", K)
    return K


def test_gate_run_calls_the_audit_address_not_a_kernel_attribute(monkeypatch):
    seen = []

    def audit(op, args):
        seen.append((op, args))
        return {"ok": True, "clean": True}

    K = _fake_kernel({"workflow.audit": audit}, monkeypatch)
    spec = {
        "name": "addressed",
        "units": "mm",
        "gates": [{"id": "mesh", "op": "audit_scene", "args": {}, "pass_if": "clean == True"}],
    }
    payload = json.loads(gate.gate_run(spec=spec))
    assert payload["verdict"] == "pass"
    assert K.calls == ["workflow.audit"]
    assert seen == [("scene", {})]
    assert not hasattr(K, "dsh_audit_api")


def test_gate_preflight_reports_modules_that_resolve_by_address(monkeypatch):
    bpy.context.scene.unit_settings = types.SimpleNamespace(system="METRIC", scale_length=1.0)
    calls = []

    def audit(*_args):
        return {}

    def assembly(*_args):
        return {}

    def api(addr):
        calls.append(addr)
        if addr not in ("workflow.audit", "assembly.assembly"):
            raise LookupError(addr)
        return audit if addr == "workflow.audit" else assembly

    K = types.ModuleType("dsh_rt_kernel")
    K.api = api
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", K)
    payload = json.loads(gate_api.gate_preflight())
    assert payload["ok"] is True
    assert payload["available_modules"] == ["audit", "assembly"]
    assert calls == [
        "workflow.audit",
        "assembly.assembly",
        "render.qc",
        "workflow.gate",
        "workflow.txn",
        "export.deliver",
        "geometry.blockout",
        "render.imgtools",
    ]
    for legacy in ("dsh_audit_api", "dsh_assembly_api", "dsh_qc_api"):
        assert legacy not in calls


def test_op_map_holds_module_addresses_not_attribute_names():
    for address, _sub in gate_common.OP_MAP.values():
        assert "." in address
        assert not address.startswith("dsh_")
        assert not address.endswith("_api")


def test_render_guard_flag_path_lives_on_k_paths(monkeypatch):
    paths = kernel_paths.Paths(None)
    assert paths.render_flag_win == ""
    paths.render_flag_win = "C:/temp/render.flag"
    assert paths.render_flag_win == "C:/temp/render.flag"

    render_guard = importlib.import_module("dsh_blender_runtime.render.render_guard")
    K = types.ModuleType("dsh_rt_kernel")
    K.paths = paths
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", K)
    monkeypatch.delenv("DSH_RENDER_FLAG", raising=False)
    assert render_guard._flag_path() == "C:/temp/render.flag"
