# -*- coding: utf-8 -*-
"""Unit coverage for the pure-computation surface and shape adapters (task 8.7).

The adapters must import without bpy, numpy or any application domain. Layering
forbids modeling -> geometry imports, so the mature pure legacy formulas are
injected as trusted callables; these tests feed the real legacy functions (under
the shared bpy stub) and compare every numeric output with fixed golden values
and with the legacy result itself. Receipts stay pure: empty targets/affected/
observations, persistence null, committed false and no fabricated revisions.
"""

import copy
import json
import math
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling.adapters import shape, surface  # noqa: E402

HEX64 = re.compile(r"^[0-9a-f]{64}$")
RECEIPT_KEYS = {
    "ok",
    "committed",
    "complete",
    "op",
    "targets",
    "affected",
    "persistence",
    "observations",
    "artifacts",
    "failure",
}
FAILURE_KEYS = {"code", "scene_changed", "recovery"}
LOFT_SPEC_HASH = "1376eac42c332ed8381faae4e818fdabdf4451acf9c5b0b803615e5d37e561e1"
SWEEP_SPEC_HASH = "107db9851e1aa21bb2736b5cbb34ad11a363c2cdffe947d4ed5878f063fb39e0"
PATCH_SPEC_HASH = "02111a9cafdf0a3d6fd279a66ba0bccff2994f08530fc265b618b751d97c3d31"
SURFACE_GOLDEN = {
    "loft": {
        "hash": LOFT_SPEC_HASH,
        "verts": 768,
        "tris": 1472,
        "faces": 736,
        "meta": {"kind": "loft", "u": 32, "v": 24, "sections": 8, "degree_used": 3, "closed_u": True},
        "first": [30.0, 0.0, 0.0],
        "last": [29.420100142, -5.860633861, 160.0],
    },
    "sweep": {
        "hash": SWEEP_SPEC_HASH,
        "verts": 1024,
        "tris": 1984,
        "faces": 992,
        "meta": {
            "kind": "sweep",
            "u": 32,
            "v": 32,
            "profile_closed": True,
            "rail_closed": False,
            "twist_deg": 20.0,
            "orientation": "auto",
            "scale": "list",
        },
        "first": [2.700749, -16.581494, 0.0],
        "last": [123.396323, 15.360513, 7.613101],
    },
    "patch": {
        "hash": PATCH_SPEC_HASH,
        "verts": 784,
        "tris": 1458,
        "faces": 729,
        "meta": {
            "kind": "patch",
            "u": 28,
            "v": 28,
            "degree_u_used": 3,
            "degree_v_used": 3,
            "control_grid": [4, 4],
        },
        "first": [-40.0, -40.0, 20.0],
        "last": [40.0, 40.0, 20.0],
    },
}
SHAPE_FAMILIES = [
    "aircraft",
    "creature",
    "furniture",
    "generic",
    "headwear",
    "hull",
    "humanoid",
    "rotational",
    "vehicle",
    "weapon",
]
DRAFT_GOOD = {
    "object": {"name": "seat", "class": "furniture", "size_class": "C", "size_ref": "arms", "confidence": "mid"},
    "parts": [
        {
            "part": "seat",
            "role": "主体",
            "form_class": "plate",
            "evidence": "text",
            "to_confirm": ["shape"],
            "confidence": "mid",
        }
    ],
}
DRAFT_BAD = {
    "object": dict(DRAFT_GOOD["object"]),
    "parts": [dict(DRAFT_GOOD["parts"][0], rel="450mm")],
}
DRAFT_RICH = {
    "object": {"name": "cabinet", "class": "furniture", "size_class": "C", "size_ref": "arms", "confidence": "mid"},
    "parts": [
        {
            "part": "body",
            "role": "主体",
            "form_class": "faceted",
            "features": [{"kind": "void_through", "where": "front"}],
            "evidence": "text",
            "to_confirm": ["holes"],
            "confidence": "mid",
        },
        {
            "part": "door",
            "role": "配件",
            "form_class": "plate",
            "evidence": "text",
            "to_confirm": ["gap"],
            "confidence": "low",
        },
    ],
}


def _circle(count, radius):
    return [
        [round(radius * math.cos(2.0 * math.pi * k / count), 6), round(radius * math.sin(2.0 * math.pi * k / count), 6)]
        for k in range(count)
    ]


