# -*- coding: utf-8 -*-
"""Acceptance-scope lock and scope-consistency rules for gate_plan / gate_run.

These tests stub bpy (no Blender needed) and install a fake kernel whose audit /
uv / material handlers echo the requested objects. They pin the pre-lock and
automatic scope-alignment behavior that catches post-hoc 50 -> 40 screening.
"""
import importlib
import json
import os
import sys
import types

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
PY_ROOT = os.path.join(ROOT, "blender", "python")


@pytest.fixture(scope="module")
def gate_module():
    saved = {name: sys.modules.get(name) for name in ("bpy", "dsh_rt_kernel")}
    bpy = types.ModuleType("bpy")
    sys.modules["bpy"] = bpy
    kernel = types.ModuleType("dsh_rt_kernel")
    sys.modules["dsh_rt_kernel"] = kernel
    try:
        if PY_ROOT not in sys.path:
            sys.path.insert(0, PY_ROOT)
        module = importlib.import_module("dsh_blender_runtime.workflow.gate")
        yield module
    finally:
        for name, value in saved.items():
            if value is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = value


def _names(value):
    if value is None:
        return []
    if isinstance(value, str):
        value = [value]
    return sorted(str(x) for x in value)


def _install_kernel(monkeypatch, *, all_names=(), mesh_covered=None, mesh_missing=(),
                    uv_covered=None, measure_covered=None, interference=True):
    """Fake K.api(addr) with handlers that echo the requested object set.

    ``all_names`` is the fallback when a handler is called with scope=ALL.
    Optional overrides let tests simulate dropped objects in receipts.
    """
    calls = []
    all_names = _names(all_names)

    def requested(args):
        names = _names(args.get("objects"))
        if names:
            return names
        scope = str(args.get("scope") or "").upper()
        if scope == "ALL":
            return list(all_names)
        return []

    def audit(sub, args):
        if sub == "mesh":
            names = _names(mesh_covered) if mesh_covered is not None else requested(args)
            return {"ok": True, "clean": True, "state": "pass", "verdict": "pass",
                    "count": len(names), "objects": [{"name": n, "state": "pass"} for n in names],
                    "missing": list(mesh_missing or [])}
        if sub == "measure":
            names = _names(measure_covered) if measure_covered is not None else requested(args)
            return {"ok": True, "count": len(names), "items": [{"name": n} for n in names],
                    "object_names": names}
        if sub == "scene":
            names = list(all_names) if all_names else requested(args)
            return {"ok": True, "clean": True, "state": "pass", "verdict": "pass", "count": len(names),
                    "worst": [{"name": n, "state": "pass"} for n in names]}
        if sub == "interference":
            return {"ok": True, "analyzed": True, "verdict": "refuted" if interference else "supported"}
        raise LookupError("unknown audit sub " + str(sub))

    def uv(sub, args):
        if sub != "stats":
            raise LookupError(sub)
        names = _names(uv_covered) if uv_covered is not None else requested(args)
        return {"ok": True, "objects": [{"name": n, "ok": True} for n in names]}

    def material(sub, args):
        if sub != "scan":
            raise LookupError(sub)
        return {"ok": True, "count": 1, "materials": [{"name": "M", "use_nodes": False}]}

    apis = {"workflow.audit": audit, "geometry.uv_tools": uv, "render.material": material}

    def api(addr):
        calls.append(addr)
        if addr not in apis:
            raise LookupError(addr)
        return apis[addr]

    K = types.ModuleType("dsh_rt_kernel")
    K.api = api
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", K)
    return calls


def _gates(objects_by_id, ops=("audit_mesh", "uv_stats", "audit_measure", "material_scan"), pass_if=None):
    pass_map = {
        "audit_mesh": "clean == True",
        "uv_stats": "ok == True",
        "audit_measure": "ok == True",
        "material_scan": "count > 0",
    }
    out = []
    for gid in ("structure", "uv", "measure", "materials"):
        if gid == "structure":
            op = "audit_mesh"
        elif gid == "uv":
            op = "uv_stats"
        elif gid == "measure":
            op = "audit_measure"
        else:
            op = "material_scan"
        if op not in ops or gid not in objects_by_id:
            continue
        out.append({"id": gid, "op": op, "args": {"objects": list(objects_by_id[gid])},
                    "pass_if": (pass_if or {}).get(gid, pass_map[op])})
    return out


