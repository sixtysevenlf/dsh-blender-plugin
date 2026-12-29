# -*- coding: utf-8 -*-
"""Acceptance-scope lock and scope-consistency rules for gate_plan / gate_run.

These tests stub bpy (no Blender needed) and install a fake kernel whose audit /
uv / material handlers echo the requested objects. They pin the pre-lock and
automatic scope-alignment behavior that catches post-hoc 50 -> 40 screening.
"""
import importlib
import inspect
import json
import os
import sys
import types
from pathlib import Path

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
                    uv_covered=None, measure_covered=None, interference=True, deliver=None,
                    hidden_names=()):
    """Fake K.api(addr) with handlers that echo the requested object set.

    ``all_names`` is the default scene universe for unnamed/scene=ALL checks.
    Optional overrides let tests simulate dropped or hide-filtered objects in receipts.
    """
    calls = []
    all_names = _names(all_names)
    hidden_names = set(_names(hidden_names))

    def requested(args, *, filter_hidden=False):
        names = _names(args.get("objects"))
        if not names:
            scope = str(args.get("scope") or "").upper()
            if scope == "ALL" or all_names:
                names = list(all_names)
        if filter_hidden and hidden_names and not args.get("include_hidden"):
            names = [name for name in names if name not in hidden_names]
        return names

    def audit(sub, args):
        if sub == "mesh":
            names = _names(mesh_covered) if mesh_covered is not None else requested(args)
            return {"ok": True, "clean": True, "state": "pass", "verdict": "pass",
                    "count": len(names), "objects": [{"name": n, "state": "pass"} for n in names],
                    "missing": list(mesh_missing or [])}
        if sub == "measure":
            names = (_names(measure_covered) if measure_covered is not None
                     else requested(args, filter_hidden=True))
            return {"ok": True, "count": len(names), "items": [{"name": n} for n in names],
                    "object_names": names}
        if sub == "connectivity":
            names = requested(args, filter_hidden=True)
            return {"ok": True, "analyzed": True, "object_names": names,
                    "objects": [{"name": n} for n in names],
                    "gate": {"ok": True, "state": "pass", "verdict": "pass"}}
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
    if deliver is not None:
        apis["export.deliver"] = deliver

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


class _DeliverStub:
    """Fake K.api("export.deliver") table recording export / verify subcalls."""

    def __init__(self, export=None, verify=None):
        self.export = export
        self.verify = verify
        self.calls = []

    def _dispatch(self, sub, args=None, **kw):
        if isinstance(args, str):
            payload = json.loads(args) if args.strip() else {}
        else:
            payload = dict(args or {})
        payload.update(kw)
        self.calls.append((sub, payload))
        if sub == "export":
            fn = self.export
        elif sub == "verify":
            fn = self.verify
        else:
            raise LookupError(sub)
        if fn is None:
            return {"ok": True}
        return fn(payload)

    def __call__(self, sub, args=None, **kw):
        return self._dispatch(sub, args, **kw)

    def __getitem__(self, sub):
        return lambda args=None, **kw: self._dispatch(sub, args, **kw)

    def call(self, sub, args=None, **kw):
        return self._dispatch(sub, args, **kw)


def _deliver(gate, *args, **kw):
    return json.loads(gate.gate_deliver(*args, **kw))


def _write_receipt(args, *, omit_ok=False, drop=(), ok=True):
    out_dir = Path(args["dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    name = str(args.get("name") or "model")
    dropped = set(drop)
    names = _names(args.get("objects"))
    objects = [{"name": n, "triangles": 12} for n in names if n not in dropped]
    manifest = out_dir / (name + "_manifest.json")
    manifest.write_text(json.dumps({"objects": objects}), encoding="utf-8")
    (out_dir / (name + ".obj")).write_text("# stub\n", encoding="utf-8")
    receipt = {"dir": str(out_dir), "objects": objects, "manifest": {"path": str(manifest)}}
    if not omit_ok:
        receipt["ok"] = bool(ok)
    if dropped:
        receipt["missing_objects"] = sorted(dropped)
    return receipt


def _subs(stub):
    return [sub for sub, _ in stub.calls]


def test_gate_deliver_keeps_legacy_positional_order_and_non_scope_force(gate_module, monkeypatch, tmp_path):
    params = list(inspect.signature(gate_module.gate_deliver).parameters)
    assert params[:13] == [
        "dir", "objects", "scope", "name", "fmt", "spec", "spec_path", "preset", "overrides",
        "allow_degraded", "force", "reason", "verify",
    ]
    stub = _DeliverStub(export=lambda args: _write_receipt(args),
                        verify=lambda args: {"ok": True})
    _install_kernel(monkeypatch, all_names=ALL50, deliver=stub)

    # Ordinary (non-scope) failure: historical positional force + reason still allow delivery.
    fail_spec = {"name": "ordinary", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": ["Part_001"]},
         "pass_if": "clean == False"}]}
    forced = _deliver(gate_module, str(tmp_path / "forced"), ["Part_001"], None, "model", "obj",
                      fail_spec, None, None, None, False, True, "legacy force", False)
    assert forced["ok"] is True
    assert forced["verdict"] == "fail"
    assert forced["forced"] is True
    assert forced["export_allowed"] is True
    assert "verification" not in forced
    assert _subs(stub) == ["export"]

    # Old 10th positional slot is allow_degraded: ordinary skipped gate may deliver degraded.
    stub.calls.clear()
    degraded_spec = {"name": "degraded", "gates": [
        {"id": "structure", "op": "audit_mesh", "args": {"objects": ["Part_001"]},
         "pass_if": "clean == True", "skip_if_missing": [["missing_key"]]}]}
    degraded = _deliver(gate_module, str(tmp_path / "degraded"), ["Part_001"], None, "model", "obj",
                        degraded_spec, None, None, None, True, False, "", False)
    assert degraded["ok"] is True
    assert degraded["verdict"] == "degraded"
    assert degraded["allow_degraded"] is True
    assert degraded["forced"] is False
    assert degraded["export_allowed"] is True
    assert "verification" not in degraded
    assert _subs(stub) == ["export"]