def _loft_spec():
    sections = []
    for k in range(8):
        t = k / 7.0
        sections.append(
            {"z_mm": round(160.0 * t, 6), "points_mm": _circle(24, round(30.0 + 8.0 * math.sin(math.pi * t), 6))}
        )
    return {
        "kind": "loft",
        "units": "mm",
        "sections": sections,
        "degree": 3,
        "continuity": "G1",
        "closed": True,
        "tessellation": {"u": 32, "v": 24},
    }


def _sweep_spec():
    profile = []
    for k in range(24):
        angle = math.pi / 2.0 + 2.0 * math.pi * k / 24.0
        profile.append([round(30.0 * math.cos(angle), 6), round(14.0 * math.sin(angle), 6)])
    return {
        "kind": "sweep",
        "units": "mm",
        "profile_mm": profile,
        "rail_mm": [[0, 0, 0], [30, 5, 2], [60, 12, 4], [90, 20, 6], [120, 28, 8]],
        "orientation": "auto",
        "twist_deg": 20.0,
        "scale": [1.2, 1.1, 1.0, 0.95, 0.9],
        "tessellation": {"u": 32, "v": 32},
        "closed": True,
    }


def _patch_spec():
    grid = []
    for i in range(4):
        row = []
        x = -40.0 + 80.0 * i / 3.0
        for j in range(4):
            y = -40.0 + 80.0 * j / 3.0
            z = 55.0 - 20.0 * (x / 40.0) ** 2 - 15.0 * (y / 40.0) ** 2
            row.append([round(x, 6), round(y, 6), round(z, 6)])
        grid.append(row)
    return {
        "kind": "patch",
        "units": "mm",
        "control_grid": grid,
        "degree_u": 3,
        "degree_v": 3,
        "tessellation": {"u": 28, "v": 28},
    }


def _legacy_surface():
    from dsh_blender_runtime.geometry import surface as legacy

    return legacy


def _legacy_shape():
    from dsh_blender_runtime.geometry import shapegen as legacy

    return legacy


def _trusted_surface(legacy):
    return {
        "surface_spec_normalize": legacy.surface_spec_normalize,
        "surface_mesh_data": legacy.surface_mesh_data,
    }


def _trusted_shape(legacy):
    return {
        "shape_plan": legacy.shape_plan,
        "shape_draft": legacy.shape_draft,
        "shape_draft_check": legacy.shape_draft_check,
        "shape_help": legacy.shape_help,
    }


def _find_keys(value, names):
    found = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key in names:
                found.append(key)
            found.extend(_find_keys(item, names))
    elif isinstance(value, list):
        for item in value:
            found.extend(_find_keys(item, names))
    return found


def _assert_pure_receipt(result, op, *, success):
    assert isinstance(result, dict)
    assert RECEIPT_KEYS <= set(result), sorted(result)
    assert result["ok"] is success
    assert result["op"] == op
    assert result["committed"] is False
    assert result["complete"] is success
    assert result["targets"] == [] and result["affected"] == []
    assert result["persistence"] is None
    assert result["observations"] == []
    assert _find_keys(result, {"revision", "revisions", "generation"}) == []
    json.dumps(result, allow_nan=False, ensure_ascii=False)
    if success:
        assert result["failure"] is None
        assert len(result["artifacts"]) == 1
        artifact = result["artifacts"][0]
        assert set(artifact) == {"id", "kind", "reference"}
        assert artifact["kind"] == "artifact" and artifact["id"].strip()
        assert HEX64.fullmatch(artifact["reference"])
    else:
        assert result["artifacts"] == []
        assert set(result["failure"]) == FAILURE_KEYS
        assert result["failure"]["code"] in {"invalid_params", "unsupported"}
        assert result["failure"]["scene_changed"] is False
        assert result["failure"]["recovery"] == "rejected_before_write"


def _assert_payload(result, legacy, *, skip=("ok", "op", "error")):
    for key, value in legacy.items():
        if key in skip:
            continue
        assert key in result, key
        assert result[key] == value, key


