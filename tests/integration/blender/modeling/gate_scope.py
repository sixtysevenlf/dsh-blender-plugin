# -*- coding: utf-8 -*-
"""Real Blender 4.2 acceptance-scope lock / exclusion regression (task 1.52).

Runs in an isolated background Blender with the real audit_mesh / uv_stats /
audit_measure / material_scan implementations. Covers 50 -> 40 screening,
missing items, pre-lock scope change, declared exceptions (degraded only),
complete re-review and normal full / legitimate standalone scopes.
"""

import importlib
import json
import sys
import tempfile
import types
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))
if "dsh_rt_kernel" not in sys.modules:
    sys.modules["dsh_rt_kernel"] = types.ModuleType("dsh_rt_kernel")

audit_mesh = importlib.import_module("dsh_blender_runtime.workflow.audit.mesh").audit_mesh
audit_measure = importlib.import_module("dsh_blender_runtime.workflow.audit.measure").audit_measure
uv_stats = importlib.import_module("dsh_blender_runtime.geometry.uv_tools").uv_stats
material_scan = importlib.import_module("dsh_blender_runtime.render.material").material_scan
gate_module = importlib.import_module("dsh_blender_runtime.workflow.gate")
gate_plan = gate_module.gate_plan
gate_run = gate_module.gate_run
gate_deliver = gate_module.gate_deliver
deliver_module = importlib.import_module("dsh_blender_runtime.export.deliver")

CUBE_VERTS = [
    (0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 1.0),
    (1.0, 1.0, 1.0),
    (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1),
    (4, 5, 6, 7),
    (0, 1, 5, 4),
    (1, 2, 6, 5),
    (2, 3, 7, 6),
    (3, 0, 4, 7),
]
UV_QUAD = ((0.1, 0.1), (0.6, 0.1), (0.6, 0.6), (0.1, 0.6))
ALL50 = ["Part_%03d" % i for i in range(1, 51)]
GOOD40 = ALL50[:40]
BAD10 = ALL50[40:]
CALLS = []


def _wrap(fn, args):
    out = fn(**dict(args or {}))
    return json.loads(out) if isinstance(out, str) else out


def _audit(sub, args):
    CALLS.append(("workflow.audit", sub))
    if sub == "mesh":
        return _wrap(audit_mesh, args)
    if sub == "measure":
        return _wrap(audit_measure, args)
    raise ValueError("unsupported audit sub: %s" % sub)


def _uv(sub, args):
    CALLS.append(("geometry.uv_tools", sub))
    if sub != "stats":
        raise ValueError("unsupported uv sub: %s" % sub)
    return _wrap(uv_stats, args)


def _material(sub, args):
    CALLS.append(("render.material", sub))
    if sub != "scan":
        raise ValueError("unsupported material sub: %s" % sub)
    return _wrap(material_scan, args)


def _api(addr):
    CALLS.append(("api", addr))
    if addr == "workflow.audit":
        return _audit
    if addr == "geometry.uv_tools":
        return _uv
    if addr == "render.material":
        return _material
    if addr == "export.deliver":
        return deliver_module.API
    raise LookupError(addr)


sys.modules["dsh_rt_kernel"].api = _api


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_object(name, material, open_mesh=False, x=0.0):
    mesh = bpy.data.meshes.new(name + "Mesh")
    faces = CUBE_FACES[:-1] if open_mesh else CUBE_FACES
    mesh.from_pydata(CUBE_VERTS, [], faces)
    mesh.update()
    uv = mesh.uv_layers.new(name="UVMap")
    for i in range(len(mesh.loops)):
        uv.data[i].uv = UV_QUAD[i % 4]
    mesh.materials.append(material)
    ob = bpy.data.objects.new(name, mesh)
    ob.location = (x, 0.0, 0.0)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def create_scene(good_names, bad_names):
    reset()
    material = bpy.data.materials.new("ScopeMat")
    objs = {}
    for i, name in enumerate(list(good_names) + list(bad_names)):
        is_bad = name in bad_names
        objs[name] = make_object(name, material, open_mesh=is_bad, x=i * 2.0)
    bpy.context.view_layer.update()
    return objs