def test_gate_deliver_normal_kernel_export_and_verify(gate_module, monkeypatch, tmp_path):
    objects = ["Part_001", "Part_002"]
    out_dir = tmp_path / "deliver"
    stub = _DeliverStub(
        export=lambda args: _write_receipt(args),
        verify=lambda args: {"ok": True},
    )
    calls = _install_kernel(monkeypatch, all_names=ALL50, deliver=stub)
    result = _deliver(gate_module, dir=str(out_dir), objects=list(objects), scope=None,
                      name="scope_model", fmt="obj", spec=_full_spec(objects), verify=True)
    assert result["ok"] is True
    assert result["verdict"] == "pass"
    assert result["export_allowed"] is True
    assert result["forced"] is False
    assert result["verification"]["ok"] is True
    delivery = result["delivery"]
    assert Path(delivery["dir"]).resolve() == out_dir.resolve()
    assert [row["name"] for row in delivery["objects"]] == objects
    assert Path(delivery["manifest"]["path"]).is_file()
    assert "export.deliver" in calls
    assert _subs(stub) == ["export", "verify"]
    export_args = stub.calls[0][1]
    assert Path(export_args["dir"]).resolve() == out_dir.resolve()
    assert sorted(export_args["objects"]) == objects
    assert export_args["name"] == "scope_model"
    assert export_args["fmt"] == "obj"
    assert export_args["require_gate"] is False
    assert Path(stub.calls[1][1]["path_or_dir"]).resolve() == out_dir.resolve()


def test_gate_deliver_blocks_scope_bypasses_before_export(gate_module, monkeypatch, tmp_path):
    out_dir = tmp_path / "blocked"
    full_spec = _full_spec(ALL50)
    full_plan = _plan(gate_module, full_spec)
    wrong_lock = _plan(gate_module, _full_spec(GOOD40))["scope_lock"]
    reduced = _broken_spec(GOOD40, BAD10)
    reduced_with_exception = _broken_spec(GOOD40, BAD10)
    reduced_with_exception["exceptions"] = [_exception(BAD10)]
    stub = _DeliverStub(
        export=lambda args: _write_receipt(args),
        verify=lambda args: {"ok": True},
    )
    _install_kernel(monkeypatch, all_names=ALL50, deliver=stub)

    def assert_blocked(case, **kw):
        stub.calls.clear()
        result = _deliver(gate_module, dir=str(out_dir), **kw)
        assert result.get("ok") is False, (case, result)
        assert result.get("blocked") is True, (case, result)
        assert result.get("export_allowed") is not True, (case, result)
        assert "delivery" not in result, (case, result)
        assert stub.calls == [], (case, stub.calls)
        files = sorted(out_dir.rglob("*")) if out_dir.exists() else []
        assert files == [], (case, files)

    assert_blocked("scope_lock mismatch force", objects=list(ALL50), spec=full_spec,
                   scope_lock=wrong_lock, force=True, reason="override lock")
    assert_blocked("scope_lock mismatch allow_degraded", objects=list(ALL50), spec=full_spec,
                   scope_lock=wrong_lock, allow_degraded=True)
    assert_blocked("50-to-40 force", objects=list(ALL50), spec=reduced,
                   force=True, reason="override reduction")
    assert_blocked("50-to-40 allow_degraded", objects=list(ALL50), spec=reduced_with_exception,
                   allow_degraded=True)
    assert_blocked("verify A export B force", objects=["Part_999"], spec=full_spec,
                   scope_lock=full_plan["scope_lock"], force=True, reason="ship other part")


