# -*- coding: utf-8 -*-
"""Integration coverage for the restricted pure modeling worker (task 1.29).

The worker is launched exactly as the host launches it: a known Python
interpreter with ``-I -B <absolute pure_modeling.py>``, one UTF-8 JSON object
``{op, input}`` on stdin, and one JSON adapter domain result on stdout. The test
process and the worker run without bpy or Blender; NumPy comes from the normal
test stack, matching the Blender-bundled interpreter used for manual runs.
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
WORKER = PACKAGE_ROOT / "dsh_blender_runtime" / "pure_modeling.py"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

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
        "first": [30.0, 0.0, 0.0],
        "last": [29.420100142, -5.860633861, 160.0],
    },
    "sweep": {
        "hash": SWEEP_SPEC_HASH,
        "verts": 1024,
        "tris": 1984,
        "first": [2.700749, -16.581494, 0.0],
        "last": [123.396323, 15.360513, 7.613101],
    },
    "patch": {
        "hash": PATCH_SPEC_HASH,
        "verts": 784,
        "tris": 1458,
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


def _run_worker(payload=None, *, raw=None, timeout=90):
    data = raw if raw is not None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    done = subprocess.run(
        [sys.executable, "-I", "-B", str(WORKER.resolve())],
        input=data,
        capture_output=True,
        timeout=timeout,
        cwd=str(ROOT),
    )
    assert done.returncode == 0, done.stderr.decode("utf-8", "replace")
    assert done.stderr == b"", done.stderr.decode("utf-8", "replace")
    lines = done.stdout.decode("utf-8").splitlines()
    assert len(lines) == 1, lines
    result = json.loads(lines[0])
    assert isinstance(result, dict)
    return result


def _legacy():
    from dsh_blender_runtime.geometry import shapegen, surface
    from dsh_blender_runtime.modeling.adapters import shape as shape_adapter
    from dsh_blender_runtime.modeling.adapters import surface as surface_adapter

    return shapegen, surface, shape_adapter, surface_adapter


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


def test_worker_surface_ops_match_real_legacy_formulas_without_bpy():
    _shapegen, legacy, _shape_adapter, surface_adapter = _legacy()
    specs = {"loft": _loft_spec(), "sweep": _sweep_spec(), "patch": _patch_spec()}
    for kind, spec in specs.items():
        golden = SURFACE_GOLDEN[kind]
        old_norm, old_errors = legacy.surface_spec_normalize(spec)
        assert old_errors == []
        expected_norm = surface_adapter.dispatch(surface_adapter.OP_SPEC_NORMALIZE, {"spec": spec}, trusted=legacy)
        norm_result = _run_worker({"op": surface_adapter.OP_SPEC_NORMALIZE, "input": {"spec": spec}})
        assert norm_result == expected_norm
        _assert_pure_receipt(norm_result, surface_adapter.OP_SPEC_NORMALIZE, success=True)
        assert norm_result["spec"] == old_norm
        assert norm_result["spec_hash"] == old_norm["spec_hash"] == golden["hash"]
        assert norm_result["kind"] == kind
        assert norm_result["artifacts"][0]["reference"] == golden["hash"]
        old_md = legacy.surface_mesh_data(old_norm)
        expected_mesh = surface_adapter.dispatch(surface_adapter.OP_MESH_DATA, {"spec": spec}, trusted=legacy)
        mesh_result = _run_worker({"op": surface_adapter.OP_MESH_DATA, "input": {"spec": spec}})
        assert mesh_result == expected_mesh
        _assert_pure_receipt(mesh_result, surface_adapter.OP_MESH_DATA, success=True)
        assert mesh_result["verts"] == old_md["verts"] == golden["verts"]
        assert mesh_result["tris"] == old_md["tris"] == golden["tris"]
        assert mesh_result["verts_mm"] == old_md["verts_mm"].tolist()
        assert mesh_result["faces"] == [list(face) for face in old_md["faces"]]
        assert mesh_result["meta"] == old_md["meta"]
        assert mesh_result["verts_mm"][0] == pytest.approx(golden["first"], abs=1e-5)
        assert mesh_result["verts_mm"][-1] == pytest.approx(golden["last"], abs=1e-5)
    repeat = _run_worker({"op": surface_adapter.OP_MESH_DATA, "input": {"spec": specs["loft"]}})
    assert (
        repeat["artifacts"][0]["reference"]
        == _run_worker({"op": surface_adapter.OP_MESH_DATA, "input": {"spec": specs["loft"]}})["artifacts"][0][
            "reference"
        ]
    )


@pytest.mark.parametrize("number", [0, 5, -13, 2.5])
def test_worker_legacy_numeric_shape_class_preserves_original_fields_and_hash(number):
    import hashlib

    legacy, _, adapter, _ = _legacy()
    args = {"object_class": number, "hint": ""}
    original = json.loads(legacy.shape_draft(**args))
    result = _run_worker({"op": adapter.OP_DRAFT, "input": args})
    _assert_pure_receipt(result, adapter.OP_DRAFT, success=True)
    payload = {k: v for k, v in result.items() if k not in RECEIPT_KEYS}
    assert payload == {k: v for k, v in original.items() if k not in RECEIPT_KEYS}
    if number:
        assert type(payload["unknown_class"]["object_class"]) is type(number)
    encoded = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    assert result["artifacts"][0]["reference"] == hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def test_worker_shape_form_errors_match_the_legacy_unfilled_template_in_both_encodings():
    legacy, _, adapter, _ = _legacy()
    skeleton = json.loads(legacy.shape_draft("furniture"))["record"]
    expected = json.loads(legacy.shape_draft_check(skeleton))
    assert len(expected["errors"]) == 10 and not expected["ok"]
    for record in (skeleton, json.dumps(skeleton)):
        result = _run_worker({"op": adapter.OP_DRAFT_CHECK, "input": {"record": record}})
        _assert_pure_receipt(result, adapter.OP_DRAFT_CHECK, success=False)
        for key in ("stage", "errors", "warnings", "stats"):
            assert result[key] == expected[key]
    for args in ({"object_class": True}, {"object_class": 5, "hint": 2}, {"object_class": 2**53}):
        result = _run_worker({"op": adapter.OP_DRAFT, "input": args})
        _assert_pure_receipt(result, adapter.OP_DRAFT, success=False)
        assert result["failure"]["code"] == "invalid_params"


def test_worker_shape_ops_preserve_keys_real_objects_and_match_legacy():
    shapegen, _surface, shape_adapter, _surface_adapter = _legacy()
    for args in ({"object_class": "rotational"}, {"object_class": "hull", "family": "polyline"}, {}):
        expected = shape_adapter.dispatch(shape_adapter.OP_PLAN, args, trusted=shapegen)
        result = _run_worker({"op": shape_adapter.OP_PLAN, "input": args})
        assert result == expected
        _assert_pure_receipt(result, shape_adapter.OP_PLAN, success=True)
        assert result["families"] == SHAPE_FAMILIES
    rotational = _run_worker({"op": shape_adapter.OP_PLAN, "input": {"object_class": "rotational"}})
    assert "shape_revolve" in rotational["plan"]["section_path"]
    assert len(rotational["steps"]) == 9 and len(rotational["section_decision"]) == 5
    for args in ({"object_class": "furniture", "hint": "h" * 250}, {}):
        expected = shape_adapter.dispatch(shape_adapter.OP_DRAFT, args, trusted=shapegen)
        result = _run_worker({"op": shape_adapter.OP_DRAFT, "input": args})
        assert result == expected
        _assert_pure_receipt(result, shape_adapter.OP_DRAFT, success=True)
        assert result["fidelity"] == "draft" and result["revisable"] is True
        if args:
            assert result["hint_echo"] == "h" * 200
    expected_good = shape_adapter.dispatch(shape_adapter.OP_DRAFT_CHECK, {"record": DRAFT_GOOD}, trusted=shapegen)
    good = _run_worker({"op": shape_adapter.OP_DRAFT_CHECK, "input": {"record": copy.deepcopy(DRAFT_GOOD)}})
    assert good == expected_good
    _assert_pure_receipt(good, shape_adapter.OP_DRAFT_CHECK, success=True)
    assert good["errors"] == [] and good["warnings"] == []
    assert good["stats"] == {"feature_rows": 0, "forms": ["plate"], "main": 1, "parts": 1}
    rich = _run_worker({"op": shape_adapter.OP_DRAFT_CHECK, "input": {"record": copy.deepcopy(DRAFT_RICH)}})
    _assert_pure_receipt(rich, shape_adapter.OP_DRAFT_CHECK, success=True)
    assert rich["stats"] == {"feature_rows": 1, "forms": ["faceted", "plate"], "main": 1, "parts": 2}
    expected_bad = shape_adapter.dispatch(shape_adapter.OP_DRAFT_CHECK, {"record": DRAFT_BAD}, trusted=shapegen)
    bad = _run_worker({"op": shape_adapter.OP_DRAFT_CHECK, "input": {"record": copy.deepcopy(DRAFT_BAD)}})
    assert bad == expected_bad
    _assert_pure_receipt(bad, shape_adapter.OP_DRAFT_CHECK, success=False)
    assert bad["failure"]["code"] == "invalid_params"
    assert bad["errors"] and "R1 违规" in bad["detail"]
    expected_help = shape_adapter.dispatch(shape_adapter.OP_HELP, {}, trusted=shapegen)
    helped = _run_worker({"op": shape_adapter.OP_HELP, "input": {}})
    assert helped == expected_help
    _assert_pure_receipt(helped, shape_adapter.OP_HELP, success=True)
    assert helped["module"] == "shapegen.py" and helped["version"] == 2
    assert helped["classes"] == SHAPE_FAMILIES and len(helped["ops"]) == 11


def test_worker_rejects_malformed_requests_unknown_ops_and_injected_functions():
    bad_raws = [
        b"",
        b"   ",
        b"{not json",
        b"\xff\xfe",
        b"[]",
        b"null",
        b"5",
        b'"text"',
        b'{"op":"modeling_shape_help"}',
        b'{"input":{}}',
        b'{"op":"modeling_shape_help","input":{},"extra":1}',
        b'{"op":5,"input":{}}',
        b'{"op":"modeling_shape_help","input":[]}',
        b'{"op":"modeling_shape_help","input":{"x":NaN}}',
    ]
    for raw in bad_raws:
        result = _run_worker(raw=raw)
        _assert_pure_receipt(result, result["op"], success=False)
        assert result["failure"]["code"] == "invalid_params"
        assert result["detail"].strip()
    for op in ("modeling_shape_revolve", "modeling_shape_sections", "modeling_surface_validate", "modeling_unknown"):
        result = _run_worker({"op": op, "input": {}})
        _assert_pure_receipt(result, op, success=False)
        assert result["failure"]["code"] == "unsupported"
        assert "unsupported" in result["detail"].lower()
    injected = [
        ("modeling_shape_plan", {"object_class": "vehicle", "trusted": "shape_plan"}),
        ("modeling_shape_draft", {"object_class": "vehicle", "trusted": {}}),
        ("modeling_shape_draft_check", {"record": DRAFT_GOOD, "trusted": "x"}),
        ("modeling_shape_help", {"trusted": "x"}),
        ("modeling_surface_spec_normalize", {"spec": _loft_spec(), "trusted": "x"}),
        ("modeling_surface_mesh_data", {"spec": _loft_spec(), "trusted": "x"}),
    ]
    for op, args in injected:
        result = _run_worker({"op": op, "input": args})
        _assert_pure_receipt(result, op, success=False)
        assert result["failure"]["code"] == "invalid_params"
    invalid_spec = _run_worker(
        {"op": "modeling_surface_spec_normalize", "input": {"spec": {"kind": "loft", "sections": []}}}
    )
    _assert_pure_receipt(invalid_spec, "modeling_surface_spec_normalize", success=False)
    assert invalid_spec["failure"]["code"] == "invalid_params" and invalid_spec["errors"]


def test_worker_enforces_input_mesh_and_output_budgets():
    from dsh_blender_runtime import pure_modeling

    oversized = b'{"op":"modeling_shape_help","input":{}}' + b" " * pure_modeling.MAX_INPUT_BYTES
    input_rejected = _run_worker(raw=oversized)
    _assert_pure_receipt(input_rejected, "", success=False)
    assert input_rejected["failure"]["code"] == "invalid_params"
    assert "input" in input_rejected["detail"].lower() and "bytes" in input_rejected["detail"].lower()
    heavy = _loft_spec()
    heavy["tessellation"] = {"u": 256, "v": 256}
    mesh_rejected = _run_worker({"op": "modeling_surface_mesh_data", "input": {"spec": heavy}})
    _assert_pure_receipt(mesh_rejected, "modeling_surface_mesh_data", success=False)
    assert mesh_rejected["failure"]["code"] == "invalid_params"
    assert "budget" in mesh_rejected["detail"].lower()
    too_big = _loft_spec()
    too_big["tessellation"] = {"u": 600, "v": 8}
    tess_rejected = _run_worker({"op": "modeling_surface_mesh_data", "input": {"spec": too_big}})
    _assert_pure_receipt(tess_rejected, "modeling_surface_mesh_data", success=False)
    assert tess_rejected["failure"]["code"] == "invalid_params" and tess_rejected["errors"]
    previous = pure_modeling.MAX_OUTPUT_BYTES
    try:
        pure_modeling.MAX_OUTPUT_BYTES = 64
        output = json.loads(
            pure_modeling.run(json.dumps({"op": "modeling_shape_help", "input": {}}).encode("utf-8")).decode("utf-8")
        )
        _assert_pure_receipt(output, "modeling_shape_help", success=False)
        assert output["failure"]["code"] == "invalid_params"
        assert "output" in output["detail"].lower() and "bytes" in output["detail"].lower()
    finally:
        pure_modeling.MAX_OUTPUT_BYTES = previous
    normal = json.loads(
        pure_modeling.run(json.dumps({"op": "modeling_shape_help", "input": {}}).encode("utf-8")).decode("utf-8")
    )
    _assert_pure_receipt(normal, "modeling_shape_help", success=True)


def test_worker_missing_numpy_rejects_surface_but_keeps_shape_available():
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
            "shape = json.loads(pure_modeling.run(json.dumps({'op': 'modeling_shape_plan', 'input': {'object_class': 'furniture'}}).encode('utf-8')).decode('utf-8'))",
            "spec = {'kind': 'loft', 'sections': []}",
            "surface = json.loads(pure_modeling.run(json.dumps({'op': 'modeling_surface_spec_normalize', 'input': {'spec': spec}}).encode('utf-8')).decode('utf-8'))",
            "print(json.dumps({'shape_ok': shape.get('ok'), 'surface_ok': surface.get('ok'),",
            "                  'surface_code': (surface.get('failure') or {}).get('code'),",
            "                  'surface_detail': surface.get('detail', ''), 'bpy_loaded': 'bpy' in sys.modules}))",
        ]
    )
    done = subprocess.run(
        [sys.executable, "-I", "-B", "-c", code], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8"
    )
    assert done.returncode == 0, done.stderr
    payload = json.loads(done.stdout.strip().splitlines()[-1])
    assert payload["shape_ok"] is True
    assert payload["surface_ok"] is False and payload["surface_code"] == "unsupported"
    assert "numpy" in payload["surface_detail"]
    assert payload["bpy_loaded"] is False