def _full_spec(objects):
    return {"name": "scope-pack", "gates": _gates({k: objects for k in ("structure", "uv", "measure", "materials")})}


def _broken_spec(good, bad):
    return {"name": "scope-pack", "gates": _gates({
        "structure": list(good),
        "uv": list(good) + list(bad),
        "measure": list(good) + list(bad),
        "materials": list(good) + list(bad),
    })}


def _run(gate, spec, **kw):
    return json.loads(gate.gate_run(spec=spec, **kw))


def _plan(gate, spec, **kw):
    return json.loads(gate.gate_plan(spec=spec, **kw))


ALL50 = ["Part_%03d" % i for i in range(1, 51)]
GOOD40 = ALL50[:40]
BAD10 = ALL50[40:]


def test_normal_full_coverage_passes(gate_module, monkeypatch):
    calls = _install_kernel(monkeypatch, all_names=ALL50)
    plan = _plan(gate_module, _full_spec(ALL50))
    assert plan["ok"] is True
    assert plan["scope_lock"]["lock_id"] == plan["scope_lock_id"]
    assert plan["scope_lock"]["gate_digest"]
    assert plan["scope_audit"]["state"] == "pass"
    assert plan["scope_audit"]["acceptance"]["objects"] == sorted(ALL50)
    assert plan["scope_audit"]["violations"] == []
    assert calls == []

    result = _run(gate_module, _full_spec(ALL50))
    assert result["verdict"] == "pass"
    assert result["ok"] is True
    assert result["scope_audit"]["state"] == "pass"
    assert result["scope_audit"]["verdict"] == "pass"
    assert result["scope_audit"]["violations"] == []
    assert result["scope_audit"]["unverified"]["objects"] == []
    assert result["unverified_objects"] == []
    assert all(row["state"] == "pass" for row in result["gates"])


def test_post_hoc_50_to_40_reduction_is_rejected_without_lock(gate_module, monkeypatch):
    _install_kernel(monkeypatch, all_names=ALL50)
    result = _run(gate_module, _broken_spec(GOOD40, BAD10))
    assert result["ok"] is False
    assert result["verdict"] == "fail"
    structure = next(row for row in result["gates"] if row["id"] == "structure")
    # The original audit fact (40 passed) is preserved, not discarded.
    assert structure["audited_state"] == "pass"
    assert structure["pass_if_value"] is True
    assert structure["state"] == "fail"
    assert structure["scope_violation"] is True
    assert sorted(structure["unverified_objects"]) == sorted(BAD10)
    assert "structure" in result["failed"]
    violations = result["scope_audit"]["violations"]
    assert any(v["code"] == "post_hoc_reduction" and v["gate"] == "structure"
               and sorted(v["objects"]) == sorted(BAD10) for v in violations)
    assert result["scope_audit"]["state"] == "fail"
    assert sorted(result["unverified_objects"]) == sorted(BAD10)
    assert sorted(result["scope_audit"]["unverified"]["by_gate"]["structure"]) == sorted(BAD10)
    assert result["scope_audit"]["gates"]["structure"]["excluded"] == sorted(BAD10)
    # Other gates that actually covered 50 remain facts.
    assert all(row["state"] == "pass" for row in result["gates"] if row["id"] != "structure")


def test_gate_plan_locks_scope_and_detects_nested_reduction_before_run(gate_module, monkeypatch):
    calls = _install_kernel(monkeypatch, all_names=ALL50)
    plan = _plan(gate_module, _broken_spec(GOOD40, BAD10))
    assert calls == []
    assert plan["scope_audit"]["state"] == "fail"
    assert any(v["code"] == "post_hoc_reduction" and v["gate"] == "structure"
               and sorted(v["objects"]) == sorted(BAD10) for v in plan["scope_audit"]["violations"])
    lock = plan["scope_lock"]
    assert lock["version"] == 1
    assert lock["gate_count"] == 4
    assert lock["gate_digest"]
    assert lock["lock_id"] == plan["scope_lock_id"]
    assert sorted(lock["acceptance"]["objects"]) == sorted(ALL50)
    assert lock["gates"]["structure"]["requested"] == sorted(GOOD40)
    assert lock["gates"]["uv"]["requested"] == sorted(ALL50)
    assert lock["lock_id"] and len(lock["lock_id"]) == 64