def test_adapters_import_without_bpy_numpy_or_app_domains():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "BANNED_ROOTS = {'bpy', 'bmesh', 'mathutils', 'numpy', 'dsh_rt_kernel'}",
            "APP_DOMAINS = ('geometry', 'render', 'assembly', 'export', 'animation')",
            "class Blocker:",
            "    def find_spec(self, name, path=None, target=None):",
            "        parts = name.split('.')",
            "        if parts[0] in BANNED_ROOTS or (len(parts) > 1 and parts[0] == 'dsh_blender_runtime' and parts[1] in APP_DOMAINS):",
            "            raise ImportError('blocked import: ' + name)",
            "        return None",
            "sys.meta_path.insert(0, Blocker())",
            "from dsh_blender_runtime.modeling.adapters import shape, surface",
            "loaded = sorted(name for name in sys.modules if name in BANNED_ROOTS or name.startswith('dsh_blender_runtime.geometry'))",
            "r1 = surface.dispatch(surface.OP_SPEC_NORMALIZE, {'spec': {'kind': 'loft', 'sections': []}})",
            "r2 = shape.dispatch(shape.OP_PLAN, {})",
            "print(json.dumps({'loaded': loaded, 'surface_ops': list(surface.OPERATIONS), 'shape_ops': list(shape.OPERATIONS), 'r1': r1['failure']['code'], 'r2': r2['failure']['code']}))",
        ]
    )
    done = subprocess.run([sys.executable, "-c", code], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8")
    assert done.returncode == 0, done.stderr
    payload = json.loads(done.stdout.strip().splitlines()[-1])
    assert payload["loaded"] == []
    assert payload["surface_ops"] == [surface.OP_SPEC_NORMALIZE, surface.OP_MESH_DATA]
    assert payload["shape_ops"] == [shape.OP_PLAN, shape.OP_DRAFT, shape.OP_DRAFT_CHECK, shape.OP_HELP]
    assert payload["r1"] == "unsupported" and payload["r2"] == "unsupported"


def test_adapters_declare_pure_session_free_read_only_operations():
    for module in (surface, shape):
        assert module.EFFECT == "read"
        assert module.REQUIRES_SESSION is False
        assert module.REQUIRES_WRITE_SCOPE is False
        assert module.PERSISTENCE == ()
        assert not hasattr(module, "__version__")
        assert not hasattr(module, "VERSION")
        for op, spec in module.OPERATIONS.items():
            assert op.startswith("modeling_")
            assert set(spec) == {
                "effect",
                "requires_session",
                "requires_write_scope",
                "persistence",
                "trusted",
                "summary",
            }
            assert spec["effect"] == "read"
            assert spec["requires_session"] is False
            assert spec["requires_write_scope"] is False
            assert spec["persistence"] == ()
            assert isinstance(spec["trusted"], tuple) and spec["trusted"]
            assert spec["summary"].strip()
    assert tuple(surface.OPERATIONS) == (surface.OP_SPEC_NORMALIZE, surface.OP_MESH_DATA)
    assert tuple(shape.OPERATIONS) == (shape.OP_PLAN, shape.OP_DRAFT, shape.OP_DRAFT_CHECK, shape.OP_HELP)
    assert surface.TRUSTED_FUNCTIONS == ("surface_spec_normalize", "surface_mesh_data")
    assert shape.TRUSTED_FUNCTIONS == ("shape_plan", "shape_draft", "shape_draft_check", "shape_help")


def test_surface_adapters_match_legacy_numeric_fixtures(booted_runtime):
    legacy = _legacy_surface()
    trusted = _trusted_surface(legacy)
    specs = {"loft": _loft_spec(), "sweep": _sweep_spec(), "patch": _patch_spec()}
    for kind, spec in specs.items():
        golden = SURFACE_GOLDEN[kind]
        old_norm, old_errors = legacy.surface_spec_normalize(spec)
        assert old_errors == []
        norm_receipt = surface.dispatch(surface.OP_SPEC_NORMALIZE, {"spec": spec}, trusted=trusted)
        _assert_pure_receipt(norm_receipt, surface.OP_SPEC_NORMALIZE, success=True)
        assert norm_receipt["spec"] == old_norm
        assert norm_receipt["spec_hash"] == old_norm["spec_hash"] == golden["hash"]
        assert norm_receipt["kind"] == kind
        assert norm_receipt["artifacts"][0]["reference"] == golden["hash"]
        assert norm_receipt["artifacts"][0]["id"] == "surface-spec-" + golden["hash"][:12]
        old_md = legacy.surface_mesh_data(old_norm)
        mesh_receipt = surface.dispatch(surface.OP_MESH_DATA, {"spec": spec}, trusted=trusted)
        _assert_pure_receipt(mesh_receipt, surface.OP_MESH_DATA, success=True)
        assert mesh_receipt["spec"] == old_norm and mesh_receipt["spec_hash"] == golden["hash"]
        assert mesh_receipt["kind"] == kind
        assert mesh_receipt["verts"] == old_md["verts"] == golden["verts"]
        assert mesh_receipt["tris"] == old_md["tris"] == golden["tris"]
        assert len(mesh_receipt["faces"]) == golden["faces"]
        assert mesh_receipt["faces"] == [list(face) for face in old_md["faces"]]
        assert mesh_receipt["verts_mm"] == old_md["verts_mm"].tolist()
        assert mesh_receipt["meta"] == old_md["meta"] == golden["meta"]
        assert mesh_receipt["verts_mm"][0] == pytest.approx(golden["first"], abs=1e-5)
        assert mesh_receipt["verts_mm"][-1] == pytest.approx(golden["last"], abs=1e-5)
        again = surface.dispatch(surface.OP_MESH_DATA, {"spec": spec}, trusted=trusted)
        assert again["artifacts"][0]["reference"] == mesh_receipt["artifacts"][0]["reference"]
        assert again["verts_mm"] == mesh_receipt["verts_mm"]
    module_trusted = surface.dispatch(surface.OP_SPEC_NORMALIZE, {"spec": specs["loft"]}, trusted=legacy)
    _assert_pure_receipt(module_trusted, surface.OP_SPEC_NORMALIZE, success=True)
    assert module_trusted["spec_hash"] == LOFT_SPEC_HASH


def test_surface_rejects_invalid_specs_and_untrusted_input(booted_runtime):
    legacy = _legacy_surface()
    trusted = _trusted_surface(legacy)
    bad_specs = [
        {"kind": "loft", "sections": []},
        {"kind": "loft", "units": "inch", "sections": _loft_spec()["sections"]},
        {"kind": "loft", "sections": _loft_spec()["sections"], "tessellation": {"u": 9999, "v": 99}},
        {"kind": "patch", "control_grid": [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0]]], "degree_u": 3, "degree_v": 3},
        {"kind": "nope"},
    ]
    for bad in bad_specs:
        old_norm, old_errors = legacy.surface_spec_normalize(bad)
        assert old_norm is None and old_errors
        for op in (surface.OP_SPEC_NORMALIZE, surface.OP_MESH_DATA):
            result = surface.dispatch(op, {"spec": bad}, trusted=trusted)
            _assert_pure_receipt(result, op, success=False)
            assert result["failure"]["code"] == "invalid_params"
            assert result["errors"] == old_errors
    for args in ({}, {"spec": _loft_spec(), "extra": 1}, {"spec": "nope"}, []):
        result = surface.dispatch(surface.OP_SPEC_NORMALIZE, args, trusted=trusted)
        _assert_pure_receipt(result, surface.OP_SPEC_NORMALIZE, success=False)
        assert result["failure"]["code"] == "invalid_params"
    unknown = surface.dispatch("modeling_surface_nope", {}, trusted=trusted)
    _assert_pure_receipt(unknown, "modeling_surface_nope", success=False)
    assert unknown["failure"]["code"] == "unsupported"
    for bad_op in ([], {}, 5, None):
        rejected_op = surface.dispatch(bad_op, {}, trusted=trusted)
        _assert_pure_receipt(rejected_op, "", success=False)
        assert rejected_op["failure"]["code"] == "unsupported"
    no_trusted = surface.dispatch(surface.OP_SPEC_NORMALIZE, {"spec": _loft_spec()})
    _assert_pure_receipt(no_trusted, surface.OP_SPEC_NORMALIZE, success=False)
    assert no_trusted["failure"]["code"] == "unsupported"
    partial = surface.dispatch(
        surface.OP_MESH_DATA,
        {"spec": _loft_spec()},
        trusted={"surface_spec_normalize": legacy.surface_spec_normalize},
    )
    _assert_pure_receipt(partial, surface.OP_MESH_DATA, success=False)
    assert partial["failure"]["code"] == "unsupported"

    def boom(_spec):
        raise ValueError("boom")

    broken = surface.dispatch(
        surface.OP_SPEC_NORMALIZE, {"spec": _loft_spec()}, trusted={"surface_spec_normalize": boom}
    )
    _assert_pure_receipt(broken, surface.OP_SPEC_NORMALIZE, success=False)
    assert broken["failure"]["code"] == "unsupported"
    wrong_shape = surface.dispatch(surface.OP_MESH_DATA, {"spec": _loft_spec()}, trusted=trusted)
    _assert_pure_receipt(wrong_shape, surface.OP_MESH_DATA, success=True)
    bad_mesh = surface.dispatch(
        surface.OP_MESH_DATA,
        {"spec": _loft_spec()},
        trusted={
            "surface_spec_normalize": legacy.surface_spec_normalize,
            "surface_mesh_data": lambda _norm: {"verts_mm": [], "faces": []},
        },
    )
    _assert_pure_receipt(bad_mesh, surface.OP_MESH_DATA, success=False)
    assert bad_mesh["failure"]["code"] == "unsupported"


