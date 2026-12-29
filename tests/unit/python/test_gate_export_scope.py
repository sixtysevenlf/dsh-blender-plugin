# -*- coding: utf-8 -*-
"""Gate scope locks and deliver_export scope enforcement edge cases.

Without Blender, these tests pin two gaps:
1. gate_plan freezes a top-level SELECTED acceptance scope; shrinking only the
   selection before gate_run must reject the original scope_lock before any
   gate executes, even though scene membership and gate args are unchanged.
2. The standalone deliver_export(require_gate=True) path must not let force_gate
   override a failing scope audit, and must reject an export whose actual parts
   omit an accepted object before writing any file.
"""
import importlib
import json
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"
PARTS = ["Part_A", "Part_B"]


class _FakeVertices:
    def __len__(self):
        return 3

    def foreach_get(self, key, target):
        target[:] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]


class _FakeLoopTriangles:
    def __len__(self):
        return 1

    def foreach_get(self, key, target):
        target[:] = [0, 1, 2]


class _FakeMesh:
    def __init__(self, name):
        self.name = name
        self.materials = []
        self.polygons = [object()]
        self.vertices = _FakeVertices()
        self.loop_triangles = _FakeLoopTriangles()

    def calc_loop_triangles(self):
        return None


class _FakeObject:
    def __init__(self, name):
        self.name = name
        self.type = "MESH"
        self.hide_render = False
        self.hide_viewport = False
        self.matrix_world = (
            (1.0, 0.0, 0.0, 0.0),
            (0.0, 1.0, 0.0, 0.0),
            (0.0, 0.0, 1.0, 0.0),
            (0.0, 0.0, 0.0, 1.0),
        )
        self.data = _FakeMesh(name + "_mesh")

    def visible_get(self):
        return True

    def evaluated_get(self, depsgraph):
        return self

    def to_mesh(self):
        return self.data

    def to_mesh_clear(self):
        return None


class _ObjectTable(dict):
    """Mapping by name that iterates objects, matching bpy.data.objects."""

    def __init__(self, objects):
        super().__init__((obj.name, obj) for obj in objects)

    def __iter__(self):
        return iter(self.values())


class _SceneObjects:
    def __init__(self, objects, active=None):
        self._objects = list(objects)
        self.active = active

    def __iter__(self):
        return iter(self._objects)


def _build_fake_bpy(objects):
    bpy = types.ModuleType("bpy")
    scene = types.SimpleNamespace(
        name="Scene",
        objects=list(objects),
        unit_settings=types.SimpleNamespace(scale_length=1.0, system="METRIC", length_unit="METERS"),
    )
    view_layer = types.SimpleNamespace(objects=_SceneObjects(objects, active=objects[0]))
    bpy.context = types.SimpleNamespace(
        scene=scene,
        view_layer=view_layer,
        selected_objects=list(objects),
        evaluated_depsgraph_get=lambda: object(),
    )
    bpy.data = types.SimpleNamespace(
        objects=_ObjectTable(objects),
        collections=_ObjectTable([]),
        filepath="",
    )
    bpy.app = types.SimpleNamespace(version_string="4.2.23")
    return bpy


def _build_kernel(calls):
    kernel = types.ModuleType("dsh_rt_kernel")

    def api(addr):
        calls.append(("api", addr))
        if addr != "workflow.audit":
            raise LookupError(addr)

        def audit(sub, args):
            names = sorted(str(name) for name in (args.get("objects") or []))
            calls.append(("audit", sub, names))
            return {
                "ok": True,
                "clean": True,
                "state": "pass",
                "verdict": "pass",
                "count": len(names),
                "objects": [{"name": name, "state": "pass"} for name in names],
                "object_names": names,
                "missing": [],
            }

        return audit

    kernel.api = api
    return kernel


def _owned_module(name):
    return (
        name == "bpy"
        or name.startswith("bpy.")
        or name == "dsh_rt_kernel"
        or name.startswith("dsh_rt_kernel.")
        or name == "dsh_blender_runtime"
        or name.startswith("dsh_blender_runtime.")
    )