def _receipt_case(gate_module, monkeypatch, tmp_path, spec, export_fn, verify_fn):
    out_dir = tmp_path / "deliver"
    stub = _DeliverStub(export=export_fn, verify=verify_fn)
    _install_kernel(monkeypatch, all_names=ALL50, deliver=stub)
    result = _deliver(gate_module, dir=str(out_dir), objects=["Part_001", "Part_002"],
                      scope=None, name="model", fmt="obj", spec=spec, verify=True)
    return result, stub


def test_gate_deliver_rejects_incomplete_export_receipts(gate_module, monkeypatch, tmp_path):
    spec = _full_spec(["Part_001", "Part_002"])
    verify_ok = lambda args: {"ok": True}

    missing_ok, stub = _receipt_case(gate_module, monkeypatch, tmp_path, spec,
                                     lambda args: _write_receipt(args, omit_ok=True), verify_ok)
    assert "export" in _subs(stub)
    assert missing_ok.get("ok") is False
    assert missing_ok.get("export_allowed") is not True

    dropped, stub = _receipt_case(gate_module, monkeypatch, tmp_path, spec,
                                  lambda args: _write_receipt(args, drop=["Part_002"]), verify_ok)
    assert "export" in _subs(stub)
    assert dropped.get("ok") is False
    assert dropped.get("export_allowed") is not True

    failed, stub = _receipt_case(gate_module, monkeypatch, tmp_path, spec,
                                 lambda args: _write_receipt(args, ok=False), verify_ok)
    assert "export" in _subs(stub)
    assert failed.get("ok") is False
    assert failed.get("export_allowed") is not True


def test_gate_deliver_rejects_unverified_or_raising_verify(gate_module, monkeypatch, tmp_path):
    spec = _full_spec(["Part_001", "Part_002"])
    export_ok = lambda args: _write_receipt(args)

    no_ok, stub = _receipt_case(gate_module, monkeypatch, tmp_path, spec,
                                export_ok, lambda args: {})
    assert _subs(stub) == ["export", "verify"]
    assert no_ok.get("ok") is False
    assert no_ok.get("export_allowed") is not True

    def raising_verify(args):
        raise RuntimeError("verify exploded")

    raised, stub = _receipt_case(gate_module, monkeypatch, tmp_path, spec, export_ok, raising_verify)
    assert _subs(stub) == ["export", "verify"]
    assert raised.get("ok") is False
    assert raised.get("export_allowed") is not True
    assert (raised.get("verification") or {}).get("ok") is False


class _SnapshotObject:
    def __init__(self, name, *, visible=True, hide_render=False, hide_viewport=False, selected=False):
        self.name = name
        self.type = "MESH"
        self.data = types.SimpleNamespace(name=name + "Mesh")
        self.hide_render = hide_render
        self.hide_viewport = hide_viewport
        self._visible = visible
        self._selected = selected

    def visible_get(self):
        return self._visible

    def select_get(self):
        return self._selected


class _SnapshotViewObjects:
    def __init__(self, objects, active=None):
        self._objects = list(objects)
        self.active = active

    def __iter__(self):
        return iter(self._objects)

    def __len__(self):
        return len(self._objects)

    def __getitem__(self, index):
        return self._objects[index]


def _install_snapshot(monkeypatch, objects, *, selected=(), active=None, collections=()):
    bpy = sys.modules["bpy"]
    monkeypatch.setattr(bpy, "data",
                        types.SimpleNamespace(objects=list(objects), collections=list(collections),
                                              materials=[], meshes=[], scenes=[]),
                        raising=False)
    monkeypatch.setattr(bpy, "context",
                        types.SimpleNamespace(
                            scene=types.SimpleNamespace(objects=list(objects)),
                            view_layer=types.SimpleNamespace(
                                objects=_SnapshotViewObjects(objects, active=active)),
                            selected_objects=list(selected)),
                        raising=False)


def test_declared_empty_acceptance_scopes_never_pass(gate_module, monkeypatch):
    objects = ["Cube_A", "Cube_B"]
    _install_kernel(monkeypatch, all_names=objects)
    _install_snapshot(monkeypatch, [_SnapshotObject("Cube_A"), _SnapshotObject("Cube_B")],
                      collections=[types.SimpleNamespace(name="EmptyCol", objects=[], all_objects=[])])
    baseline = _plan(gate_module, _full_spec(objects))
    assert baseline["scope_audit"]["state"] == "pass"
    cases = [
        ("empty list", []),
        ("empty objects", {"objects": []}),
        ("empty collections", {"collections": []}),
        ("empty collection member", {"collections": ["EmptyCol"]}),
        ("empty collection name", "EmptyCol"),
        ("empty selected", "SELECTED"),
        ("empty selected dict", {"scope": "SELECTED"}),
    ]
    for label, scope in cases:
        spec = _full_spec(objects)
        spec["scope"] = scope
        plan = _plan(gate_module, spec)
        assert plan["scope_audit"]["state"] == "fail", (label, plan["scope_audit"])
        assert plan["scope_audit"]["violations"], label
        assert plan["scope_state"] == "fail", label
        result = _run(gate_module, spec)
        assert result["ok"] is False, (label, result)
        assert result["verdict"] == "fail", (label, result)
        assert result["scope_audit"]["state"] == "fail", (label, result["scope_audit"])
        assert result["scope_audit"]["violations"], label