def test_surface_trusted_injection_and_registration_use_injected_callables(booted_runtime):
    legacy = _legacy_surface()
    calls = []
    marker_hash = "b" * 64

    def fake_norm(spec):
        calls.append(("normalize", spec["kind"]))
        return {"kind": spec["kind"], "spec_hash": marker_hash, "marker": True}, []

    def fake_mesh(norm):
        calls.append(("mesh", norm["spec_hash"]))
        return {
            "verts_mm": [[1.0, 2.0, 3.0]],
            "faces": [(0, 0, 0, 0)],
            "meta": {"fake": True},
            "verts": 1,
            "tris": 2,
        }

    fake = {"surface_spec_normalize": fake_norm, "surface_mesh_data": fake_mesh}
    result = surface.dispatch(surface.OP_MESH_DATA, {"spec": _loft_spec()}, trusted=fake)
    _assert_pure_receipt(result, surface.OP_MESH_DATA, success=True)
    assert result["spec"] == {"kind": "loft", "spec_hash": marker_hash, "marker": True}
    assert result["verts_mm"] == [[1.0, 2.0, 3.0]]
    assert result["faces"] == [[0, 0, 0, 0]] and result["meta"] == {"fake": True}
    assert calls == [("normalize", "loft"), ("mesh", marker_hash)]
    real = _trusted_surface(legacy)
    surface.clear_trusted()
    try:
        with pytest.raises(ValueError):
            surface.register_trusted({"surface_spec_normalize": legacy.surface_spec_normalize})
        with pytest.raises(ValueError):
            surface.register_trusted({"surface_spec_normalize": "nope", "surface_mesh_data": legacy.surface_mesh_data})
        surface.register_trusted(real)
        registered = surface.dispatch(surface.OP_SPEC_NORMALIZE, {"spec": _loft_spec()})
        _assert_pure_receipt(registered, surface.OP_SPEC_NORMALIZE, success=True)
        assert registered["spec_hash"] == LOFT_SPEC_HASH
        override = surface.dispatch(surface.OP_SPEC_NORMALIZE, {"spec": _loft_spec()}, trusted=fake)
        assert override["spec_hash"] == marker_hash
        surface.clear_trusted()
        surface.register_trusted(legacy)
        module_registered = surface.dispatch(surface.OP_SPEC_NORMALIZE, {"spec": _loft_spec()})
        assert module_registered["spec_hash"] == LOFT_SPEC_HASH
    finally:
        surface.clear_trusted()
    cleared = surface.dispatch(surface.OP_SPEC_NORMALIZE, {"spec": _loft_spec()})
    _assert_pure_receipt(cleared, surface.OP_SPEC_NORMALIZE, success=False)
    assert cleared["failure"]["code"] == "unsupported"