@pytest.fixture()
def runtime():
    saved_modules = {name: module for name, module in sys.modules.items() if _owned_module(name)}
    saved_path = list(sys.path)
    try:
        objects = [_FakeObject(name) for name in PARTS]
        bpy = _build_fake_bpy(objects)
        calls = []
        for name in list(sys.modules):
            if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime."):
                del sys.modules[name]
        sys.modules["bpy"] = bpy
        sys.modules["dsh_rt_kernel"] = _build_kernel(calls)
        if str(PY_ROOT) not in sys.path:
            sys.path.insert(0, str(PY_ROOT))
        gate = importlib.import_module("dsh_blender_runtime.workflow.gate")
        deliver = importlib.import_module("dsh_blender_runtime.export.deliver")
        yield types.SimpleNamespace(
            gate=gate,
            deliver=deliver,
            bpy=bpy,
            context=bpy.context,
            objects=objects,
            calls=calls,
        )
    finally:
        sys.path[:] = saved_path
        for name in list(sys.modules):
            if _owned_module(name) and name not in saved_modules:
                del sys.modules[name]
        for name, module in saved_modules.items():
            sys.modules[name] = module


def _as_dict(payload):
    return json.loads(payload) if isinstance(payload, str) else payload


def _gate_spec():
    return {
        "name": "deliver-scope-pack",
        "scope": {"objects": list(PARTS)},
        "gates": [
            {
                "id": "structure",
                "op": "audit_mesh",
                "args": {"objects": list(PARTS)},
                "pass_if": "clean == True",
            }
        ],
    }


def _acceptance(digest):
    return {
        "version": 1,
        "declared": True,
        "source": "spec",
        "scope": {"mode": "objects", "objects": list(PARTS)},
        "objects": list(PARTS),
        "count": len(PARTS),
        "digest": digest,
    }


def _gate_entry(state, **extra):
    entry = {
        "op": "audit_mesh",
        "kind": "objects",
        "scope_expr": {"objects": list(PARTS)},
        "requested": list(PARTS),
        "requested_count": len(PARTS),
        "covered": list(PARTS),
        "covered_count": len(PARTS),
        "missing": [],
        "excluded": [],
        "unverified_objects": [],
        "findings": [],
        "disposition": "ok",
        "comparable": True,
    }
    entry.update(extra)
    return entry


def _scope_fail_gate_response():
    violation = {
        "code": "post_hoc_reduction",
        "gate": "structure",
        "phase": "run",
        "objects": ["Part_B"],
        "removed": ["Part_B"],
        "added": [],
        "disposition": "unapproved",
    }
    return {
        "ok": False,
        "verdict": "fail",
        "name": "deliver-scope-pack",
        "units": "mm",
        "tolerance_mm": None,
        "gates": [
            {
                "id": "structure",
                "op": "audit_mesh",
                "state": "fail",
                "audited_state": "pass",
                "pass_if": "clean == True",
                "pass_if_value": True,
                "scope_violation": True,
                "excluded_objects": ["Part_B"],
                "unverified_objects": ["Part_B"],
                "scope_codes": ["post_hoc_reduction"],
            }
        ],
        "ran": 1,
        "total": 1,
        "failed": ["structure"],
        "degraded": [],
        "skipped": [],
        "scope_audit": {
            "version": 1,
            "phase": "run",
            "state": "fail",
            "verdict": "fail",
            "checked": True,
            "consistent": False,
            "group_id": None,
            "acceptance": _acceptance("2" * 64),
            "gates": {
                "structure": _gate_entry(
                    "fail",
                    covered=["Part_A"],
                    covered_count=1,
                    missing=["Part_B"],
                    excluded=["Part_B"],
                    unverified_objects=["Part_B"],
                    findings=["post_hoc_reduction"],
                    disposition="unapproved",
                )
            },
            "violations": [violation],
            "exceptions": [],
            "unverified": {
                "objects": ["Part_B"],
                "by_gate": {"structure": ["Part_B"]},
                "count": 1,
                "count_deficit": 1,
            },
            "unverified_objects": ["Part_B"],
            "lock": {
                "provided": False,
                "valid": None,
                "matches": None,
                "lock_id": None,
                "violations": [],
            },
        },
        "scope_state": "fail",
        "scope_verdict": "fail",
        "scope_violations": [violation],
        "unverified_objects": ["Part_B"],
        "scope_failed": True,
    }