def full_spec(objects=None, structure=None):
    objects = list(ALL50 if objects is None else objects)
    structure = list(structure if structure is not None else objects)
    return {"name": "scope-pack", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": structure},
         "pass_if": "clean == True"},
        {"id": "uv", "op": "uv_stats", "args": {"objects": objects}, "pass_if": "ok == True"},
        {"id": "measure", "op": "audit_measure", "args": {"objects": objects, "neighbors": False},
         "pass_if": "ok == True"},
        {"id": "materials", "op": "material_scan", "args": {"objects": objects},
         "pass_if": "count > 0"},
    ]}


def plan_spec(spec):
    return json.loads(gate_plan(spec=spec))


def run_spec(spec, **kw):
    return json.loads(gate_run(spec=spec, **kw))


def deliver_spec(spec, **kw):
    return json.loads(gate_deliver(spec=spec, **kw))


def exception_for(objects, gate_id="structure"):
    return {
        "gate": gate_id,
        "objects": list(objects),
        "reason": "detail-only fittings are tracked in the detail ledger",
        "evidence": "detail-ledger.json#rows=10",
        "source": "agent-declared note",
    }


def normal_full_path():
    create_scene(ALL50, [])
    plan = plan_spec(full_spec())
    assert plan["ok"] is True and plan["scope_audit"]["state"] == "pass"
    assert plan["scope_lock"]["lock_id"] == plan["scope_lock_id"]
    assert plan["scope_lock"]["acceptance"]["objects"] == sorted(ALL50)
    res = run_spec(full_spec(), scope_lock=plan["scope_lock"])
    assert res["verdict"] == "pass" and res["ok"] is True
    assert res["scope_audit"]["state"] == "pass"
    assert res["scope_audit"]["violations"] == []
    assert res["unverified_objects"] == []
    assert res["scope_audit"]["lock"]["valid"] is True
    assert all(row["state"] == "pass" for row in res["gates"])
    return {"gates": len(res["gates"]), "scope": res["scope_audit"]["state"]}


def original_incident_50_to_40_without_lock():
    create_scene(GOOD40, BAD10)
    original = json.loads(audit_mesh(objects=list(ALL50)))
    assert original["clean"] is False and original["state"] in ("fail", "degraded")
    assert original["count"] == 50
    res = run_spec(full_spec(ALL50, structure=GOOD40))
    assert res["ok"] is False and res["verdict"] == "fail"
    structure = next(row for row in res["gates"] if row["id"] == "structure")
    assert structure["audited_state"] == "pass"
    assert structure["pass_if_value"] is True
    assert structure["state"] == "fail"
    assert structure["scope_violation"] is True
    assert sorted(structure["unverified_objects"]) == sorted(BAD10)
    assert any(v["code"] == "post_hoc_reduction" and v["gate"] == "structure"
               and sorted(v["objects"]) == sorted(BAD10)
               for v in res["scope_audit"]["violations"])
    assert sorted(res["unverified_objects"]) == sorted(BAD10)
    assert res["scope_audit"]["gates"]["structure"]["excluded"] == sorted(BAD10)
    others = [row for row in res["gates"] if row["id"] != "structure"]
    assert all(row["state"] == "pass" for row in others)
    return {"original_state": original["state"], "verdict": res["verdict"],
            "unverified": len(res["unverified_objects"])}