def test_shape_plan_and_draft_match_legacy_outputs(booted_runtime):
    legacy = _legacy_shape()
    trusted = _trusted_shape(legacy)
    for object_class in ("vehicle", "humanoid", "furniture", "rotational", "aircraft", "generic"):
        old = json.loads(legacy.shape_plan(object_class))
        result = shape.dispatch(shape.OP_PLAN, {"object_class": object_class}, trusted=trusted)
        _assert_pure_receipt(result, shape.OP_PLAN, success=True)
        _assert_payload(result, old)
        assert result["object_class"] == object_class
    default_plan = shape.dispatch(shape.OP_PLAN, {}, trusted=trusted)
    _assert_pure_receipt(default_plan, shape.OP_PLAN, success=True)
    assert default_plan["object_class"] == "generic"
    assert default_plan["families"] == SHAPE_FAMILIES and len(default_plan["families"]) == 10
    rotational = shape.dispatch(shape.OP_PLAN, {"object_class": "rotational"}, trusted=trusted)
    assert "shape_revolve" in rotational["plan"]["section_path"]
    assert len(rotational["steps"]) == 9 and len(rotational["section_decision"]) == 5
    aircraft = shape.dispatch(shape.OP_PLAN, {"object_class": "aircraft"}, trusted=trusted)
    assert "section_outline" in aircraft["plan"]["section_path"]
    unknown = shape.dispatch(shape.OP_PLAN, {"object_class": "bogus"}, trusted=trusted)
    _assert_pure_receipt(unknown, shape.OP_PLAN, success=False)
    assert unknown["failure"]["code"] == "invalid_params"
    assert unknown["classes"] == SHAPE_FAMILIES and "未知类别" in unknown["detail"]
    for args in ({"object_class": 5}, {"family": 5}, {"extra": 1}, {1: "x"}, []):
        rejected = shape.dispatch(shape.OP_PLAN, args, trusted=trusted)
        _assert_pure_receipt(rejected, shape.OP_PLAN, success=False)
        assert rejected["failure"]["code"] == "invalid_params"
    for object_class, expect_focus in (("furniture", True), (None, False), ("bogus", False)):
        args = {} if object_class is None else {"object_class": object_class}
        old = json.loads(legacy.shape_draft(object_class))
        result = shape.dispatch(shape.OP_DRAFT, args, trusted=trusted)
        _assert_pure_receipt(result, shape.OP_DRAFT, success=True)
        assert result["op"] == shape.OP_DRAFT
        _assert_payload(result, old)
        assert ("focus" in result) is expect_focus
    furniture = shape.dispatch(shape.OP_DRAFT, {"object_class": "furniture", "hint": "h" * 250}, trusted=trusted)
    _assert_pure_receipt(furniture, shape.OP_DRAFT, success=True)
    expected_stage = json.loads(legacy.shape_draft("furniture"))["stage"]
    assert furniture["stage"] == expected_stage
    assert furniture["fidelity"] == "draft" and furniture["revisable"] is True
    assert sorted(furniture["tables"]) == ["T1_object", "T2_parts", "T3_form", "T4_features"]
    assert len(furniture["rules"]) == 3 and len(furniture["forbidden_ops_this_stage"]) == 9
    assert [
        len(furniture["enums"][key]) for key in ("size_class", "form_class", "feature_kind", "role", "confidence")
    ] == [
        6,
        7,
        6,
        3,
        3,
    ]
    assert furniture["hint_echo"] == "h" * 200
    bogus = shape.dispatch(shape.OP_DRAFT, {"object_class": "bogus", "hint": "x"}, trusted=trusted)
    _assert_pure_receipt(bogus, shape.OP_DRAFT, success=True)
    assert bogus["unknown_class"]["known"] == SHAPE_FAMILIES and "warning" in bogus
    for args in ({"object_class": 5}, {"hint": 5}, {"extra": 1}, []):
        rejected = shape.dispatch(shape.OP_DRAFT, args, trusted=trusted)
        _assert_pure_receipt(rejected, shape.OP_DRAFT, success=False)
        assert rejected["failure"]["code"] == "invalid_params"


