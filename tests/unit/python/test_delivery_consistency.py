# -*- coding: utf-8 -*-
"""Delivery file-consistency verification (task 1.55) without Blender.

Revised safety contract pinned here:
- verification is read-only and never executes any external process/script;
- external_checks accepts only diagnostic status records: non-zero, missing
  status, timeout or incomplete block; hand-filled success is untrusted and can
  never impersonate a trusted execution or elevate a delivery to pass;
- a complete receipt verifies file by file while partial passes never become a
  whole-delivery pass; missing, replaced, out-of-bounds (including symlink /
  junction escapes) or undeclared files never pass;
- the manifest itself must stay inside the delivery root;
- verification separates format consistency from modeling quality and never
  issues an authorization.
"""
import hashlib
import importlib
import json
import os
import struct
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
_deliver = None


@pytest.fixture(scope="module", autouse=True)
def _deliver_module():
    """Load deliver with a local bpy stub; restore modules so other tests stay clean."""
    global _deliver
    saved_modules = dict(sys.modules)
    saved_path = list(sys.path)
    try:
        import bpy_stub

        bpy_stub.install()
        if str(PACKAGE_ROOT) not in sys.path:
            sys.path.insert(0, str(PACKAGE_ROOT))
        _deliver = importlib.import_module("dsh_blender_runtime.export.deliver")
        yield _deliver
    finally:
        _deliver = None
        sys.path[:] = saved_path
        for name in list(sys.modules):
            if name in saved_modules:
                continue
            if name == "bpy" or name.startswith(("bpy.", "mathutils", "bmesh", "dsh_blender_runtime", "requests")):
                del sys.modules[name]
        sys.modules.update(saved_modules)

OBJ_TEXT = """# DSH deliver v1  name=part  fmt=obj
# objects=1 triangles=1 vertices=4
# units: 1 unit
# normalize: not applied
v 0.0 0.0 0.0
v 1.0 0.0 0.0
v 0.0 1.0 0.0
v 0.0 0.0 1.0
vn 0.0 0.0 1.0
g Cube
usemtl mat_a
f 1//1 2//1 3//1
"""
MTL_TEXT = "newmtl mat_a\nKd 0.500000 0.500000 0.500000\n"
UNITS = {
    "note": "1 Blender unit = 1.0 m = 1000.0 mm (scene.unit_settings.scale_length=1.0)",
    "meters_per_unit": 1.0,
    "millimeters_per_unit": 1000.0,
}
NORMALIZE = {
    "applied": False,
    "target_half_extent": 1.0,
    "bbox_before_min": [0.0, 0.0, 0.0],
    "bbox_before_max": [1.0, 1.0, 1.0],
    "bbox_before_size": [1.0, 1.0, 1.0],
    "center": [0.5, 0.5, 0.5],
    "scale": 1.0,
    "center_offset": [0.0, 0.0, 0.0],
    "bbox_after_min": [0.0, 0.0, 0.0],
    "bbox_after_max": [1.0, 1.0, 1.0],
    "bbox_after_size": [1.0, 1.0, 1.0],
    "recover": "p_orig = p_out / scale + center",
}


@pytest.fixture(autouse=True)
def _isolated_kernel(monkeypatch):
    """Fresh in-memory kernel state per test; no Blender, no shared last export."""
    kernel = types.ModuleType("dsh_rt_kernel")
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", kernel)
    return kernel


def _md5(raw):
    return hashlib.md5(raw).hexdigest()


def _record(root, role, filename, raw, **extra):
    path = root / filename
    path.write_bytes(raw)
    rec = {
        "role": role,
        "name": filename,
        "path": str(path),
        "bytes": len(raw),
        "md5": _md5(raw),
    }
    rec.update(extra)
    return rec