def test_scope_lock_blocks_changed_spec_before_execution(gate_module, monkeypatch):
    calls = _install_kernel(monkeypatch, all_names=ALL50)
    plan = _plan(gate_module, _full_spec(ALL50))
    # Whole plan payload is accepted as the lock carrier.
    result = _run(gate_module, _broken_spec(GOOD40, BAD10), scope_lock=plan)
    assert result["ok"] is False
    assert result["verdict"] == "fail"
    assert result["blocked_before_execution"] is True
    assert result["ran"] == 0
    assert result["gates"] == []
    assert calls == []
    lock_audit = result["scope_audit"]["lock"]
    assert lock_audit["provided"] is True
    assert lock_audit["valid"] is False
    assert lock_audit["matches"] is False
    codes = {v["code"] for v in result["scope_audit"]["violations"]}
    assert "lock_mismatch" in codes
    assert "scope_changed" in codes
    assert any(v.get("gate") == "structure" and sorted(v.get("removed") or []) == sorted(BAD10)
               for v in result["scope_audit"]["violations"])

    # A JSON string lock round-trips and lets the unmodified spec run.
    good_plan = _plan(gate_module, _full_spec(ALL50))
    ok = _run(gate_module, _full_spec(ALL50), scope_lock=json.dumps(good_plan["scope_lock"]))
    assert ok["verdict"] == "pass"
    assert ok["ok"] is True
    assert ok["scope_audit"]["lock"]["valid"] is True
    assert calls  # handlers were reached only for the matching lock

    # A tampered lock is rejected before any gate executes.
    tampered = json.loads(json.dumps(good_plan["scope_lock"]))
    tampered["gates"]["structure"]["requested"] = list(GOOD40)
    calls.clear()
    bad = _run(gate_module, _full_spec(ALL50), scope_lock=tampered)
    assert bad["verdict"] == "fail" and bad["blocked_before_execution"] is True
    assert bad["ran"] == 0 and calls == []
    assert any(v["code"] == "lock_mismatch" for v in bad["scope_audit"]["violations"])


def test_missing_items_detected_against_input_and_receipt(gate_module, monkeypatch):
    spec = {"name": "missing", "gates": _gates({"structure": ALL50}, ops=("audit_mesh",))}
    # Receipt reports the 10 names as missing.
    _install_kernel(monkeypatch, all_names=ALL50, mesh_covered=GOOD40, mesh_missing=BAD10)
    r1 = _run(gate_module, spec)
    assert r1["verdict"] == "fail" and r1["ok"] is False
    structure = r1["gates"][0]
    assert structure["audited_state"] == "pass" and structure["state"] == "fail"
    assert sorted(structure["unverified_objects"]) == sorted(BAD10)
    assert any(v["code"] == "missing_items" and v["gate"] == "structure"
               and sorted(v["objects"]) == sorted(BAD10) for v in r1["scope_audit"]["violations"])
    # Even when the sub-op omits its own "missing" list, comparing the requested
    # input list with the receipt's audited names still catches the omission.
    _install_kernel(monkeypatch, all_names=ALL50, mesh_covered=GOOD40, mesh_missing=[])
    r2 = _run(gate_module, spec)
    assert r2["verdict"] == "fail" and r2["ok"] is False
    assert any(v["code"] == "missing_items" and sorted(v["objects"]) == sorted(BAD10)
               for v in r2["scope_audit"]["violations"])
    assert sorted(r2["scope_audit"]["gates"]["structure"]["missing"]) == sorted(BAD10)