def test_shape_draft_check_and_help_match_legacy_outputs(booted_runtime):
    legacy = _legacy_shape()
    trusted = _trusted_shape(legacy)
    old_good = json.loads(legacy.shape_draft_check(DRAFT_GOOD))
    good = shape.dispatch(shape.OP_DRAFT_CHECK, {"record": DRAFT_GOOD}, trusted=trusted)
    _assert_pure_receipt(good, shape.OP_DRAFT_CHECK, success=True)
    _assert_payload(good, old_good)
    assert good["stats"] == {"feature_rows": 0, "forms": ["plate"], "main": 1, "parts": 1}
    assert good["errors"] == [] and good["warnings"] == []
    assert good["stage"] == old_good["stage"] == json.loads(legacy.shape_draft("furniture"))["stage"]
    from_json = shape.dispatch(
        shape.OP_DRAFT_CHECK,
        {"record": json.dumps(DRAFT_GOOD, ensure_ascii=False)},
        trusted=trusted,
    )
    _assert_pure_receipt(from_json, shape.OP_DRAFT_CHECK, success=True)
    assert from_json["stats"] == good["stats"]
    old_rich = json.loads(legacy.shape_draft_check(DRAFT_RICH))
    rich = shape.dispatch(shape.OP_DRAFT_CHECK, {"record": copy.deepcopy(DRAFT_RICH)}, trusted=trusted)
    _assert_pure_receipt(rich, shape.OP_DRAFT_CHECK, success=True)
    _assert_payload(rich, old_rich)
    assert rich["stats"] == {"feature_rows": 1, "forms": ["faceted", "plate"], "main": 1, "parts": 2}
    old_bad = json.loads(legacy.shape_draft_check(DRAFT_BAD))
    bad = shape.dispatch(shape.OP_DRAFT_CHECK, {"record": DRAFT_BAD}, trusted=trusted)
    _assert_pure_receipt(bad, shape.OP_DRAFT_CHECK, success=False)
    assert bad["failure"]["code"] == "invalid_params"
    assert bad["errors"] == old_bad["errors"] and "R1 违规" in bad["detail"]
    assert bad["warnings"] == old_bad["warnings"] and bad["stats"] == old_bad["stats"]
    invalid_json = shape.dispatch(shape.OP_DRAFT_CHECK, {"record": "{not json"}, trusted=trusted)
    _assert_pure_receipt(invalid_json, shape.OP_DRAFT_CHECK, success=False)
    assert invalid_json["failure"]["code"] == "invalid_params"
    assert "record 不是合法 JSON" in invalid_json["detail"]
    for args in ({}, {"record": None}, {"record": 5}, {"record": DRAFT_GOOD, "extra": 1}, []):
        rejected = shape.dispatch(shape.OP_DRAFT_CHECK, args, trusted=trusted)
        _assert_pure_receipt(rejected, shape.OP_DRAFT_CHECK, success=False)
        assert rejected["failure"]["code"] == "invalid_params"
    old_help = json.loads(legacy.shape_help())
    helped = shape.dispatch(shape.OP_HELP, {}, trusted=trusted)
    _assert_pure_receipt(helped, shape.OP_HELP, success=True)
    _assert_payload(helped, old_help)
    assert helped["module"] == "shapegen.py" and helped["version"] == 2 and len(helped["ops"]) == 11
    assert helped["classes"] == SHAPE_FAMILIES
    for args in ({"x": 1}, []):
        rejected = shape.dispatch(shape.OP_HELP, args, trusted=trusted)
        _assert_pure_receipt(rejected, shape.OP_HELP, success=False)
        assert rejected["failure"]["code"] == "invalid_params"