def pre_lock_blocks_post_hoc_reduction_and_scope_change():
    create_scene(GOOD40, BAD10)
    plan = plan_spec(full_spec())
    CALLS.clear()
    blocked = run_spec(full_spec(ALL50, structure=GOOD40), scope_lock=plan)
    assert blocked["ok"] is False and blocked["verdict"] == "fail"
    assert blocked["blocked_before_execution"] is True and blocked["ran"] == 0
    assert blocked["gates"] == [] and CALLS == []
    assert blocked["scope_audit"]["lock"]["valid"] is False
    codes = {v["code"] for v in blocked["scope_audit"]["violations"]}
    assert "lock_mismatch" in codes and "scope_changed" in codes
    assert any(v.get("gate") == "structure" and sorted(v.get("removed") or []) == sorted(BAD10)
               for v in blocked["scope_audit"]["violations"])

    # Scene membership change after the pre-lock is also rejected before execution.
    create_scene(ALL50, [])
    plan2 = plan_spec(full_spec())
    removed_name = ALL50[-1]
    bpy.data.objects.remove(bpy.data.objects[removed_name], do_unlink=True)
    bpy.context.view_layer.update()
    CALLS.clear()
    changed = run_spec(full_spec(), scope_lock=plan2["scope_lock"])
    assert changed["ok"] is False and changed["verdict"] == "fail"
    assert changed["blocked_before_execution"] is True and changed["ran"] == 0
    assert CALLS == []
    assert any(v["code"] == "scope_changed" and v.get("gate") is None
               and removed_name in (v.get("removed") or [])
               for v in changed["scope_audit"]["violations"]), changed["scope_audit"]["violations"]
    return {"codes": sorted(codes), "removed": removed_name}


def missing_items_detected():
    create_scene(GOOD40, [])
    spec = {"name": "missing", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": GOOD40 + ["Ghost_Part"]},
         "pass_if": "clean == True"}]}
    res = run_spec(spec)
    assert res["ok"] is False and res["verdict"] == "fail"
    structure = res["gates"][0]
    assert structure["audited_state"] == "pass" and structure["state"] == "fail"
    assert res["unverified_objects"] == ["Ghost_Part"]
    assert any(v["code"] == "missing_items" and v["gate"] == "structure"
               and v["objects"] == ["Ghost_Part"] for v in res["scope_audit"]["violations"])

    # Existing non-mesh object is silently filtered by audit_mesh; the requested
    # input set still records it as unverified/missing.
    marker = bpy.data.objects.new("Marker_Empty", None)
    bpy.context.scene.collection.objects.link(marker)
    spec2 = {"name": "missing-nonmesh", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": GOOD40 + ["Marker_Empty"]},
         "pass_if": "clean == True"}]}
    res2 = run_spec(spec2)
    assert res2["ok"] is False and res2["verdict"] == "fail"
    assert res2["unverified_objects"] == ["Marker_Empty"]
    assert any(v["code"] == "missing_items" and v["objects"] == ["Marker_Empty"]
               for v in res2["scope_audit"]["violations"])
    return {"ghost": res["unverified_objects"], "nonmesh": res2["unverified_objects"]}


def declared_exception_degrades_only_and_full_review_passes():
    create_scene(GOOD40, BAD10)
    spec = full_spec(ALL50, structure=GOOD40)
    spec["exceptions"] = [exception_for(BAD10)]
    res = run_spec(spec)
    assert res["ok"] is False and res["verdict"] == "degraded"
    assert res["scope_audit"]["state"] == "degraded"
    structure = next(row for row in res["gates"] if row["id"] == "structure")
    assert structure["state"] == "degraded" and structure["audited_state"] == "pass"
    assert sorted(structure["unverified_objects"]) == sorted(BAD10)
    exc = res["scope_audit"]["exceptions"][0]
    assert exc["valid"] is True and exc["applied"] is True
    assert exc["approval"] is False and exc["approved"] is False
    assert sorted(exc["applied_objects"]) == sorted(BAD10)
    assert exc["effect"] == "degraded_only" and exc["uncovered_objects"] == []
    assert sorted(res["unverified_objects"]) == sorted(BAD10)
    assert any(v["gate"] == "structure" and v["disposition"] == "declared_exception"
               for v in res["scope_audit"]["violations"])

    bad_spec = full_spec(ALL50, structure=GOOD40)
    bad_exc = exception_for(BAD10)
    del bad_exc["evidence"]
    del bad_exc["source"]
    bad_exc["reason"] = ""
    bad_spec["exceptions"] = [bad_exc]
    invalid = run_spec(bad_spec)
    assert invalid["ok"] is False and invalid["verdict"] == "fail"
    iexc = invalid["scope_audit"]["exceptions"][0]
    assert iexc["valid"] is False and iexc["applied"] is False and iexc["approval"] is False
    for reason in ("reason_required", "evidence_required", "source_required"):
        assert reason in iexc["invalid_reasons"]
    assert any(v["code"] == "invalid_exception" for v in invalid["scope_audit"]["violations"])

    # Complete re-review of all 50: even a declared (unused) exception no longer
    # blocks pass because nothing is excluded/unverified.
    create_scene(ALL50, [])
    full = full_spec()
    full["exceptions"] = [exception_for(BAD10)]
    ok = run_spec(full)
    assert ok["ok"] is True and ok["verdict"] == "pass"
    assert ok["scope_audit"]["state"] == "pass"
    assert ok["scope_audit"]["violations"] == []
    fexc = ok["scope_audit"]["exceptions"][0]
    assert fexc["valid"] is True and fexc["applied"] is False
    assert ok["unverified_objects"] == []
    return {"degraded": res["verdict"], "invalid": invalid["verdict"], "full": ok["verdict"]}


