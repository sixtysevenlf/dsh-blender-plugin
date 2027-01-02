# -*- coding: utf-8 -*-
"""1.28 protected immediate geometry guards: closed mm schema, conversion, receipts, recovery (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import guarded_write, protected_immediate  # noqa: E402
from dsh_blender_runtime.modeling.immediate import primitives  # noqa: E402

SESSION_ID = "session-protected-1"
CALLER_ID = "agent-protected-1"
EXCLUSIVE = {"id": SESSION_ID, "kind": "exclusive"}
DIGEST = "c" * 64
DIGEST_B = "d" * 64
EXPECTED_ACTIONS = (
    "modeling_cylinder_create",
    "modeling_prism_create",
    "modeling_loft_create",
    "modeling_stack_create",
    "modeling_boolean_cut",
    "modeling_hole_cut",
    "modeling_slots_cut",
    "modeling_bevel_bake",
    "modeling_shade_auto",
    "modeling_shade_flat",
    "modeling_normals_recalc",
    "modeling_mirror_create",
    "modeling_array_create",
)


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def context(role="main", caller_id=CALLER_ID, session_fact=None, scope="default"):
    session = (
        {"id": SESSION_ID, "active": True, "authorized": True}
        if session_fact is None
        else session_fact
    )
    value = {
        "caller": {"id": caller_id, "role": role},
        "session": dict(session) if isinstance(session, dict) else session,
    }
    if scope == "default":
        value["scope"] = dict(EXCLUSIVE)
    elif scope is not None:
        value["scope"] = dict(scope) if isinstance(scope, dict) else scope
    return value


def expect_failure(code, result, *, recovery="rejected_before_write", scene_changed=False):
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == recovery, result["failure"]
    assert result["failure"]["scene_changed"] is scene_changed, result["failure"]
    assert result["affected"] == [] and result["observations"] == [], result
    assert result["artifacts"] == [], result
    assert result["persistence"] is None, result
    json.dumps(result, allow_nan=False)
    return result


def valid_args():
    target = ref("object", 1, 0)
    cutter = ref("object", 1, 0)
    return {
        "modeling_cylinder_create": {
            "p0_mm": [0, 0, 0],
            "p1_mm": [0, 0, 100],
            "radius_mm": 10,
            "radius2_mm": 5,
            "segments": 16,
            "name": "Cyl",
            "persistence": "bake",
        },
        "modeling_prism_create": {
            "profile_mm": [[0, 0], [100, 0], [0, 100]],
            "axis": "Z",
            "a0_mm": 0,
            "a1_mm": 100,
            "name": "Prism",
            "persistence": "bake",
        },
        "modeling_loft_create": {
            "rings_mm": [
                [[0, 0, 0], [100, 0, 0], [0, 100, 0]],
                [[0, 0, 100], [100, 0, 100], [0, 100, 100]],
            ],
            "cap": True,
            "name": "Loft",
            "persistence": "bake",
        },
        "modeling_stack_create": {
            "sections_mm": [
                {"at": 0, "points": [[0, 0], [100, 0], [0, 100]]},
                {"at": 100, "points": [[0, 0], [100, 0], [0, 100]]},
            ],
            "axis": "Z",
            "cap": True,
            "name": "Stack",
            "persistence": "bake",
        },
        "modeling_boolean_cut": {
            "target": target,
            "cutter": cutter,
            "operation": "difference",
            "solver": "exact",
            "persistence": "bake",
        },
        "modeling_hole_cut": {
            "target": target,
            "holes_mm": [{"center": [0, 0, 0], "axis": "Z", "r": 10, "length": 100}],
            "persistence": "bake",
        },
        "modeling_slots_cut": {
            "target": target,
            "slots_mm": [[[0, 10], [0, 10], [0, 10]]],
            "persistence": "bake",
        },
        "modeling_bevel_bake": {
            "target": target,
            "width_mm": 10,
            "segments": 3,
            "angle_deg": 30,
            "persistence": "bake",
        },
        "modeling_shade_auto": {"target": target, "angle_deg": 35, "persistence": "bake"},
        "modeling_shade_flat": {"target": target, "persistence": "bake"},
        "modeling_normals_recalc": {"target": target, "persistence": "bake"},
        "modeling_mirror_create": {
            "target": target,
            "axis": "X",
            "name": "Mirror",
            "persistence": "bake",
        },
        "modeling_array_create": {
            "target": target,
            "count": 3,
            "offset_mm": [100, 0, 0],
            "name": "Row",
            "persistence": "bake",
        },
    }


def expect_invalid(op, value):
    try:
        protected_immediate.validate_args(op, value)
    except resources.ModelingError as error:
        assert error.code == "invalid_params", (op, error.code, error.message)
        return
    raise AssertionError("accepted invalid arguments for " + op)


def test_action_set_is_exactly_the_thirteen_unwired_immediate_actions():
    assert set(protected_immediate.ACTIONS) == set(EXPECTED_ACTIONS)
    assert len(protected_immediate.ACTIONS) == 13
    assert protected_immediate.ACTION_NAMES == protected_immediate.ACTIONS
    assert "modeling_box_create" not in protected_immediate.ACTIONS
    assert "modeling_join_world_space" not in protected_immediate.ACTIONS
    for op in ("modeling_box_create", "modeling_join_world_space", "modeling_not_an_op", "", None, 5):
        result = protected_immediate.execute(op, {}, context())
        expect_failure("unsupported", result)


def test_import_stays_bpy_free_and_lazy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling.actions import protected_immediate",
            "for banned in ('bpy', 'bmesh', 'numpy', 'dsh_rt_kernel'):",
            "    if banned in sys.modules:",
            "        raise SystemExit('unexpected import: ' + banned)",
            "print(json.dumps(list(protected_immediate.ACTIONS)))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert tuple(payload) == tuple(EXPECTED_ACTIONS)


def test_closed_schema_rejects_missing_persistence_owner_and_unknown_keys():
    args_map = valid_args()
    for op, args in args_map.items():
        protected_immediate.validate_args(op, args)
        missing = dict(args)
        missing.pop("persistence")
        expect_invalid(op, missing)
        for persistence in ("keep_live", None, "BAKE", True):
            expect_invalid(op, dict(args, persistence=persistence))
        expect_invalid(op, dict(args, owner="model"))
        expect_invalid(op, dict(args, unknown_key=1))
        rejected = protected_immediate.execute(op, dict(args, owner="model"), context())
        expect_failure("invalid_params", rejected)


def test_op_specific_invalid_values_are_rejected_before_scene_access():
    args_map = valid_args()
    bad = {op: [] for op in args_map}
    cyl = args_map["modeling_cylinder_create"]
    bad["modeling_cylinder_create"] = [
        dict(cyl, p0_mm=[0, 0]),
        dict(cyl, p0_mm=[0, 0, float("nan")]),
        dict(cyl, p1_mm=[0, 0, True]),
        dict(cyl, radius_mm=0),
        dict(cyl, radius_mm=-1),
        dict(cyl, radius_mm=float("inf")),
        dict(cyl, radius_mm="1"),
        dict(cyl, radius2_mm=0),
        dict(cyl, segments=2),
        dict(cyl, segments=257),
        dict(cyl, segments=True),
        dict(cyl, name=""),
        dict(cyl, name="   "),
        dict(cyl, name=None),
        dict(cyl, name=5),
        {"p0": [0, 0, 0], "p1": [0, 0, 1], "radius": 1, "persistence": "bake"},
    ]
    prism = args_map["modeling_prism_create"]
    bad["modeling_prism_create"] = [
        dict(prism, profile_mm=[[0, 0], [1, 1]]),
        dict(prism, profile_mm=[[0, 0], [1, 1], [2]]),
        dict(prism, profile_mm=[[0, 0], [1, float("nan")], [2, 2]]),
        dict(prism, axis="W"),
        dict(prism, axis="z"),
        dict(prism, axis=1),
        dict(prism, a0_mm=100),
        dict(prism, a0_mm=float("inf")),
        dict(prism, name=""),
    ]
    loft = args_map["modeling_loft_create"]
    bad["modeling_loft_create"] = [
        dict(loft, rings_mm=[[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]),
        dict(loft, rings_mm=[[[0, 0, 0], [1, 0, 0]], [[0, 0, 1], [1, 0, 1]]]),
        dict(loft, rings_mm=[[[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 0, 1], [1, 0, 1]]]),
        dict(loft, rings_mm=[[[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 0, 1], [1, 0, 1], [0, 1, float("nan")]]]),
        dict(loft, cap="yes"),
        dict(loft, name=""),
    ]
    stack = args_map["modeling_stack_create"]
    bad["modeling_stack_create"] = [
        dict(stack, sections_mm=[stack["sections_mm"][0]]),
        dict(stack, sections_mm=[{"at": 0}, {"at": 1, "points": [[0, 0], [1, 0], [0, 1]]}]),
        dict(stack, sections_mm=[{"at": 0, "points": [[0, 0], [1, 0], [0, 1]], "extra": 1}, stack["sections_mm"][1]]),
        dict(stack, sections_mm=[{"at": float("nan"), "points": [[0, 0], [1, 0], [0, 1]]}, stack["sections_mm"][1]]),
        dict(stack, sections_mm=[{"at": 0, "points": [[0, 0], [1, 0]]}, stack["sections_mm"][1]]),
        dict(stack, axis="W"),
        dict(stack, cap=1),
        dict(stack, name=""),
    ]
    boolean = args_map["modeling_boolean_cut"]
    bad["modeling_boolean_cut"] = [
        dict(boolean, target=ref("mesh", 1, 0)),
        dict(boolean, cutter=dict(boolean["target"])),
        dict(boolean, operation="xor"),
        dict(boolean, operation="DIFFERENCE"),
        dict(boolean, operation=1),
        dict(boolean, solver="slow"),
        dict(boolean, solver="EXACT"),
        dict(boolean, consume_cutter=True),
        dict(boolean, consume_cutter=False),
        dict(boolean, consume_cutter="false"),
        dict(boolean, consume_cutter=None),
        {"target": boolean["target"], "cutter": boolean["cutter"], "persistence": "bake", "name": "Bad"},
    ]
    hole = args_map["modeling_hole_cut"]
    bad["modeling_hole_cut"] = [
        dict(hole, holes_mm=[]),
        dict(hole, holes_mm=[[[0, 0, 0], [0, 0, 1], 1]]),
        dict(hole, holes_mm=[{"center": [0, 0, 0], "axis": "Z", "r": 1}]),
        dict(hole, holes_mm=[{"center": [0, 0], "axis": "Z", "r": 1, "length": 1}]),
        dict(hole, holes_mm=[{"center": [0, 0, 0], "axis": "Q", "r": 1, "length": 1}]),
        dict(hole, holes_mm=[{"center": [0, 0, 0], "axis": "z", "r": 1, "length": 1}]),
        dict(hole, holes_mm=[{"center": [0, 0, 0], "axis": "Z", "r": 0, "length": 1}]),
        dict(hole, holes_mm=[{"center": [0, 0, 0], "axis": "Z", "r": 1, "length": -1}]),
        dict(hole, holes_mm=[{"center": [0, 0, 0], "axis": "Z", "r": 1, "length": 1, "extra": 2}]),
        dict(hole, name="Bad"),
    ]
    slots = args_map["modeling_slots_cut"]
    bad["modeling_slots_cut"] = [
        dict(slots, slots_mm=[]),
        dict(slots, slots_mm=[[[0, 1], [0, 1]]]),
        dict(slots, slots_mm=[[[0, 1, 2], [0, 1], [0, 1]]]),
        dict(slots, slots_mm=[[[0, 0], [0, 1], [0, 1]]]),
        dict(slots, slots_mm=[[[0, float("nan")], [0, 1], [0, 1]]]),
        dict(slots, name="Bad"),
    ]
    bevel = args_map["modeling_bevel_bake"]
    bad["modeling_bevel_bake"] = [
        dict(bevel, width_mm=0),
        dict(bevel, width_mm=-1),
        dict(bevel, width_mm=float("nan")),
        dict(bevel, segments=0),
        dict(bevel, segments=65),
        dict(bevel, segments=True),
        dict(bevel, angle_deg=-1),
        dict(bevel, angle_deg=181),
        dict(bevel, angle_deg=float("inf")),
        dict(bevel, name="Bad"),
    ]
    shade = args_map["modeling_shade_auto"]
    bad["modeling_shade_auto"] = [
        dict(shade, angle_deg=-1),
        dict(shade, angle_deg=181),
        dict(shade, angle_deg=float("nan")),
        dict(shade, name="Bad"),
    ]
    bad["modeling_shade_flat"] = [
        dict(args_map["modeling_shade_flat"], angle_deg=35),
        dict(args_map["modeling_shade_flat"], name="Bad"),
    ]
    bad["modeling_normals_recalc"] = [
        dict(args_map["modeling_normals_recalc"], angle_deg=35),
        dict(args_map["modeling_normals_recalc"], name="Bad"),
    ]
    mirror = args_map["modeling_mirror_create"]
    bad["modeling_mirror_create"] = [
        dict(mirror, axis="W"),
        dict(mirror, axis="x"),
        dict(mirror, axis=1),
        dict(mirror, name=""),
        dict(mirror, name=None),
        dict(mirror, name=5),
    ]
    array = args_map["modeling_array_create"]
    bad["modeling_array_create"] = [
        dict(array, count=0),
        dict(array, count=257),
        dict(array, count=True),
        dict(array, count=1.5),
        dict(array, offset_mm=[1, 2]),
        dict(array, offset_mm=[1, 2, float("nan")]),
        dict(array, offset_mm=[1, 2, "3"]),
        dict(array, name=""),
    ]
    for op, cases in bad.items():
        for value in cases:
            expect_invalid(op, value)
            rejected = protected_immediate.execute(op, value, context())
            expect_failure("invalid_params", rejected)


@pytest.mark.parametrize("entry", ["model", "direct"])
@pytest.mark.parametrize("order", [(0, 1, 2, 3), (2, 3, 0, 1), (3, 2, 1, 0), (1, 0, 3, 2)])
def test_loft_rejects_equivalent_adjacent_rings_with_both_indices(entry, order):
    op = primitives.LOFT_CREATE
    lower = ((0, 0, 0), (2, 0, 0), (2, 3, 0), (0, 3, 0))
    upper = [(x, y, 1) for x, y, _ in lower]
    rings = (lower, upper, [list(upper[i]) for i in order])
    if entry == "model":
        args = {"rings_mm": rings, "cap": False, "persistence": "bake"}
        validate = protected_immediate.validate_args
    else:
        args = {"rings": rings, "cap": False}
        validate = primitives.validate_args
    with pytest.raises(resources.ModelingError) as error:
        validate(op, args)
    assert error.value.code == "invalid_params"
    if entry == "model":
        result = protected_immediate.execute(op, args, context())
    else:
        result = primitives.create_loft(rings, cap=False, context=context())
    expect_failure("invalid_params", result)
    for message in (error.value.message, result["detail"]):
        assert "[1]" in message and "[2]" in message, message


def test_loft_preserves_close_distinct_and_nonadjacent_rings():
    op = primitives.LOFT_CREATE
    ring = [[0, 0, 1], [2, 0, 1], [0, 3, 1]]
    near = [[x, y, z + 1e-10] for x, y, z in ring]
    rings = [ring, near, ring]
    args = protected_immediate.validate_args(op, {"rings_mm": rings, "persistence": "bake"})
    assert args["rings_mm"] == rings
    assert primitives.validate_args(op, {"rings": rings, "owner": "part"})["rings"] == rings
    assert primitives.build_edit_intent(op, {"rings": rings})["parameters"]["rings"] == rings


@pytest.mark.parametrize("entry", ["model", "direct"])
@pytest.mark.parametrize("positions", [(0, 0), (0, 1, 1), (0, 2, 1), (2, 0, 1), range(513)])
def test_stack_rejects_duplicate_reversing_and_excess_sections(entry, positions):
    op = primitives.STACK_CREATE
    points = ((0, 0), (2, 0), (0, 3))
    sections = tuple((at, points) for at in positions)
    if entry == "model":
        args = {"sections_mm": [{"at": at, "points": points} for at in positions], "persistence": "bake"}
        validate = protected_immediate.validate_args
    else:
        args = {"sections": sections}
        validate = primitives.validate_args
    with pytest.raises(resources.ModelingError) as error:
        validate(op, args)
    assert error.value.code == "invalid_params"
    if entry == "model":
        result = protected_immediate.execute(op, args, context())
    else:
        result = primitives.create_stack(sections, context=context())
    expect_failure("invalid_params", result)
    if len(positions) > 512:
        assert "512" in result["detail"]
    else:
        assert f"[{len(positions) - 1}]" in result["detail"]


@pytest.mark.parametrize("positions", [range(-256, 256), range(255, -257, -1)])
def test_stack_preserves_512_ordered_mm_sections_and_direct_tuple_input(positions):
    op = primitives.STACK_CREATE
    points = ((0, 0), (10, 0), (0, 10))
    sections = [{"at": at, "points": points} for at in positions]
    params = protected_immediate.validate_args(op, {"sections_mm": sections, "axis": "Y", "persistence": "bake"})
    internal = protected_immediate.convert_args(op, params, FakeScene(0.01))
    assert [at for at, _ in internal["sections"]] == [at / 10 for at in positions]
    assert internal["sections"][0][1] == [[0, 0], [1, 0], [0, 1]]
    direct = {"sections": tuple((at, points) for at in positions), "axis": "y", "owner": "part"}
    normalized = primitives.validate_args(op, direct)
    assert normalized["axis"] == "Y" and normalized["owner"] == "part"
    assert [at for at, _ in normalized["sections"]] == list(positions)


def test_trusted_context_authorization_and_scope_are_enforced_before_write():
    args = valid_args()["modeling_bevel_bake"]
    cases = [
        ("caller_identity_required", None),
        ("caller_identity_required", {"caller": None, "session": context()["session"], "scope": dict(EXCLUSIVE)}),
        ("caller_identity_required", context(caller_id=" ")),
        ("caller_identity_required", context(role="admin")),
        ("session_required", context(session_fact={})),
        ("session_required", context(session_fact={"id": " ", "active": True, "authorized": True})),
        ("session_not_ready", context(session_fact={"id": SESSION_ID, "active": False, "authorized": True})),
        ("scope_forbidden", context(session_fact={"id": SESSION_ID, "active": True, "authorized": False})),
        ("scope_forbidden", context(scope={"id": SESSION_ID, "kind": "resources", "resources": []})),
        ("scope_forbidden", context(scope={"id": "other", "kind": "exclusive"})),
        ("scope_forbidden", context(scope=None)),
        ("scope_forbidden", {**context(), "checkpoint": {"id": "cp", "verified": True}}),
        ("scope_forbidden", {**context(), "authorization": "granted"}),
    ]
    for code, trusted in cases:
        rejected = protected_immediate.execute("modeling_bevel_bake", args, trusted)
        expect_failure(code, rejected)


def test_conversion_only_scales_lengths_and_keeps_internal_bevel_mm():
    scene = FakeScene(1.0)
    args_map = valid_args()
    params = {op: protected_immediate.validate_args(op, args) for op, args in args_map.items()}
    cyl = protected_immediate.convert_args("modeling_cylinder_create", params["modeling_cylinder_create"], scene)
    assert cyl["p0"] == [0.0, 0.0, 0.0] and cyl["p1"] == [0.0, 0.0, 0.1]
    assert cyl["radius"] == 0.01 and cyl["radius2"] == 0.005
    assert cyl["segments"] == 16 and cyl["name"] == "Cyl" and "owner" not in cyl
    prism = protected_immediate.convert_args("modeling_prism_create", params["modeling_prism_create"], scene)
    assert prism["profile"] == [[0.0, 0.0], [0.1, 0.0], [0.0, 0.1]]
    assert prism["axis"] == "Z" and prism["a0"] == 0.0 and prism["a1"] == 0.1
    loft = protected_immediate.convert_args("modeling_loft_create", params["modeling_loft_create"], scene)
    assert loft["rings"][0][0] == [0.0, 0.0, 0.0] and loft["rings"][1][2] == [0.0, 0.1, 0.1]
    assert loft["cap"] is True and loft["name"] == "Loft"
    stack = protected_immediate.convert_args("modeling_stack_create", params["modeling_stack_create"], scene)
    assert stack["sections"][0] == [0.0, [[0.0, 0.0], [0.1, 0.0], [0.0, 0.1]]]
    assert stack["sections"][1][0] == 0.1 and stack["axis"] == "Z" and stack["cap"] is True
    boolean = protected_immediate.convert_args("modeling_boolean_cut", params["modeling_boolean_cut"], scene)
    assert boolean["target"] == params["modeling_boolean_cut"]["target"]
    assert boolean["cutter"] == params["modeling_boolean_cut"]["cutter"]
    assert boolean["operation"] == "difference" and boolean["solver"] == "exact"
    assert "consume_cutter" not in boolean or boolean["consume_cutter"] is False
    hole = protected_immediate.convert_args("modeling_hole_cut", params["modeling_hole_cut"], scene)
    assert hole["holes"] == [{"center": [0.0, 0.0, 0.0], "axis": "Z", "r": 0.01, "length": 0.1}]
    slots = protected_immediate.convert_args("modeling_slots_cut", params["modeling_slots_cut"], scene)
    assert slots["slots"] == [[[0.0, 0.01], [0.0, 0.01], [0.0, 0.01]]]
    bevel = protected_immediate.convert_args("modeling_bevel_bake", params["modeling_bevel_bake"], scene)
    assert bevel["width_mm"] == 10.0 and bevel["segments"] == 3 and bevel["angle_deg"] == 30.0
    assert "persistence" not in bevel and "name" not in bevel
    shade = protected_immediate.convert_args("modeling_shade_auto", params["modeling_shade_auto"], scene)
    assert shade["angle_deg"] == 35.0 and "persistence" not in shade
    assert protected_immediate.convert_args("modeling_shade_flat", params["modeling_shade_flat"], scene) == {
        "target": params["modeling_shade_flat"]["target"]
    }
    assert protected_immediate.convert_args("modeling_normals_recalc", params["modeling_normals_recalc"], scene) == {
        "target": params["modeling_normals_recalc"]["target"]
    }
    mirror = protected_immediate.convert_args("modeling_mirror_create", params["modeling_mirror_create"], scene)
    assert mirror["axis"] == "X" and mirror["name"] == "Mirror" and "owner" not in mirror
    array = protected_immediate.convert_args("modeling_array_create", params["modeling_array_create"], scene)
    assert array["count"] == 3 and array["offset"] == [0.1, 0.0, 0.0] and array["name"] == "Row"
    scaled = FakeScene(0.001)
    cyl_scaled = protected_immediate.convert_args(
        "modeling_cylinder_create", params["modeling_cylinder_create"], scaled
    )
    assert cyl_scaled["p1"] == [0.0, 0.0, 100.0] and cyl_scaled["radius"] == 10.0
    assert cyl_scaled["segments"] == 16
    bevel_scaled = protected_immediate.convert_args("modeling_bevel_bake", params["modeling_bevel_bake"], scaled)
    assert bevel_scaled["width_mm"] == 10.0 and bevel_scaled["angle_deg"] == 30.0


class FakeUnitSettings:
    def __init__(self, scale_length=1.0):
        self.scale_length = scale_length


class FakeScene:
    def __init__(self, scale_length=1.0):
        self.unit_settings = FakeUnitSettings(scale_length)
        self.objects = {}


class FakeMatrix:
    def __matmul__(self, point):
        return point


class FakeVertex:
    def __init__(self, co):
        self.co = co


class FakePolygon:
    def __init__(self, size):
        self.vertices = tuple(range(size))


class FakeBlock:
    def __init__(self, name, pointer, *, data=None):
        self.name = name
        self.pointer = pointer
        self.data = data
        self.type = "MESH"
        self.modifiers = []
        self.props = {}
        self.matrix_world = FakeMatrix()

    def as_pointer(self):
        return self.pointer

    def get(self, key):
        return self.props.get(key)


def fake_cylinder_mesh(bounds):
    mesh = FakeBlock("Cyl", 101)
    mesh.vertices = [FakeVertex([0.0, 0.0, 0.0]) for _ in range(32)]
    mesh.vertices[0] = FakeVertex(list(bounds["max"]))
    mesh.edges = [object() for _ in range(48)]
    mesh.polygons = [FakePolygon(4) for _ in range(16)] + [FakePolygon(16) for _ in range(2)]
    return mesh


class FakeResolved:
    def __init__(self, ref_value, block):
        self.ref = dict(ref_value)
        self.block = block
        self.owner = None


class CreationHarness:
    """Isolated fake scene/handler harness for the protected cylinder creation path."""

    def __init__(self, monkeypatch, *, tamper=None, raise_after=False, raise_before=False):
        self.scene = FakeScene(1.0)
        self.fp = {"objects": [], "scene_objects": [], "meshes": [], "index": None}
        self.baseline = json.loads(json.dumps(self.fp))
        self.blocks = {}
        self.calls = {"handle": [], "cleanup": []}
        self.cleanup_restores = True
        self.tamper = tamper
        self.raise_after = raise_after
        self.raise_before = raise_before
        monkeypatch.setattr(protected_immediate.resources, "_scene", lambda value=None: self.scene)
        monkeypatch.setattr(
            protected_immediate.common, "scene_fingerprint", lambda scene=None: json.loads(json.dumps(self.fp))
        )
        monkeypatch.setattr(protected_immediate.common, "cleanup_blocks", self._cleanup)
        monkeypatch.setattr(protected_immediate.resources, "resolve", self._resolve)
        monkeypatch.setattr(protected_immediate.primitives, "handle_cylinder", self._handle)

    def _resolve(self, ref_value, *, scene=None, check_revision=True):
        entry = self.blocks.get(ref_value["id"])
        if entry is None:
            raise resources.ModelingError("modeling_resource_missing", "resource is missing")
        return entry

    def _cleanup(self, scene, index_before, *, refs=(), object_names=(), mesh_names=()):
        self.calls["cleanup"].append(
            {
                "refs": [dict(item) for item in refs],
                "object_names": list(object_names),
                "mesh_names": list(mesh_names),
            }
        )
        if not self.cleanup_restores:
            return False
        for item in refs:
            self.blocks.pop(item["id"], None)
        for name in object_names:
            self.scene.objects.pop(name, None)
        self.fp = json.loads(json.dumps(self.baseline))
        return True

    def _handle(self, args, ctx, *, scene=None):
        self.calls["handle"].append((dict(args), ctx, scene))
        if self.raise_before:
            raise RuntimeError("handler crashed before write")
        object_ref = ref("object", 1, 0)
        mesh_ref = ref("mesh", 1, 0)
        mesh = fake_cylinder_mesh({"max": [0.02, 0.02, 0.1]})
        ob = FakeBlock("Cyl", 100, data=mesh)
        self.scene.objects[ob.name] = ob
        self.blocks[object_ref["id"]] = FakeResolved(object_ref, ob)
        self.blocks[mesh_ref["id"]] = FakeResolved(mesh_ref, mesh)
        self.fp["objects"] = [100]
        self.fp["scene_objects"] = [100]
        self.fp["meshes"] = [101]
        self.fp["index"] = "post"
        intent = primitives.build_edit_intent(primitives.CYLINDER_CREATE, args)
        plan = primitives.build_write_plan(primitives.CYLINDER_CREATE, args, ctx)
        counts = {
            "vertices": 32,
            "edges": 48,
            "faces": 18,
            "triangles": 60,
            "boundary_edges": 0,
            "loose_edges": 0,
            "objects": 1,
            "instances": 0,
        }
        if self.tamper == "counts":
            counts["vertices"] = 7
        observation = {
            "target": dict(object_ref),
            "view": "evaluated",
            "revisions": {object_ref["id"]: 1, mesh_ref["id"]: 1},
            "digest": DIGEST,
            "coverage": "complete",
            "data": {
                "space": "world",
                "counts": counts,
                "bounds": {
                    "min": [0.0, 0.0, 0.0],
                    "max": [0.02, 0.02, 0.1],
                    "size": [0.02, 0.02, 0.1],
                },
                "empty": False,
            },
        }
        result = {
            "ok": True,
            "committed": True,
            "complete": True,
            "op": primitives.CYLINDER_CREATE,
            "targets": [],
            "affected": [dict(object_ref)],
            "persistence": "bake",
            "observations": [observation],
            "artifacts": [{"id": "obs-" + object_ref["id"], "kind": "observation", "reference": DIGEST}],
            "failure": None,
            "created": {
                "kind": "cylinder",
                "object": dict(object_ref),
                "mesh": dict(mesh_ref),
                "name": "Cyl",
                "owner": None,
                "parameters": dict(intent["parameters"]),
            },
            "intent": intent,
            "plan": plan,
        }
        result["persistence"] = "bake"
        if self.tamper == "artifact":
            result["artifacts"][0]["reference"] = DIGEST_B
        if self.tamper == "affected":
            result["affected"].append(ref("object", 1, 0))
        if self.raise_after:
            raise RuntimeError("handler crashed after write")
        return result


def test_creation_receipt_matches_box_shape_and_tampered_success_compensates(monkeypatch):
    harness = CreationHarness(monkeypatch)
    result = protected_immediate.execute(
        "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness.scene
    )
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, result
    assert result["targets"] == []
    assert len(result["affected"]) == 2
    object_ref, mesh_ref = result["affected"]
    assert object_ref["kind"] == "object" and mesh_ref["kind"] == "mesh"
    assert (object_ref["revision"], object_ref["generation"]) == (1, 0)
    assert (mesh_ref["revision"], mesh_ref["generation"]) == (1, 0)
    assert result["created"]["object"] == object_ref and result["created"]["mesh"] == mesh_ref
    assert result["created"]["owner"] is None
    assert result["persistence"] == "bake" and result["failure"] is None
    assert result["observations"][0]["target"] == object_ref
    assert result["artifacts"] == [
        {"id": "obs-" + object_ref["id"], "kind": "observation", "reference": DIGEST}
    ]
    assert len(harness.calls["handle"]) == 1
    converted, ctx, scene = harness.calls["handle"][0]
    assert scene is harness.scene and ctx == context()
    assert converted["p1"] == [0.0, 0.0, 0.1] and converted["radius"] == 0.01
    assert "persistence" not in converted and "owner" not in converted

    for tamper in ("counts", "artifact", "affected"):
        harness = CreationHarness(monkeypatch, tamper=tamper)
        failed = protected_immediate.execute(
            "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness.scene
        )
        expect_failure(
            "modeling_recovery_required", failed, recovery="compensated", scene_changed=False
        )
        assert len(harness.calls["cleanup"]) == 1, failed
        call = harness.calls["cleanup"][0]
        assert [item["kind"] for item in call["refs"]] == ["mesh", "object"]
        assert call["object_names"] == ["Cyl"] and call["mesh_names"] == ["Cyl"]
        assert harness.scene.objects == {} and harness.blocks == {}
        assert harness.fp == harness.baseline

    harness = CreationHarness(monkeypatch, tamper="counts")
    harness.cleanup_restores = False
    stuck = protected_immediate.execute(
        "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness.scene
    )
    expect_failure("modeling_recovery_required", stuck, recovery="needs_recovery", scene_changed="unknown")
    assert len(harness.calls["cleanup"]) == 1


def test_handler_failures_unknown_states_and_lost_reply_are_conservative(monkeypatch):
    harness = CreationHarness(monkeypatch, raise_before=True)
    before = protected_immediate.execute(
        "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness.scene
    )
    expect_failure("modeling_recovery_required", before)
    assert harness.calls["cleanup"] == []

    harness = CreationHarness(monkeypatch, raise_after=True)
    after = protected_immediate.execute(
        "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness.scene
    )
    expect_failure("modeling_recovery_required", after, recovery="needs_recovery", scene_changed="unknown")
    assert harness.calls["cleanup"] == []
    assert "Cyl" in harness.scene.objects

    harness = CreationHarness(monkeypatch)
    original_submit = guarded_write.submit_coordinated

    def lose_reply(actor, plan, trusted, execute):
        original_submit(actor, plan, trusted, execute)
        raise RuntimeError("reply lost after write")

    monkeypatch.setattr(protected_immediate.guarded_write, "submit_coordinated", lose_reply)
    lost = protected_immediate.execute(
        "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness.scene
    )
    expect_failure("modeling_recovery_required", lost, recovery="needs_recovery", scene_changed="unknown")
    assert harness.calls["cleanup"] == []
    assert "Cyl" in harness.scene.objects
    monkeypatch.setattr(protected_immediate.guarded_write, "submit_coordinated", original_submit)


def test_invalid_plan_and_scope_conflict_are_rejected_without_handler(monkeypatch):
    original_plan = protected_immediate.primitives.build_write_plan
    harness = CreationHarness(monkeypatch)
    monkeypatch.setattr(
        protected_immediate.primitives,
        "build_write_plan",
        lambda *args, **kwargs: {"verb": primitives.CYLINDER_CREATE, "validated": True, "exclusive_scope": False},
    )
    bad_plan = protected_immediate.execute(
        "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness.scene
    )
    expect_failure("invalid_params", bad_plan)
    assert harness.calls["handle"] == []
    monkeypatch.setattr(protected_immediate.primitives, "build_write_plan", original_plan)

    harness2 = CreationHarness(monkeypatch)
    args = harness2.scene  # noqa: F841
    params = protected_immediate.validate_args(
        "modeling_cylinder_create", valid_args()["modeling_cylinder_create"]
    )
    internal = protected_immediate.convert_args("modeling_cylinder_create", params, harness2.scene)
    plan = original_plan("modeling_cylinder_create", internal, context())
    held = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, plan)
    assert held["ok"] is True
    try:
        conflict = protected_immediate.execute(
            "modeling_cylinder_create", valid_args()["modeling_cylinder_create"], context(), scene=harness2.scene
        )
        expect_failure("scope_conflict", conflict)
        assert harness2.calls["handle"] == []
    finally:
        guarded_write._COORDINATOR.release(held["token"])