def test_shape_trusted_injection_registration_and_fail_closed(booted_runtime):
    legacy = _legacy_shape()
    trusted = _trusted_shape(legacy)
    calls = []

    def fake_plan(object_class="generic", family=None):
        calls.append((object_class, family))
        return json.dumps({"ok": True, "object_class": object_class, "plan": {"marker": True}})

    fake = {"shape_plan": fake_plan}
    result = shape.dispatch(shape.OP_PLAN, {"object_class": "hull", "family": "polyline"}, trusted=fake)
    _assert_pure_receipt(result, shape.OP_PLAN, success=True)
    assert result["plan"] == {"marker": True} and result["object_class"] == "hull"
    assert calls == [("hull", "polyline")]
    shape.clear_trusted()
    try:
        with pytest.raises(ValueError):
            shape.register_trusted({"shape_plan": legacy.shape_plan})
        with pytest.raises(ValueError):
            shape.register_trusted(dict(trusted, shape_help="nope"))
        shape.register_trusted(trusted)
        registered = shape.dispatch(shape.OP_HELP, {})
        _assert_pure_receipt(registered, shape.OP_HELP, success=True)
        assert registered["module"] == "shapegen.py"
        override = shape.dispatch(shape.OP_PLAN, {"object_class": "hull"}, trusted=fake)
        assert override["plan"] == {"marker": True}
        shape.clear_trusted()
        shape.register_trusted(legacy)
        module_registered = shape.dispatch(shape.OP_PLAN, {"object_class": "rotational"})
        assert "shape_revolve" in module_registered["plan"]["section_path"]
    finally:
        shape.clear_trusted()
    cleared = shape.dispatch(shape.OP_HELP, {})
    _assert_pure_receipt(cleared, shape.OP_HELP, success=False)
    assert cleared["failure"]["code"] == "unsupported"
    partial = shape.dispatch(shape.OP_DRAFT, {}, trusted={"shape_draft": legacy.shape_draft})
    _assert_pure_receipt(partial, shape.OP_DRAFT, success=True)
    missing = shape.dispatch(shape.OP_PLAN, {}, trusted={"shape_draft": legacy.shape_draft})
    _assert_pure_receipt(missing, shape.OP_PLAN, success=False)
    assert missing["failure"]["code"] == "unsupported"

    def boom(**_kwargs):
        raise RuntimeError("boom")

    broken = shape.dispatch(shape.OP_HELP, {}, trusted={"shape_help": boom})
    _assert_pure_receipt(broken, shape.OP_HELP, success=False)
    assert broken["failure"]["code"] == "unsupported"
    non_object = shape.dispatch(shape.OP_HELP, {}, trusted={"shape_help": lambda: "[]"})
    _assert_pure_receipt(non_object, shape.OP_HELP, success=False)
    assert non_object["failure"]["code"] == "unsupported"
    unknown = shape.dispatch("modeling_shape_nope", {}, trusted=trusted)
    _assert_pure_receipt(unknown, "modeling_shape_nope", success=False)
    assert unknown["failure"]["code"] == "unsupported"
    for bad_op in ([], {}, 5, None):
        rejected_op = shape.dispatch(bad_op, {}, trusted=trusted)
        _assert_pure_receipt(rejected_op, "", success=False)
        assert rejected_op["failure"]["code"] == "unsupported"