def locked_full_export_and_verify():
    names = ["Cube_A", "Cube_B", "Cube_C"]
    create_scene(names, [])
    spec = full_spec(names, names)
    plan = plan_spec(spec)
    assert plan["ok"] is True and plan["scope_audit"]["state"] == "pass"
    assert plan["scope_lock"]["acceptance"]["objects"] == sorted(names)
    out_dir = Path(tempfile.mkdtemp(prefix="gate_scope_deliver_"))
    CALLS.clear()
    res = deliver_spec(spec, scope_lock=plan["scope_lock"], dir=str(out_dir),
                       objects=list(names), name="scope_model", fmt="obj", verify=True)
    assert res["ok"] is True, res
    assert res["verdict"] == "pass", res
    assert res["export_allowed"] is True
    assert res["forced"] is False and res["allow_degraded"] is False
    assert res["verification"]["ok"] is True, res.get("verification")
    assert res["gate"]["scope_audit"]["state"] == "pass"
    delivery = res["delivery"]
    assert delivery["ok"] is True
    assert Path(delivery["dir"]).resolve() == out_dir.resolve()
    assert sorted(row["name"] for row in delivery["objects"]) == sorted(names)
    assert Path(delivery["manifest"]["path"]).is_file()
    files = sorted(path.name for path in out_dir.iterdir())
    assert "scope_model.obj" in files and "scope_model_manifest.json" in files, files
    assert ("api", "export.deliver") in CALLS
    return {"verdict": res["verdict"], "verified": res["verification"]["ok"],
            "objects": len(delivery["objects"])}


def missing_part_export_rejected():
    names = ["Cube_A", "Cube_B", "Cube_C"]
    create_scene(names, [])
    spec = full_spec(names, names)
    plan = plan_spec(spec)
    removed = names[-1]
    bpy.data.objects.remove(bpy.data.objects[removed], do_unlink=True)
    bpy.context.view_layer.update()
    out1 = Path(tempfile.mkdtemp(prefix="gate_scope_missing_"))
    blocked = deliver_spec(spec, scope_lock=plan["scope_lock"], dir=str(out1),
                           objects=list(names), name="scope_model", fmt="obj",
                           force=True, reason="deliver missing part")
    assert blocked.get("ok") is False, blocked
    assert blocked.get("blocked") is True, blocked
    assert blocked.get("export_allowed") is not True, blocked
    assert list(out1.iterdir()) == [], list(out1.iterdir())

    create_scene(names, [])
    plan2 = plan_spec(full_spec(names, names))
    out2 = Path(tempfile.mkdtemp(prefix="gate_scope_ghost_"))
    ghost = deliver_spec(spec, scope_lock=plan2["scope_lock"], dir=str(out2),
                         objects=list(names) + ["Ghost_Part"], name="scope_model", fmt="obj",
                         force=True, reason="deliver ghost part")
    assert ghost.get("ok") is False, ghost
    assert ghost.get("export_allowed") is not True, ghost
    delivery = ghost.get("delivery") or {}
    assert (ghost.get("blocked") is True
            or "Ghost_Part" in (delivery.get("missing_objects") or [])), ghost
    return {"removed": removed, "blocked": blocked.get("blocked") is True,
            "ghost_blocked": ghost.get("blocked") is True,
            "ghost_missing": delivery.get("missing_objects")}