def _make_delivery(root, name="part", fmt="obj", with_mtl=True):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    files = []
    files_by_role = {}
    if fmt == "obj":
        obj_extra = {"triangles": 1, "vertices": 4, "normals": 1, "groups": 1, "usemtl": 1, "usemtl_unique": 1}
        files.append(_record(root, "obj", name + ".obj", OBJ_TEXT.encode("utf-8"), **obj_extra))
        files_by_role["obj"] = root / (name + ".obj")
        if with_mtl:
            files.append(_record(root, "mtl", name + ".mtl", MTL_TEXT.encode("utf-8"), materials=1))
            files_by_role["mtl"] = root / (name + ".mtl")
        counts = {"objects": 1, "triangles": 1, "vertices": 4, "materials": 1, "groups": 1, "usemtl": 1, "usemtl_unique": 1}
    else:
        raw = struct.pack("<80sI", b"DSH delivery test STL", 1) + struct.pack(
            "<12fH", 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0
        )
        files.append(_record(root, "stl", name + ".stl", raw, triangles=1, groups=1))
        files_by_role["stl"] = root / (name + ".stl")
        counts = {"objects": 1, "triangles": 1, "vertices": 4, "materials": 1, "groups": 1, "usemtl": 1, "usemtl_unique": 1}
    manifest = {
        "tool": "dsh-deliver",
        "api_version": 1,
        "generated_at": "2026-01-01 00:00:00",
        "name": name,
        "fmt": fmt,
        "dir": str(root),
        "files": files,
        "objects": [{"name": "Cube", "triangles": counts["triangles"]}],
        "counts": counts,
        "materials": [],
        "units": dict(UNITS),
        "normalize": dict(NORMALIZE),
        "guessed_colors": [],
        "material_color_sources": {},
        "excluded_hidden": 0,
        "warnings": [],
        "boundary": "test",
        "recovery_rule": "p_orig = p_out / normalize.scale + normalize.center",
    }
    manifest_path = root / (name + "_manifest.json")
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "root": root,
        "name": name,
        "fmt": fmt,
        "manifest_path": manifest_path,
        "manifest": manifest,
        "files": files_by_role,
    }