def _pass_gate_response():
    return {
        "ok": True,
        "verdict": "pass",
        "name": "deliver-scope-pack",
        "units": "mm",
        "tolerance_mm": None,
        "gates": [
            {
                "id": "structure",
                "op": "audit_mesh",
                "state": "pass",
                "pass_if": "clean == True",
                "pass_if_value": True,
                "key": {"clean": True},
            }
        ],
        "ran": 1,
        "total": 1,
        "failed": [],
        "degraded": [],
        "skipped": [],
        "scope_audit": {
            "version": 1,
            "phase": "run",
            "state": "pass",
            "verdict": "pass",
            "checked": True,
            "consistent": True,
            "group_id": None,
            "acceptance": _acceptance("1" * 64),
            "gates": {"structure": _gate_entry("pass")},
            "violations": [],
            "exceptions": [],
            "unverified": {"objects": [], "by_gate": {}, "count": 0, "count_deficit": 0},
            "unverified_objects": [],
            "lock": {
                "provided": False,
                "valid": None,
                "matches": None,
                "lock_id": None,
                "violations": [],
            },
        },
        "scope_state": "pass",
        "scope_verdict": "pass",
        "scope_violations": [],
        "unverified_objects": [],
        "scope_failed": False,
    }


def _install_gate_api(monkeypatch, gate, response):
    calls = []

    def api(op, args=None):
        calls.append((op, args))
        if op != "run":
            raise AssertionError("unexpected gate API op: %r" % (op,))
        return json.dumps(response)

    monkeypatch.setattr(gate, "API", api)
    return calls


def test_gate_run_blocks_when_selected_scope_shrinks_after_plan(runtime):
    spec = {
        "name": "selected-scope-pack",
        "scope": "SELECTED",
        "gates": [
            {
                "id": "structure",
                "op": "audit_mesh",
                "args": {"objects": list(PARTS)},
                "pass_if": "clean == True",
            }
        ],
    }
    plan = _as_dict(runtime.gate.gate_plan(spec=spec))
    assert plan["ok"] is True
    assert plan["scope_audit"]["state"] == "pass"
    lock = plan["scope_lock"]
    assert lock["acceptance"]["scope"] == {"mode": "selection", "scope": "SELECTED"}
    assert lock["acceptance"]["objects"] == PARTS
    assert lock["snapshot"]["selected_meshes"] == PARTS
    assert lock["gates"]["structure"]["requested"] == PARTS

    # Only the selection shrinks; scene membership and gate args stay unchanged.
    runtime.context.selected_objects[:] = [runtime.objects[0]]
    result = _as_dict(runtime.gate.gate_run(spec=spec, scope_lock=lock))
    assert result.get("blocked_before_execution") is True
    assert result.get("ran") == 0
    assert result.get("gates") == []
    assert result.get("ok") is False
    assert result.get("verdict") == "fail"
    assert runtime.calls == []


def test_deliver_export_cannot_force_past_scope_audit_failure(runtime, monkeypatch, tmp_path):
    calls = _install_gate_api(monkeypatch, runtime.gate, _scope_fail_gate_response())
    result = _as_dict(
        runtime.deliver.deliver_export(
            dir=str(tmp_path),
            objects=list(PARTS),
            name="pack",
            fmt="obj",
            require_gate=True,
            gate_spec=_gate_spec(),
            force_gate=True,
            gate_reason="scope failure must not be forceable",
        )
    )
    assert result.get("blocked") is True
    assert result.get("ok") is False
    assert [call[0] for call in calls] == ["run"]
    assert list(tmp_path.iterdir()) == []


def test_deliver_export_blocks_before_writing_when_parts_miss_acceptance(runtime, monkeypatch, tmp_path):
    calls = _install_gate_api(monkeypatch, runtime.gate, _pass_gate_response())
    result = _as_dict(
        runtime.deliver.deliver_export(
            dir=str(tmp_path),
            objects=["Part_A"],
            name="pack",
            fmt="obj",
            require_gate=True,
            gate_spec=_gate_spec(),
            force_gate=True,
            gate_reason="all gates pass but Part_B is missing",
        )
    )
    assert result.get("blocked") is True
    assert result.get("ok") is False
    assert [call[0] for call in calls] == ["run"]
    assert list(tmp_path.iterdir()) == []