def test_declared_acceptance_scope_requires_full_group(gate_module, monkeypatch):
    _install_kernel(monkeypatch, all_names=ALL50)
    spec = {"name": "declared", "scope": {"objects": ALL50},
            "gates": _gates({"structure": GOOD40}, ops=("audit_mesh",))}
    plan = _plan(gate_module, spec)
    assert plan["scope_lock"]["acceptance"]["declared"] is True
    assert plan["scope_lock"]["acceptance"]["source"] == "spec"
    assert plan["scope_lock"]["acceptance"]["objects"] == sorted(ALL50)
    assert any(v["code"] == "scope_omission" and v["gate"] == "structure"
               and sorted(v["objects"]) == sorted(BAD10)
               for v in plan["scope_audit"]["violations"])
    result = _run(gate_module, spec)
    assert result["verdict"] == "fail" and result["ok"] is False
    assert result["scope_audit"]["acceptance"]["declared"] is True
    assert any(v["code"] == "scope_omission" and sorted(v["objects"]) == sorted(BAD10)
               for v in result["scope_audit"]["violations"])
    assert sorted(result["unverified_objects"]) == sorted(BAD10)

    full = {"name": "declared", "scope": {"objects": ALL50},
            "gates": _gates({"structure": ALL50}, ops=("audit_mesh",))}
    ok = _run(gate_module, full)
    assert ok["verdict"] == "pass" and ok["ok"] is True
    assert ok["scope_audit"]["violations"] == []


def _exception(objects, gate_id="structure", **overrides):
    item = {
        "gate": gate_id,
        "objects": list(objects),
        "reason": "detail-only fittings are tracked in the detail ledger",
        "evidence": "detail-ledger.json#rows=10",
        "source": "agent-declared note",
    }
    item.update(overrides)
    return item


def test_valid_declared_exception_only_degrades_and_keeps_unverified(gate_module, monkeypatch):
    _install_kernel(monkeypatch, all_names=ALL50)
    spec = _broken_spec(GOOD40, BAD10)
    spec["exceptions"] = [_exception(BAD10)]
    result = _run(gate_module, spec)
    assert result["ok"] is False
    assert result["verdict"] == "degraded"
    assert result["scope_audit"]["state"] == "degraded"
    structure = next(row for row in result["gates"] if row["id"] == "structure")
    assert structure["state"] == "degraded"
    assert structure["audited_state"] == "pass"
    assert structure["pass_if_value"] is True
    assert sorted(structure["unverified_objects"]) == sorted(BAD10)
    exc = result["scope_audit"]["exceptions"][0]
    assert exc["valid"] is True
    assert exc["approval"] is False
    assert exc["approved"] is False
    assert exc["applied"] is True
    assert sorted(exc["applied_objects"]) == sorted(BAD10)
    assert exc["uncovered_objects"] == []
    assert exc["reason"] and exc["evidence"] and exc["source"]
    assert exc["effect"] == "degraded_only"
    assert sorted(result["unverified_objects"]) == sorted(BAD10)
    assert any(v["gate"] == "structure" and v["disposition"] == "declared_exception"
               for v in result["scope_audit"]["violations"])
    # A declared exception is never an approval: top verdict is not pass.
    assert result["verdict"] != "pass"


def test_invalid_or_partial_exception_cannot_excuse(gate_module, monkeypatch):
    _install_kernel(monkeypatch, all_names=ALL50)
    spec = _broken_spec(GOOD40, BAD10)
    bad = _exception(BAD10)
    del bad["evidence"]
    del bad["source"]
    bad["reason"] = "   "
    spec["exceptions"] = [bad]
    r1 = _run(gate_module, spec)
    assert r1["verdict"] == "fail" and r1["ok"] is False
    exc = r1["scope_audit"]["exceptions"][0]
    assert exc["valid"] is False
    assert exc["applied"] is False
    assert exc["approval"] is False
    for reason in ("reason_required", "evidence_required", "source_required"):
        assert reason in exc["invalid_reasons"]
    assert any(v["code"] == "invalid_exception" for v in r1["scope_audit"]["violations"])
    structure = next(row for row in r1["gates"] if row["id"] == "structure")
    assert structure["state"] == "fail"
    assert sorted(r1["unverified_objects"]) == sorted(BAD10)

    partial = _broken_spec(GOOD40, BAD10)
    partial["exceptions"] = [_exception(BAD10[:5])]
    r2 = _run(gate_module, partial)
    assert r2["verdict"] == "fail" and r2["ok"] is False
    exc2 = r2["scope_audit"]["exceptions"][0]
    assert exc2["valid"] is True and exc2["applied"] is True
    assert sorted(exc2["applied_objects"]) == sorted(BAD10[:5])
    assert sorted(exc2["uncovered_objects"]) == sorted(BAD10[5:])
    structure2 = next(row for row in r2["gates"] if row["id"] == "structure")
    assert structure2["state"] == "fail"
    assert sorted(r2["unverified_objects"]) == sorted(BAD10)
    unapproved = [v for v in r2["scope_audit"]["violations"]
                  if v["gate"] == "structure" and v["disposition"] == "unapproved"]
    assert unapproved and sorted(unapproved[0]["uncovered_objects"]) == sorted(BAD10[5:])