def test_surface_validation_errors_preserve_legacy_list(booted_runtime):
    legacy = _legacy_surface()
    trusted = _trusted_surface(legacy)
    bad = {"kind": "loft", "sections": [123 for _ in range(15)]}
    old_norm, old_errors = legacy.surface_spec_normalize(bad)
    assert old_norm is None and len(old_errors) == 15
    for op in (surface.OP_SPEC_NORMALIZE, surface.OP_MESH_DATA):
        result = surface.dispatch(op, {"spec": bad}, trusted=trusted)
        _assert_pure_receipt(result, op, success=False)
        assert result["failure"]["code"] == "invalid_params"
        assert result["errors"] == old_errors


def test_geometry_surface_and_shapegen_import_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "BANNED = {'bpy', 'bmesh', 'mathutils'}",
            "class Blocker:",
            "    def find_spec(self, name, path=None, target=None):",
            "        if name.split('.')[0] in BANNED:",
            "            raise ImportError('blocked import: ' + name)",
            "        return None",
            "sys.meta_path.insert(0, Blocker())",
            "from dsh_blender_runtime.geometry import shapegen, surface",
            "plan = json.loads(shapegen.shape_plan('rotational'))",
            "spec = {'kind': 'loft', 'units': 'mm', 'degree': 3, 'continuity': 'G1', 'closed': True,",
            "        'tessellation': {'u': 8, 'v': 8}, 'sections': [",
            "            {'z_mm': 0.0, 'points_mm': [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]]},",
            "            {'z_mm': 10.0, 'points_mm': [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]]}]}",
            "norm, errors = surface.surface_spec_normalize(spec)",
            "mesh = surface.surface_mesh_data(norm)",
            "print(json.dumps({'plan_ok': plan['ok'], 'errors': errors, 'hash_len': len(norm['spec_hash']),",
            "                  'verts': mesh['verts'], 'tris': mesh['tris'],",
            "                  'bpy_loaded': 'bpy' in sys.modules, 'bmesh_loaded': 'bmesh' in sys.modules}))",
        ]
    )
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-c", code], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8"
    )
    assert done.returncode == 0, done.stderr
    payload = json.loads(done.stdout.strip().splitlines()[-1])
    assert payload["plan_ok"] is True
    assert payload["errors"] == []
    assert payload["hash_len"] == 64
    assert payload["verts"] == 64 and payload["tris"] > 0
    assert payload["bpy_loaded"] is False and payload["bmesh_loaded"] is False


def test_pure_modeling_module_is_dependency_lazy_and_fails_closed_without_numpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "BANNED = {'bpy', 'bmesh', 'mathutils', 'numpy'}",
            "class Blocker:",
            "    def find_spec(self, name, path=None, target=None):",
            "        if name.split('.')[0] in BANNED:",
            "            raise ImportError('blocked import: ' + name)",
            "        return None",
            "sys.meta_path.insert(0, Blocker())",
            "from dsh_blender_runtime import pure_modeling",
            "after_import = sorted(name for name in ('bpy', 'numpy') if name in sys.modules)",
            "shape = json.loads(pure_modeling.run(json.dumps({'op': 'modeling_shape_help', 'input': {}}).encode('utf-8')).decode('utf-8'))",
            "spec = {'kind': 'loft', 'sections': []}",
            "surface = json.loads(pure_modeling.run(json.dumps({'op': 'modeling_surface_spec_normalize', 'input': {'spec': spec}}).encode('utf-8')).decode('utf-8'))",
            "print(json.dumps({'after_import': after_import, 'shape_ok': shape.get('ok'), 'shape_op': shape.get('op'),",
            "                  'surface_ok': surface.get('ok'), 'surface_code': (surface.get('failure') or {}).get('code'),",
            "                  'surface_detail': surface.get('detail', ''), 'bpy_loaded': 'bpy' in sys.modules}))",
        ]
    )
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-c", code], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8"
    )
    assert done.returncode == 0, done.stderr
    payload = json.loads(done.stdout.strip().splitlines()[-1])
    assert payload["after_import"] == []
    assert payload["shape_ok"] is True and payload["shape_op"] == "modeling_shape_help"
    assert payload["surface_ok"] is False and payload["surface_code"] == "unsupported"
    assert "numpy" in payload["surface_detail"]
    assert payload["bpy_loaded"] is False