def test_missing_collection_and_empty_active_fail_closed(gate_module, monkeypatch):
    objects = ["Cube_A", "Cube_B"]
    _install_kernel(monkeypatch, all_names=objects)
    _install_snapshot(monkeypatch, [_SnapshotObject("Cube_A"), _SnapshotObject("Cube_B")],
                      collections=[types.SimpleNamespace(name="EmptyCol", objects=[], all_objects=[])])
    cases = [
        ("missing collection", {"collections": ["NoSuchCol"]}),
        ("missing collection name", "NoSuchCol"),
        ("active without mesh", {"scope": "ACTIVE"}),
        ("active without mesh string", "ACTIVE"),
    ]
    for label, scope in cases:
        spec = _full_spec(objects)
        spec["scope"] = scope
        try:
            plan = _plan(gate_module, spec)
        except TypeError as exc:
            pytest.fail("gate_plan raised TypeError for %s: %s" % (label, exc))
        assert plan["scope_audit"]["state"] == "fail", (label, plan["scope_audit"])
        assert plan["scope_audit"]["violations"], label
        assert plan["scope_state"] == "fail", label
        try:
            result = _run(gate_module, spec)
        except TypeError as exc:
            pytest.fail("gate_run raised TypeError for %s: %s" % (label, exc))
        assert result["ok"] is False, (label, result)
        assert result["verdict"] == "fail", (label, result)
        assert result["scope_audit"]["state"] == "fail", (label, result["scope_audit"])
        assert result["scope_audit"]["violations"], label


def test_default_measure_and_connectivity_ignore_hidden_objects(gate_module, monkeypatch):
    visible = ["Visible_A", "Visible_B"]
    hidden_name = "Hidden_C"
    names = visible + [hidden_name]
    for label, hidden_kwargs in (
        ("hide_render", {"visible": True, "hide_render": True}),
        ("hide_viewport", {"visible": False, "hide_viewport": True}),
    ):
        objects = [_SnapshotObject("Visible_A"), _SnapshotObject("Visible_B"),
                   _SnapshotObject(hidden_name, **hidden_kwargs)]
        _install_snapshot(monkeypatch, objects)
        _install_kernel(monkeypatch, all_names=names, hidden_names=[hidden_name])
        spec = {"name": "default-hidden", "gates": [
            {"id": "measure", "op": "audit_measure", "args": {"neighbors": False},
             "pass_if": "ok == True"},
            {"id": "connectivity", "op": "audit_connectivity", "args": {},
             "pass_if": "gate['verdict'] == 'pass'"}]}
        result = _run(gate_module, spec)
        assert result["ok"] is True, (label, result)
        assert result["verdict"] == "pass", (label, result)
        assert result["scope_audit"]["state"] == "pass", (label, result["scope_audit"])
        assert result["scope_audit"]["violations"] == [], (label, result["scope_audit"]["violations"])
        assert result["unverified_objects"] == [], label

        declared = dict(spec, scope={"objects": list(names)})
        denied = _run(gate_module, declared)
        assert denied["ok"] is False, (label, denied)
        assert denied["verdict"] == "fail", (label, denied)
        assert denied["scope_audit"]["state"] == "fail", (label, denied["scope_audit"])
        assert any(hidden_name in (v.get("objects") or [])
                   for v in denied["scope_audit"]["violations"]), label

        allowed = {"name": "default-hidden-allowed", "scope": {"objects": list(names)}, "gates": [
            {"id": "measure", "op": "audit_measure",
             "args": {"neighbors": False, "include_hidden": True}, "pass_if": "ok == True"},
            {"id": "connectivity", "op": "audit_connectivity",
             "args": {"include_hidden": True}, "pass_if": "gate['verdict'] == 'pass'"}]}
        ok = _run(gate_module, allowed)
        assert ok["ok"] is True, (label, ok)
        assert ok["verdict"] == "pass", (label, ok)
        assert ok["scope_audit"]["state"] == "pass", (label, ok["scope_audit"])
        assert ok["scope_audit"]["violations"] == [], (label, ok["scope_audit"]["violations"])