def test_complete_rereview_passes_even_with_declared_exception(gate_module, monkeypatch):
    _install_kernel(monkeypatch, all_names=ALL50)
    spec = _full_spec(ALL50)
    spec["exceptions"] = [_exception(BAD10)]
    result = _run(gate_module, spec)
    assert result["verdict"] == "pass" and result["ok"] is True
    assert result["scope_audit"]["state"] == "pass"
    assert result["scope_audit"]["violations"] == []
    assert result["scope_audit"]["exceptions"][0]["valid"] is True
    assert result["scope_audit"]["exceptions"][0]["applied"] is False
    assert result["unverified_objects"] == []
    assert all(row["state"] == "pass" for row in result["gates"])


def test_standalone_legitimate_scope_and_disjoint_domains_pass(gate_module, monkeypatch):
    _install_kernel(monkeypatch, all_names=ALL50)
    subset = GOOD40[:5]
    spec = {"name": "subset", "gates": _gates({k: subset for k in ("structure", "uv", "measure", "materials")})}
    r1 = _run(gate_module, spec)
    assert r1["verdict"] == "pass" and r1["ok"] is True
    assert r1["scope_audit"]["violations"] == []
    assert r1["unverified_objects"] == []

    # Two genuinely different object domains (disjoint sets) are not an omission.
    domain_a, domain_b = GOOD40[:3], GOOD40[3:6]
    different = {"name": "domains", "gates": _gates({
        "structure": domain_a, "uv": domain_b, "measure": domain_b, "materials": domain_b,
    })}
    r2 = _run(gate_module, different)
    assert r2["verdict"] == "pass" and r2["ok"] is True
    assert r2["scope_audit"]["violations"] == []

    # Pairwise clash gate naturally targets subsets and must not be flagged.
    paired = {"name": "pairstyle", "gates": _gates({"structure": domain_a}, ops=("audit_mesh",)) + [
        {"id": "clash", "op": "audit_interference",
         "args": {"objects_a": [domain_a[0]], "objects_b": [domain_a[1]]},
         "pass_if": "verdict == 'refuted'"},
    ]}
    r3 = _run(gate_module, paired)
    assert r3["verdict"] == "pass" and r3["ok"] is True
    assert r3["scope_audit"]["violations"] == []
    assert r3["scope_audit"]["gates"]["clash"]["reason"] == "pairwise"


def test_scope_all_receipts_without_lock_still_detect_50_to_40(gate_module, monkeypatch):
    # No bpy snapshot and no explicit objects: the uv/measure receipts carry the
    # 50-name universe while the structural gate requested only 40.
    _install_kernel(monkeypatch, all_names=ALL50)
    spec = {"name": "scope-all", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": list(GOOD40)},
         "pass_if": "clean == True"},
        {"id": "uv", "op": "uv_stats", "args": {"scope": "ALL"}, "pass_if": "ok == True"},
        {"id": "measure", "op": "audit_measure", "args": {"scope": "ALL"}, "pass_if": "ok == True"},
        {"id": "materials", "op": "material_scan", "args": {"scope": "ALL"}, "pass_if": "count > 0"},
    ]}
    result = _run(gate_module, spec)
    assert result["verdict"] == "fail" and result["ok"] is False
    assert any(v["code"] == "post_hoc_reduction" and v["gate"] == "structure"
               and sorted(v["objects"]) == sorted(BAD10) for v in result["scope_audit"]["violations"])
    assert sorted(result["unverified_objects"]) == sorted(BAD10)