def _write_manifest(delivery, manifest=None):
    delivery["manifest_path"].write_text(
        json.dumps(manifest if manifest is not None else delivery["manifest"], ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _verify(target, **kwargs):
    args = {"path_or_dir": str(target)}
    args.update(kwargs)
    return json.loads(_deliver.d_dispatch("verify", args))


def _failed(payload):
    return list(payload.get("failed_checks") or [])


def _dir_link(target, link):
    """Create a directory link: symlink when permitted, otherwise a Windows junction."""
    try:
        os.symlink(str(target), str(link), target_is_directory=True)
        return "symlink"
    except (OSError, NotImplementedError):
        if os.name != "nt":
            raise
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
        return "junction"


def _assert_link_escape_rejected(delivery, link_name):
    manifest = json.loads(json.dumps(delivery["manifest"]))
    manifest["files"][0]["path"] = link_name + "/part.obj"
    _write_manifest(delivery, manifest)
    payload = _verify(delivery["root"])
    assert payload["ok"] is False
    assert "file_within_root:part.obj" in _failed(payload)
    assert [o["name"] for o in payload["consistency"]["out_of_bounds"]] == ["part.obj"]
    assert any(item["kind"] == "out_of_bounds" for item in payload["rejected"])
    assert "part.obj" not in payload["consistency"]["delivered"]
    assert "part.obj" not in (payload.get("observed", {}).get("files") or {})


def test_complete_delivery_passes_with_explicit_scope_and_boundaries(tmp_path):
    delivery = _make_delivery(tmp_path / "ok")
    payload = _verify(delivery["root"])
    assert payload["ok"] is True, payload.get("failed_checks")
    assert payload["failed"] == 0 and payload["failed_checks"] == []
    assert all(c["ok"] for c in payload["checks"])
    names = {c["name"] for c in payload["checks"]}
    for required in (
        "manifest_files_present",
        "manifest_entry_valid:part.obj",
        "manifest_entry_valid:part.mtl",
        "manifest_role_match:part.obj",
        "manifest_due_complete",
        "manifest_counts_valid",
        "file_within_root:part.obj",
        "file_within_root:part.mtl",
    ):
        assert required in names, required
    assert payload["scope"] == "delivery_file_consistency"
    assert payload["quality"]["assessed"] is False
    assert payload["quality"]["verdict"] == "not_assessed"
    assert payload["authorization"]["granted"] is False
    assert payload["rejected"] == []
    assert payload["external_checks"] == []
    assert any("建模质量" in item for item in payload["uncovered"])
    assert any("外部诊断状态" in item for item in payload["uncovered"])
    consistency = payload["consistency"]
    assert consistency["due"] == ["part.mtl", "part.obj", "part_manifest.json"]
    assert consistency["delivered"] == ["part.mtl", "part.obj", "part_manifest.json"]
    assert consistency["missing"] == []
    assert consistency["replaced"] == []
    assert consistency["out_of_bounds"] == []
    assert consistency["undeclared"] == []


def test_single_file_and_manifest_verification_stay_compatible(tmp_path):
    delivery = _make_delivery(tmp_path / "single")
    (delivery["root"] / "aaa_manifest.json").write_text("{not json", encoding="utf-8")
    by_file = _verify(delivery["files"]["obj"])
    assert by_file["ok"] is True, by_file.get("failed_checks")
    assert by_file["manifest_source"] == "auto"
    assert by_file["manifest"] == str(delivery["manifest_path"])
    by_manifest = _verify(delivery["manifest_path"])
    assert by_manifest["ok"] is True, by_manifest.get("failed_checks")


def test_legacy_single_file_fallback_works_but_directory_verify_stays_strict(tmp_path):
    delivery = _make_delivery(tmp_path / "moved", with_mtl=False)
    stale = str(tmp_path / "gone" / "part.obj")
    delivery["manifest"]["files"][0]["path"] = stale
    _write_manifest(delivery)
    single = _verify(delivery["files"]["obj"])
    assert single["ok"] is True, single.get("failed_checks")
    assert single["consistency"]["delivered"] == ["part.obj", "part_manifest.json"]
    directory = _verify(delivery["root"])
    assert directory["ok"] is False
    assert "file_within_root:part.obj" in _failed(directory)
    assert directory["consistency"]["out_of_bounds"]
    assert "part.obj" not in directory["consistency"]["delivered"]


def test_missing_file_fails_whole_delivery_even_when_other_files_pass(tmp_path):
    delivery = _make_delivery(tmp_path / "missing")
    delivery["files"]["mtl"].unlink()
    payload = _verify(delivery["root"])
    assert payload["ok"] is False
    assert "file_exists:part.mtl" in _failed(payload)
    assert payload["passed"] > 0
    consistency = payload["consistency"]
    assert [m["name"] for m in consistency["missing"]] == ["part.mtl"]
    assert consistency["delivered"] == ["part.obj", "part_manifest.json"]
    assert any(item["kind"] == "missing" for item in payload["rejected"])


def test_replaced_file_and_stale_hash_fail(tmp_path):
    delivery = _make_delivery(tmp_path / "replaced")
    obj_path = delivery["files"]["obj"]
    raw = obj_path.read_bytes()
    obj_path.write_bytes(raw.replace(b"# DSH deliver v1", b"# DSH deliver v2"))
    payload = _verify(delivery["root"])
    assert payload["ok"] is False
    assert "md5_match:part.obj" in _failed(payload)
    assert "size_match:part.obj" not in _failed(payload)
    replaced = payload["consistency"]["replaced"]
    assert [r["name"] for r in replaced] == ["part.obj"]
    assert replaced[0]["reason"] == "md5_mismatch"
    assert any(item["kind"] == "replaced" for item in payload["rejected"])
    assert payload["consistency"]["delivered"] == ["part.mtl", "part_manifest.json"]

    with obj_path.open("a", encoding="utf-8") as fh:
        fh.write("f 1//1 2//1 3//1\n")
    payload2 = _verify(delivery["root"])
    assert payload2["ok"] is False
    assert "size_match:part.obj" in _failed(payload2)
    assert "triangle_count_match:part.obj" in _failed(payload2)
    assert "size_mismatch" in payload2["consistency"]["replaced"][0]["reason"]


def test_out_of_bounds_manifest_paths_are_rejected_and_never_read(tmp_path):
    delivery = _make_delivery(tmp_path / "bounded")
    outside = tmp_path / "outside.obj"
    outside.write_bytes(delivery["files"]["obj"].read_bytes())

    relative = json.loads(json.dumps(delivery["manifest"]))
    relative["files"][0]["path"] = "../outside.obj"
    _write_manifest(delivery, relative)
    payload = _verify(delivery["root"])
    assert payload["ok"] is False
    assert "file_within_root:part.obj" in _failed(payload)
    assert [o["name"] for o in payload["consistency"]["out_of_bounds"]] == ["part.obj"]
    assert any(item["kind"] == "out_of_bounds" for item in payload["rejected"])
    assert "part.obj" not in payload["consistency"]["delivered"]
    assert "part.obj" not in (payload.get("observed", {}).get("files") or {})

    absolute = json.loads(json.dumps(delivery["manifest"]))
    absolute["files"][0]["path"] = str(outside)
    absolute["files"][0]["name"] = "outside.obj"
    _write_manifest(delivery, absolute)
    payload2 = _verify(delivery["root"])
    assert payload2["ok"] is False
    assert any(item["kind"] == "out_of_bounds" for item in payload2["rejected"])
    assert "part.obj" not in payload2["consistency"]["delivered"]
    assert "outside.obj" not in payload2["consistency"]["delivered"]
    assert "outside.obj" not in (payload2.get("observed", {}).get("files") or {})


def test_directory_link_escape_is_rejected_without_reading(tmp_path):
    delivery = _make_delivery(tmp_path / "linkroot")
    outside_dir = tmp_path / "outside_dir"
    outside_dir.mkdir()
    (outside_dir / "part.obj").write_bytes(delivery["files"]["obj"].read_bytes())
    kind = _dir_link(outside_dir, delivery["root"] / "esc")
    assert kind in ("symlink", "junction")
    _assert_link_escape_rejected(delivery, "esc")


def test_native_junction_or_symlink_escape_is_rejected(tmp_path):
    delivery = _make_delivery(tmp_path / "native_link")
    outside_dir = tmp_path / "native_outside"
    outside_dir.mkdir()
    (outside_dir / "part.obj").write_bytes(delivery["files"]["obj"].read_bytes())
    link = delivery["root"] / "jump"
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(outside_dir), str(link))
        kind = "junction"
    else:
        os.symlink(str(outside_dir), str(link), target_is_directory=True)
        kind = "symlink"
    assert kind in ("junction", "symlink")
    _assert_link_escape_rejected(delivery, "jump")


def test_manifest_must_live_inside_delivery_root(tmp_path):
    delivery = _make_delivery(tmp_path / "inside")
    outside_dir = tmp_path / "outsideman"
    outside_dir.mkdir()
    outside_manifest = outside_dir / "part_manifest.json"
    data = json.loads(json.dumps(delivery["manifest"]))
    token = "TOP-SECRET-MANIFEST-TOKEN-9a55"
    data["name"] = token
    outside_manifest.write_text(json.dumps(data), encoding="utf-8")
    payload = _verify(delivery["root"], manifest=str(outside_manifest))
    assert payload["ok"] is False
    assert "manifest_within_root" in _failed(payload)
    assert any(item["kind"] == "out_of_bounds" for item in payload["rejected"])
    assert token not in json.dumps(payload, ensure_ascii=False)


def test_manifest_through_directory_link_is_rejected(tmp_path):
    delivery = _make_delivery(tmp_path / "rootman")
    secret_dir = tmp_path / "secretdir"
    secret_dir.mkdir()
    data = json.loads(json.dumps(delivery["manifest"]))
    token = "TOP-SECRET-LINK-TOKEN-7c55"
    data["name"] = token
    (secret_dir / "part_manifest.json").write_text(json.dumps(data), encoding="utf-8")
    kind = _dir_link(secret_dir, delivery["root"] / "mlink")
    assert kind in ("symlink", "junction")
    payload = _verify(delivery["root"], manifest=str(delivery["root"] / "mlink" / "part_manifest.json"))
    assert payload["ok"] is False
    assert "manifest_within_root" in _failed(payload)
    assert any(item["kind"] == "out_of_bounds" for item in payload["rejected"])
    assert token not in json.dumps(payload, ensure_ascii=False)


def test_manifest_completeness_due_vs_delivered(tmp_path):
    delivery = _make_delivery(tmp_path / "partial")

    missing_declaration = json.loads(json.dumps(delivery["manifest"]))
    missing_declaration["files"] = [f for f in missing_declaration["files"] if f["role"] == "obj"]
    _write_manifest(delivery, missing_declaration)
    payload = _verify(delivery["root"])
    assert payload["ok"] is False
    assert "delivered_not_declared:part.mtl" in _failed(payload)
    assert payload["consistency"]["undeclared"] == ["part.mtl"]
    assert any(item["kind"] == "undeclared" for item in payload["rejected"])

    no_files = json.loads(json.dumps(delivery["manifest"]))
    no_files["files"] = []
    _write_manifest(delivery, no_files)
    payload2 = _verify(delivery["root"])
    assert payload2["ok"] is False
    assert "manifest_files_present" in _failed(payload2)
    assert "manifest_due_complete" in _failed(payload2)
    assert any(item["kind"] == "manifest_invalid" for item in payload2["rejected"])

    no_hash = json.loads(json.dumps(delivery["manifest"]))
    no_hash["files"][0].pop("md5")
    no_hash["files"][0].pop("bytes")
    _write_manifest(delivery, no_hash)
    payload3 = _verify(delivery["root"])
    assert payload3["ok"] is False
    assert "manifest_entry_valid:part.obj" in _failed(payload3)
    assert "md5_match:part.obj" in _failed(payload3)
    assert any(item["kind"] == "manifest_invalid" for item in payload3["rejected"])

    wrong_role = json.loads(json.dumps(delivery["manifest"]))
    wrong_role["files"][0]["role"] = "mtl"
    _write_manifest(delivery, wrong_role)
    payload4 = _verify(delivery["root"])
    assert payload4["ok"] is False
    assert "manifest_role_match:part.obj" in _failed(payload4)
    assert "manifest_due_complete" in _failed(payload4)


def test_non_object_manifest_is_rejected_without_crashing(tmp_path):
    delivery = _make_delivery(tmp_path / "badjson")
    delivery["manifest_path"].write_text("[]", encoding="utf-8")
    payload = _verify(delivery["root"])
    assert payload["ok"] is False
    assert payload["rejected"]
    assert payload["quality"]["assessed"] is False


def test_stl_delivery_is_complete_and_missing_stl_fails(tmp_path):
    delivery = _make_delivery(tmp_path / "stl", fmt="stl")
    ok = _verify(delivery["root"])
    assert ok["ok"] is True, ok.get("failed_checks")
    assert ok["consistency"]["due"] == ["part.stl", "part_manifest.json"]
    delivery["files"]["stl"].unlink()
    payload = _verify(delivery["root"])
    assert payload["ok"] is False
    assert "file_exists:part.stl" in _failed(payload)
    assert [m["name"] for m in payload["consistency"]["missing"]] == ["part.stl"]


def test_command_declarations_are_rejected_without_execution_or_secret_read(tmp_path):
    delivery = _make_delivery(tmp_path / "cmdguard")
    secret = tmp_path / "secret.txt"
    token = "TOP-SECRET-DELIVERY-TOKEN-1f55"
    secret.write_text(token, encoding="utf-8")
    sentinel = tmp_path / "sentinel.txt"
    script = (
        "import pathlib;"
        "p = pathlib.Path(r'%s');"
        "p.write_text(pathlib.Path(r'%s').read_text(encoding='utf-8'), encoding='utf-8');"
        "print(p.read_text(encoding='utf-8'))" % (sentinel, secret)
    )
    payload = _verify(
        delivery["root"],
        external_checks=[
            {"name": "runner", "cmd": [sys.executable, "-c", script], "timeout_s": 30},
            {"name": "argv-runner", "argv": [sys.executable, "-c", script]},
            {"name": "shell-runner", "command": "echo ran"},
            {"name": "script-runner", "script": script},
        ],
    )
    assert payload["ok"] is False
    assert sentinel.exists() is False, "external command declarations must never be launched"
    assert token not in json.dumps(payload, ensure_ascii=False)
    assert [rec["name"] for rec in payload["external_checks"]] == [
        "runner",
        "argv-runner",
        "shell-runner",
        "script-runner",
    ]
    assert all(rec["executed"] is False and rec["trusted"] is False for rec in payload["external_checks"])
    for name in ("runner", "argv-runner", "shell-runner", "script-runner"):
        assert "external_check:" + name in _failed(payload)
    assert any(item["kind"] == "external_check_invalid" for item in payload["rejected"])


def test_external_state_is_diagnostic_only_and_never_passes(tmp_path):
    delivery = _make_delivery(tmp_path / "states")
    cases = [
        ("manual-pass", {"name": "manual-pass", "status": "pass", "exit_code": 0}, "external_check_untrusted", "hand_filled_success"),
        ("ok-word", {"name": "ok-word", "status": "ok", "timed_out": False, "complete": True}, "external_check_untrusted", "hand_filled_success"),
        ("nonzero", {"name": "nonzero", "status": "fail", "exit_code": 3}, "external_check_blocked", "nonzero_exit"),
        ("fail-status", {"name": "fail-status", "status": "failed"}, "external_check_blocked", "failed"),
        ("no-status", {"name": "no-status", "exit_code": 0}, "external_check_blocked", "missing_status"),
        ("empty-status", {"name": "empty-status", "status": ""}, "external_check_blocked", "missing_status"),
        ("missing-state", {"name": "missing-state", "status": "missing"}, "external_check_blocked", "missing_status"),
        ("timeout", {"name": "timeout", "status": "pass", "timed_out": True}, "external_check_blocked", "timeout"),
        ("timeout-word", {"name": "timeout-word", "status": "timeout"}, "external_check_blocked", "timeout"),
        ("incomplete", {"name": "incomplete", "status": "pass", "complete": False}, "external_check_blocked", "incomplete"),
        ("incomplete-word", {"name": "incomplete-word", "status": "incomplete"}, "external_check_blocked", "incomplete"),
        ("contradict", {"name": "contradict", "status": "pass", "exit_code": 7}, "external_check_blocked", "nonzero_exit"),
        ("unknown", {"name": "unknown", "status": "maybe"}, "external_check_blocked", "unknown_status"),
    ]
    for label, item, kind, reason in cases:
        payload = _verify(delivery["root"], external_checks=[item])
        assert payload["ok"] is False, label
        assert "external_check:" + label in _failed(payload), (label, _failed(payload))
        assert any(entry["kind"] == kind and entry["reason"] == reason for entry in payload["rejected"]), (
            label,
            payload["rejected"],
        )
        record = payload["external_checks"][0]
        assert record["ok"] is False and record["executed"] is False and record["trusted"] is False, (label, record)

    empty = _verify(delivery["root"], external_checks=[])
    assert empty["ok"] is True, empty.get("failed_checks")
    assert empty["external_checks"] == []
    assert any("外部诊断状态" in item for item in empty["uncovered"])


def test_external_state_rejects_hand_filled_trust_and_invalid_shapes(tmp_path):
    delivery = _make_delivery(tmp_path / "badstate")
    invalid_items = [
        {"name": "self-ok", "status": "pass", "ok": True},
        {"name": "self-trusted", "status": "pass", "trusted": True},
        {"name": "self-executed", "status": "pass", "executed": True},
        {"name": "authorize", "status": "pass", "authorization": "granted"},
        {"name": "bad-code", "status": "fail", "exit_code": "1"},
        {"name": "bad-flag", "status": "pass", "timed_out": "no"},
        {"name": "bad-status", "status": 3},
        {"name": "", "status": "fail"},
        "not-an-object",
    ]
    payload = _verify(delivery["root"], external_checks=invalid_items)
    assert payload["ok"] is False
    assert all(not c["ok"] for c in payload["checks"] if c["name"].startswith("external_check:"))
    assert all(rec["executed"] is False and rec["trusted"] is False for rec in payload["external_checks"])
    assert sum(1 for item in payload["rejected"] if item["kind"] == "external_check_invalid") >= len(invalid_items)
    for bad in ({"name": "x", "status": "pass"}, "cmd", {"cmd": ["x"]}):
        rejected = _verify(delivery["root"], external_checks=bad)
        assert rejected["ok"] is False
        assert any(item["kind"] == "external_check_invalid" for item in rejected["rejected"])


def test_external_state_cannot_override_failed_file_checks(tmp_path):
    delivery = _make_delivery(tmp_path / "override")
    delivery["files"]["mtl"].unlink()
    payload = _verify(
        delivery["root"],
        external_checks=[{"name": "honest-pass", "status": "pass", "exit_code": 0}],
    )
    assert payload["ok"] is False
    assert "file_exists:part.mtl" in _failed(payload)
    assert any(item["kind"] == "external_check_untrusted" for item in payload["rejected"])
    assert all(rec["ok"] is False for rec in payload["external_checks"])


def test_verify_is_read_only_and_cannot_grant_authorization(tmp_path):
    delivery = _make_delivery(tmp_path / "readonly")
    before = {
        p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in delivery["root"].iterdir() if p.is_file()
    }
    payload = _verify(delivery["root"])
    assert payload["ok"] is True, payload.get("failed_checks")
    after = {
        p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in delivery["root"].iterdir() if p.is_file()
    }
    assert after == before
    diagnostic = _verify(delivery["root"], external_checks=[{"name": "diag", "status": "fail", "exit_code": 1}])
    assert diagnostic["ok"] is False
    after_diag = {
        p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in delivery["root"].iterdir() if p.is_file()
    }
    assert after_diag == before
    assert payload["authorization"]["granted"] is False
    assert payload["quality"]["assessed"] is False
    assert "authorized" not in payload and "delivery_authorized" not in payload
    for bad in ({"force": True}, {"authorize": True}, {"allow_degraded": True}, {"ok": True}):
        args = {"path_or_dir": str(delivery["root"])}
        args.update(bad)
        rejected = json.loads(_deliver.d_dispatch("verify", args))
        assert rejected["ok"] is False
        assert "参数不匹配" in str(rejected.get("error"))


def test_memory_manifest_mode_is_explicit_about_weaker_source(tmp_path, _isolated_kernel):
    delivery = _make_delivery(tmp_path / "memory", with_mtl=False)
    delivery["manifest_path"].unlink()
    last = {
        "dir": str(delivery["root"]),
        "name": "part",
        "fmt": "obj",
        "manifest": None,
        "files": delivery["manifest"]["files"],
        "counts": delivery["manifest"]["counts"],
        "normalize": delivery["manifest"]["normalize"],
        "units": delivery["manifest"]["units"],
    }
    _isolated_kernel._dsh_state = {"deliver": {"exports": [], "last": last}}
    payload = _verify(delivery["root"], manifest="memory")
    assert payload["ok"] is True, payload.get("failed_checks")
    assert "memory" in str(payload["manifest_source"])
    assert any("内存" in item for item in payload["uncovered"])