def declared_scope_requires_full_group():
    create_scene(GOOD40, BAD10)
    spec = {"name": "declared", "scope": {"objects": ALL50}, "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": GOOD40},
         "pass_if": "clean == True"}]}
    plan = plan_spec(spec)
    assert plan["scope_lock"]["acceptance"]["declared"] is True
    assert plan["scope_lock"]["acceptance"]["objects"] == sorted(ALL50)
    assert any(v["code"] == "scope_omission" and v["gate"] == "structure"
               and sorted(v["objects"]) == sorted(BAD10)
               for v in plan["scope_audit"]["violations"])
    res = run_spec(spec)
    assert res["ok"] is False and res["verdict"] == "fail"
    assert res["scope_audit"]["acceptance"]["declared"] is True
    assert any(v["code"] == "scope_omission" and sorted(v["objects"]) == sorted(BAD10)
               for v in res["scope_audit"]["violations"])
    assert sorted(res["unverified_objects"]) == sorted(BAD10)
    return {"verdict": res["verdict"], "unverified": len(res["unverified_objects"])}


def legitimate_standalone_scope_and_domains():
    create_scene(GOOD40, BAD10)
    subset = GOOD40[:5]
    spec = {"name": "subset", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": subset}, "pass_if": "clean == True"},
        {"id": "uv", "op": "uv_stats", "args": {"objects": subset}, "pass_if": "ok == True"},
        {"id": "measure", "op": "audit_measure", "args": {"objects": subset, "neighbors": False},
         "pass_if": "ok == True"},
        {"id": "materials", "op": "material_scan", "args": {"objects": subset},
         "pass_if": "count > 0"},
    ]}
    res = run_spec(spec)
    assert res["ok"] is True and res["verdict"] == "pass"
    assert res["scope_audit"]["violations"] == []
    assert res["unverified_objects"] == []

    a, b = GOOD40[:3], GOOD40[3:6]
    different = {"name": "domains", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": a}, "pass_if": "clean == True"},
        {"id": "uv", "op": "uv_stats", "args": {"objects": b}, "pass_if": "ok == True"},
        {"id": "measure", "op": "audit_measure", "args": {"objects": b, "neighbors": False},
         "pass_if": "ok == True"},
        {"id": "materials", "op": "material_scan", "args": {"objects": b}, "pass_if": "count > 0"},
    ]}
    res2 = run_spec(different)
    assert res2["ok"] is True and res2["verdict"] == "pass"
    assert res2["scope_audit"]["violations"] == []
    return {"subset": res["verdict"], "domains": res2["verdict"]}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "normal_full_path": normal_full_path,
        "locked_full_export_and_verify": locked_full_export_and_verify,
        "missing_part_export_rejected": missing_part_export_rejected,
        "original_incident_50_to_40_without_lock": original_incident_50_to_40_without_lock,
        "pre_lock_blocks_post_hoc_reduction_and_scope_change": pre_lock_blocks_post_hoc_reduction_and_scope_change,
        "missing_items_detected": missing_items_detected,
        "declared_exception_degrades_only_and_full_review_passes": declared_exception_degrades_only_and_full_review_passes,
        "declared_scope_requires_full_group": declared_scope_requires_full_group,
        "legitimate_standalone_scope_and_domains": legitimate_standalone_scope_and_domains,
    }
    summary = {}
    for case_id, run_case in cases.items():
        summary[case_id] = run_case()
        print("GATE_SCOPE_CASE " + case_id + " " + json.dumps(summary[case_id], sort_keys=True), flush=True)
    print("GATE_SCOPE " + json.dumps(summary, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