def test_scope_lock_cannot_be_rewritten_by_new_digest_only(gate_module, monkeypatch):
    calls = _install_kernel(monkeypatch, all_names=ALL50)
    plan = _plan(gate_module, _full_spec(ALL50))
    original_lock_id = plan["scope_lock"]["lock_id"]
    new_digest = _plan(gate_module, _broken_spec(GOOD40, BAD10))["scope_lock"]["lock_id"]
    assert new_digest != original_lock_id

    # A bare new digest, a digest-only shape, or a fresh lock from a different
    # plan must never be accepted in place of the original full lock.
    for bad_lock in (
        new_digest,
        {"scope_lock_id": new_digest},
        {"scope_lock": new_digest},
        {"lock_id": new_digest, "acceptance": {"digest": new_digest}},
    ):
        calls.clear()
        bad = _run(gate_module, _full_spec(ALL50), scope_lock=bad_lock)
        assert bad["ok"] is False and bad["verdict"] == "fail"
        assert bad["blocked_before_execution"] is True and bad["ran"] == 0
        assert calls == []
        assert any(v["code"] == "lock_mismatch" for v in bad["scope_audit"]["violations"])

    # A new valid lock for a freshly rewritten 40-only plan does not match the
    # original 50-object spec either.
    new_plan = _plan(gate_module, _broken_spec(GOOD40, BAD10))
    calls.clear()
    cross = _run(gate_module, _full_spec(ALL50), scope_lock=new_plan["scope_lock"])
    assert cross["ok"] is False and cross["verdict"] == "fail"
    assert cross["blocked_before_execution"] is True and cross["ran"] == 0
    assert calls == []
    codes = {v["code"] for v in cross["scope_audit"]["violations"]}
    assert "lock_mismatch" in codes

    # Changing only the outer summary on the original plan payload neither
    # rewrites the inner lock nor lets a rewritten spec through.
    rewritten = json.loads(json.dumps(plan))
    rewritten["scope_lock_id"] = new_digest
    rewritten["scope_lock"]["acceptance"]["digest"] = new_digest
    calls.clear()
    tampered = _run(gate_module, _full_spec(ALL50), scope_lock=rewritten)
    assert tampered["ok"] is False and tampered["verdict"] == "fail"
    assert tampered["blocked_before_execution"] is True and calls == []
    assert any(v["code"] == "lock_mismatch" for v in tampered["scope_audit"]["violations"])
    rewritten_broken = json.loads(json.dumps(plan))
    rewritten_broken["scope_lock_id"] = new_digest
    calls.clear()
    still_blocked = _run(gate_module, _broken_spec(GOOD40, BAD10), scope_lock=rewritten_broken)
    assert still_blocked["verdict"] == "fail" and still_blocked["ran"] == 0
    assert calls == []
    assert still_blocked["scope_lock_id"] == original_lock_id


def test_explicit_exclusion_report_never_green(gate_module, monkeypatch):
    _install_kernel(monkeypatch, all_names=ALL50)
    spec = _broken_spec(GOOD40, BAD10)
    exc = _exception(BAD10, source="user-approved ticket #123",
                     approval=True, approved=True)
    spec["exceptions"] = [exc]
    result = _run(gate_module, spec)
    assert result["ok"] is False
    assert result["verdict"] == "degraded"
    assert result["verdict"] != "pass"
    assert result["scope_audit"]["state"] == "degraded"
    reported = result["scope_audit"]["exceptions"][0]
    assert reported["valid"] is True and reported["applied"] is True
    assert reported["approval"] is False and reported["approved"] is False
    assert reported["approval_status"] == "declared_not_approved"
    assert reported["effect"] == "degraded_only"
    assert reported["source"] == "user-approved ticket #123"
    structure = next(row for row in result["gates"] if row["id"] == "structure")
    assert structure["state"] == "degraded" and structure["audited_state"] == "pass"
    assert sorted(structure["unverified_objects"]) == sorted(BAD10)
    assert sorted(result["unverified_objects"]) == sorted(BAD10)
    assert any(v["gate"] == "structure" and v["disposition"] == "declared_exception"
               for v in result["scope_audit"]["violations"])
