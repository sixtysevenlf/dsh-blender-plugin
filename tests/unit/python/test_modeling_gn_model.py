"""Pure GN graph model and validation rules: stable handles, rebind, atomic batch writes, corrupt graphs.

No bpy dependency: the module must import in a clean interpreter without Blender.
"""

import copy
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from dsh_blender_runtime.modeling.gn.model import (  # noqa: E402
    INPUT,
    OUTPUT,
    Graph,
    RenameNodeWrite,
    SetControlWrite,
    SetNodePropWrite,
    SetSocketDefaultWrite,
    socket_handle,
)
from dsh_blender_runtime.modeling.gn.validation import (  # noqa: E402
    POSITIVE_INT,
    FieldSpec,
    ValidationError,
    validate_bool,
    validate_enum,
    validate_fields,
    validate_float,
    validate_int,
    validate_positive_int,
    validate_string,
    validate_value,
    validate_vector,
)


def grid_node(graph, name="Grid", handle=None):
    return graph.add_node(
        "GeometryNodeMeshGrid",
        handle=handle,
        name=name,
        inputs=[
            {"id": "Socket_0", "name": "Vertices X", "type": "NodeSocketInt", "default": 3},
            {"id": "Socket_1", "name": "Vertices Y", "type": "NodeSocketInt", "default": 3},
            {"id": "Socket_2", "name": "Size X", "type": "NodeSocketFloat", "default": 1.0},
        ],
        outputs=[{"id": "Mesh", "name": "Mesh", "type": "NodeSocketGeometry"}],
    )


def set_position_node(graph, name="Set Position", handle=None):
    return graph.add_node(
        "GeometryNodeSetPosition",
        handle=handle,
        name=name,
        inputs=[
            {"id": "Geometry", "name": "Geometry", "type": "NodeSocketGeometry"},
            {"id": "Offset", "name": "Offset", "type": "NodeSocketVector", "default": (0.0, 0.0, 0.0)},
        ],
        outputs=[{"id": "Geometry", "name": "Geometry", "type": "NodeSocketGeometry"}],
    )


def math_node(graph, name="Math", handle=None, operation="MULTIPLY"):
    return graph.add_node(
        "ShaderNodeMath",
        handle=handle,
        name=name,
        props={"operation": operation},
        inputs=[
            {"id": "Value", "name": "Value", "type": "NodeSocketFloat", "default": 0.0},
            {"id": "Value_001", "name": "Value", "type": "NodeSocketFloat", "default": 0.0},
        ],
        outputs=[{"id": "Value", "name": "Value", "type": "NodeSocketFloat"}],
    )


def valid_snapshot():
    graph = Graph(graph_id="g1")
    grid = grid_node(graph, handle="n-grid")
    setp = set_position_node(graph, handle="n-set")
    graph.add_link(grid, "Mesh", setp, "Geometry")
    ident = graph.add_interface_item("FLOAT", "Radius", default_value=0.5, min_value=0.0, max_value=10.0)
    graph.set_control("obj-a", ident, 0.75)
    return graph.to_snapshot()


# ── import purity ────────────────────────────────────────────────────────────


def test_model_and_validation_import_without_bpy():
    script = (
        "import sys\n"
        f"sys.path.insert(0, {str(PY_ROOT)!r})\n"
        "import dsh_blender_runtime.modeling.gn.model as model\n"
        "import dsh_blender_runtime.modeling.gn.validation as validation\n"
        "assert 'bpy' not in sys.modules\n"
        "assert model.Graph.__name__ == 'Graph'\n"
        "assert validation.POSITIVE_INT.minimum == 1\n"
        "print('ok')\n"
    )
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "ok"


# ── nodes, sockets, stable handles ───────────────────────────────────────────


def test_add_rename_remove_nodes_and_sockets_with_stable_handles():
    graph = Graph()
    handle = grid_node(graph, name="Grid")
    assert isinstance(handle, str) and handle
    assert graph.node(handle).type == "GeometryNodeMeshGrid"
    assert [s.id for s in graph.node(handle).inputs] == ["Socket_0", "Socket_1", "Socket_2"]
    assert graph.node(handle).output("Mesh").handle == socket_handle(handle, OUTPUT, "Mesh")

    first = socket_handle(handle, INPUT, "Socket_0")
    graph.rename_node(handle, "Lattice")
    assert graph.node(handle).name == "Lattice"
    assert graph.node(handle).input("Socket_0").handle == first
    assert graph.resolve_socket(first).id == "Socket_0"
    assert graph.nodes_by_name("Grid") == []
    assert graph.nodes_by_name("Lattice") == [handle]
    with pytest.raises(ValidationError) as exc:
        graph.node("Grid")
    assert exc.value.code == "unknown_handle"

    graph.rename_socket(handle, INPUT, "Socket_0", "Columns")
    renamed = graph.node(handle).input("Socket_0")
    assert renamed.name == "Columns" and renamed.handle == first
    assert graph.resolve_socket(first).name == "Columns"

    # Adding a socket with an explicit persistent id reuses it as the handle.
    added = graph.add_socket(handle, INPUT, "Socket_9", name="Rows", socket_type="NodeSocketInt")
    assert added == socket_handle(handle, INPUT, "Socket_9")
    assert graph.node(handle).input("Socket_9").index == 3

    removed = graph.remove_socket(handle, INPUT, "Socket_1")
    assert removed == []
    with pytest.raises(ValidationError) as exc:
        graph.resolve_socket(socket_handle(handle, INPUT, "Socket_1"))
    assert exc.value.code == "stale_handle"
    with pytest.raises(ValidationError) as exc:
        graph.add_socket(handle, INPUT, "Socket_1", name="Again", socket_type="NodeSocketInt")
    assert exc.value.code == "stale_handle"
    with pytest.raises(ValidationError) as exc:
        graph.node(handle).input("Socket_1")
    assert exc.value.code == "unknown_socket"


def test_duplicate_display_names_keep_distinct_persistent_handles():
    graph = Graph()
    handle = math_node(graph)
    first = socket_handle(handle, INPUT, "Value")
    second = socket_handle(handle, INPUT, "Value_001")
    output = socket_handle(handle, OUTPUT, "Value")
    assert len({first, second, output}) == 3
    assert graph.resolve_socket(first).name == graph.resolve_socket(second).name == "Value"
    assert graph.resolve_socket(first).index == 0
    assert graph.resolve_socket(second).index == 1
    assert graph.resolve_socket(output).direction == OUTPUT


def test_remove_node_retires_handles_and_incident_links():
    graph = Graph()
    grid = grid_node(graph, handle="persist-grid")
    setp = set_position_node(graph, handle="persist-set")
    graph.add_link(grid, "Mesh", setp, "Geometry")
    before = graph.fingerprint()
    with pytest.raises(ValidationError) as exc:
        graph.remove_node("missing-node")
    assert exc.value.code == "unknown_handle"
    assert graph.fingerprint() == before

    removed_links = graph.remove_node(grid)
    assert removed_links == [f"{grid}:Mesh->{setp}:Geometry"]
    assert graph.links() == []
    with pytest.raises(ValidationError) as exc:
        graph.node(grid)
    assert exc.value.code == "stale_handle"
    with pytest.raises(ValidationError) as exc:
        graph.resolve_socket(socket_handle(grid, OUTPUT, "Mesh"))
    assert exc.value.code == "stale_handle"
    with pytest.raises(ValidationError) as exc:
        graph.add_node("GeometryNodeMeshGrid", handle=grid)
    assert exc.value.code == "stale_handle"


def test_explicit_persistent_handles_and_socket_ids_are_reused_and_duplicates_rejected():
    graph = Graph()
    handle = graph.add_node(
        "GeometryNodeMeshGrid",
        handle="node-persist-7",
        name="Grid",
        outputs=[{"id": "Mesh", "name": "Mesh", "type": "NodeSocketGeometry"}],
    )
    assert handle == "node-persist-7"
    with pytest.raises(ValidationError) as exc:
        graph.add_node("GeometryNodeMeshGrid", handle="node-persist-7")
    assert exc.value.code == "duplicate_handle"
    sock = graph.add_socket(handle, INPUT, "Socket_9", name="Rows", socket_type="NodeSocketInt")
    assert sock == "node-persist-7:input:Socket_9"
    with pytest.raises(ValidationError) as exc:
        graph.add_socket(handle, INPUT, "Socket_9", name="Rows", socket_type="NodeSocketInt")
    assert exc.value.code == "duplicate_socket"


def test_rebind_reuses_persistent_ids_and_old_names_never_misresolve():
    graph = Graph()
    first = math_node(graph, name="Math", handle="n-a", operation="MULTIPLY")
    second = math_node(graph, name="Add", handle="n-b", operation="ADD")
    snap = graph.to_snapshot()

    swapped = copy.deepcopy(snap)
    swapped["nodes"][0]["name"] = "Add"
    swapped["nodes"][0]["props"]["operation"] = "DIVIDE"
    swapped["nodes"][1]["name"] = "Math"
    rebound = Graph.from_snapshot(swapped)

    assert rebound.node(first).name == "Add"
    assert rebound.node(first).props["operation"] == "DIVIDE"
    assert rebound.node(second).name == "Math"
    assert rebound.nodes_by_name("Math") == [second]
    assert rebound.resolve_socket(socket_handle(first, INPUT, "Value_001")).index == 1
    with pytest.raises(ValidationError) as exc:
        rebound.node("Math")
    assert exc.value.code == "unknown_handle"
    assert Graph.from_snapshot(snap).fingerprint() == graph.fingerprint()


def test_snapshot_and_returned_entities_are_isolated_copies():
    graph = Graph()
    handle = grid_node(graph)
    before = graph.fingerprint()
    snap = graph.to_snapshot()
    snap["nodes"][0]["name"] = "Tampered"
    snap["nodes"][0]["inputs"][0]["default"] = 99
    node = graph.node(handle)
    node.name = "AlsoTampered"
    assert graph.node(handle).name == "Grid"
    assert graph.node(handle).input("Socket_0").default_value == 3
    with pytest.raises(ValidationError) as exc:
        graph.add_node("GeometryNodeMeshGrid", inputs=[{"id": "Socket_0", "name": "X", "type": "NodeSocketInt", "default": "wide"}])
    assert exc.value.code == "invalid_type"
    assert exc.value.input == "inputs[0].default"
    assert graph.fingerprint() == before
    assert Graph.from_snapshot(snap).node(handle).name == "Tampered"


# ── links and built-in defaults ──────────────────────────────────────────────


def test_links_validate_endpoints_direction_types_and_occupancy():
    graph = Graph()
    grid = grid_node(graph)
    setp = set_position_node(graph)
    math = math_node(graph)
    link = graph.add_link(grid, "Mesh", setp, "Geometry")
    assert link.handle == f"{grid}:Mesh->{setp}:Geometry"
    assert graph.links() == [link]
    before = graph.fingerprint()

    cases = [
        (lambda: graph.add_link(grid, "Mesh", setp, "Geometry"), "duplicate_link", "to_socket"),
        (lambda: graph.add_link(setp, "Geometry", setp, "Geometry"), "input_occupied", "to_socket"),
        (lambda: graph.add_link(grid, "Socket_0", setp, "Geometry"), "invalid_direction", "from_socket"),
        (lambda: graph.add_link(grid, "Mesh", grid, "Mesh"), "invalid_direction", "to_socket"),
        (lambda: graph.add_link(math, "Value", setp, "Geometry"), "incompatible_socket_type", "to_socket"),
        (lambda: graph.add_link("missing", "Mesh", setp, "Geometry"), "unknown_handle", "from_node"),
        (lambda: graph.add_link(grid, "Nope", setp, "Geometry"), "unknown_socket", "from_socket"),
        (lambda: graph.add_link(grid, "Mesh", setp, "Offset"), "incompatible_socket_type", "to_socket"),
    ]
    for call, code, field in cases:
        with pytest.raises(ValidationError) as exc:
            call()
        assert exc.value.code == code, (code, exc.value.code, exc.value.message)
        assert exc.value.input == field
        assert graph.fingerprint() == before

    # Numeric float -> int link is an accepted implicit conversion.
    other = graph.add_node(
        "ShaderNodeMath",
        inputs=[
            {"id": "Value", "name": "Value", "type": "NodeSocketInt", "default": 0},
            {"id": "Value_001", "name": "Value", "type": "NodeSocketFloat", "default": 0.0},
        ],
        outputs=[{"id": "Value", "name": "Value", "type": "NodeSocketFloat"}],
    )
    numeric = graph.add_link(math, "Value", other, "Value")
    assert numeric.to_socket == "Value"

    graph.remove_link(grid, "Mesh", setp, "Geometry")
    assert link not in graph.links()
    with pytest.raises(ValidationError) as exc:
        graph.remove_link(grid, "Mesh", setp, "Geometry")
    assert exc.value.code == "unknown_link"


def test_socket_default_validation_refuses_linked_inputs_atomically():
    graph = Graph()
    math = math_node(graph)
    target = graph.add_node(
        "ShaderNodeMath",
        inputs=[
            {"id": "Value", "name": "Value", "type": "NodeSocketFloat", "default": 0.0},
            {"id": "Value_001", "name": "Value", "type": "NodeSocketFloat", "default": 0.0},
        ],
        outputs=[{"id": "Value", "name": "Value", "type": "NodeSocketFloat"}],
    )
    graph.add_link(math, "Value", target, "Value")
    before = graph.fingerprint()

    with pytest.raises(ValidationError) as exc:
        graph.set_socket_default(target, INPUT, "Value", 3.0)
    assert exc.value.code == "input_is_linked"
    assert exc.value.input == "Value"
    assert graph.fingerprint() == before

    assert graph.set_socket_default(target, INPUT, "Value_001", 2.5) == 2.5
    assert graph.node(target).input("Value_001").default_value == 2.5
    for bad, code in [
        (float("nan"), "non_finite"),
        (float("inf"), "non_finite"),
        ("2.5", "invalid_type"),
        (True, "invalid_type"),
    ]:
        with pytest.raises(ValidationError) as exc:
            graph.set_socket_default(target, INPUT, "Value_001", bad)
        assert exc.value.code == code
        assert exc.value.input == "Value_001"
        assert graph.node(target).input("Value_001").default_value == 2.5
    with pytest.raises(ValidationError) as exc:
        graph.set_socket_default(target, OUTPUT, "Value", 1.0)
    assert exc.value.code == "invalid_direction"


# ── interface items and per-instance controls ────────────────────────────────


def test_interface_items_have_stable_identifiers_and_independent_instance_controls():
    graph = Graph()
    radius = graph.add_interface_item("FLOAT", "Radius", default_value=0.5, min_value=0.0, max_value=10.0)
    rows = graph.add_interface_item("INT", "Rows", default_value=3, min_value=1)
    assert radius == "Socket_0" and rows == "Socket_1"

    graph.set_control("obj-a", radius, 1.5)
    graph.set_control("obj-b", radius, 2.0)
    graph.set_control("obj-a", rows, 4)
    assert graph.get_control("obj-a", radius) == 1.5
    assert graph.get_control("obj-b", radius) == 2.0
    assert graph.get_control("obj-a", rows) == 4
    assert graph.get_control("obj-b", rows, None) is None
    with pytest.raises(ValidationError) as exc:
        graph.get_control("obj-b", rows)
    assert exc.value.code == "control_missing"
    assert graph.controls_for("obj-a") == {radius: 1.5, rows: 4}

    before = graph.fingerprint()
    for bad, code, field in [
        ("wide", "invalid_type", "Radius"),
        (float("nan"), "non_finite", "Radius"),
        (float("-inf"), "non_finite", "Radius"),
        (-0.1, "out_of_range", "Radius"),
        (10.1, "out_of_range", "Radius"),
        (-3, "out_of_range", "Rows"),
        (0, "out_of_range", "Rows"),
    ]:
        with pytest.raises(ValidationError) as exc:
            graph.set_control("obj-a", radius if field == "Radius" else rows, bad)
        assert exc.value.code == code, (bad, code, exc.value.code)
        assert exc.value.input == field
        if code == "invalid_type":
            assert exc.value.expected == ("finite number" if field == "Radius" else "integer")
        elif code == "non_finite":
            assert exc.value.expected == "finite number"
        else:
            assert exc.value.domain["minimum"] == (0.0 if field == "Radius" else 1)
        assert graph.fingerprint() == before
    assert graph.get_control("obj-a", radius) == 1.5
    assert graph.get_control("obj-a", rows) == 4

    with pytest.raises(ValidationError) as exc:
        graph.set_control("obj-a", "Socket_99", 1.0)
    assert exc.value.code == "unknown_interface_item"

    graph.rename_interface_item(radius, "Size")
    assert graph.get_control("obj-a", radius) == 1.5
    assert graph.interface_by_name("Radius") == []
    assert graph.interface_by_name("Size") == [radius]

    # Tightening a range must not silently invalidate existing controls.
    with pytest.raises(ValidationError) as exc:
        graph.set_interface_item_range(radius, min_value=0.0, max_value=1.0)
    assert exc.value.code == "out_of_range"
    assert graph.interface_item(radius).max_value == 10.0
    graph.set_control("obj-b", radius, 0.75)
    with pytest.raises(ValidationError) as exc:
        graph.set_interface_item_range(radius, min_value=0.0, max_value=1.0)
    assert exc.value.code == "out_of_range"
    assert exc.value.input == "Size"
    assert graph.interface_item(radius).max_value == 10.0
    graph.set_control("obj-a", radius, 0.5)
    graph.set_interface_item_range(radius, min_value=0.0, max_value=1.0)
    assert graph.interface_item(radius).max_value == 1.0
    assert graph.get_control("obj-a", radius) == 0.5
    assert graph.get_control("obj-b", radius) == 0.75

    removed = graph.remove_interface_item(radius)
    assert sorted(removed) == [("obj-a", radius), ("obj-b", radius)]
    assert graph.controls_for("obj-a") == {rows: 4}
    with pytest.raises(ValidationError) as exc:
        graph.set_control("obj-a", radius, 0.5)
    assert exc.value.code == "stale_handle"
    with pytest.raises(ValidationError) as exc:
        graph.add_interface_item("FLOAT", "Again", identifier=radius)
    assert exc.value.code == "stale_handle"
    assert graph.add_interface_item("FLOAT", "Next") == "Socket_2"


def test_interface_item_creation_and_default_updates_are_validated_atomically():
    graph = Graph()
    before = graph.fingerprint()
    cases = [
        (lambda: graph.add_interface_item("FLOAT", "Bad", default_value="x"), "invalid_type", "default_value"),
        (lambda: graph.add_interface_item("FLOAT", "Bad", default_value=float("nan")), "non_finite", "default_value"),
        (lambda: graph.add_interface_item("FLOAT", "Bad", default_value=11.0, max_value=10.0), "out_of_range", "default_value"),
        (lambda: graph.add_interface_item("INT", "Bad", min_value=5, max_value=2), "invalid_range", "max_value"),
        (lambda: graph.add_interface_item("GEOMETRY", "Bad", default_value=(1.0, 2.0)), "invalid_type", "default_value"),
        (lambda: graph.add_interface_item("BOGUS", "Bad"), "invalid_type", "item_type"),
        (lambda: graph.add_interface_item("FLOAT", ""), "invalid_type", "name"),
    ]
    for call, code, field in cases:
        with pytest.raises(ValidationError) as exc:
            call()
        assert exc.value.code == code, (code, exc.value.code)
        assert exc.value.input == field
        assert graph.fingerprint() == before

    ident = graph.add_interface_item("VECTOR", "Offset", default_value=(1, 2, 3))
    assert graph.interface_item(ident).default_value == (1.0, 2.0, 3.0)
    with pytest.raises(ValidationError) as exc:
        graph.add_interface_item("INT", "Dup", identifier=ident)
    assert exc.value.code == "duplicate_interface_item"
    with pytest.raises(ValidationError) as exc:
        graph.set_interface_item_default(ident, (1.0, float("nan"), 0.0))
    assert exc.value.code == "non_finite"
    assert graph.interface_item(ident).default_value == (1.0, 2.0, 3.0)
    with pytest.raises(ValidationError) as exc:
        graph.add_interface_item("INT", "Count", default_value=True)
    assert exc.value.code == "invalid_type"


# ── pure validation rules ────────────────────────────────────────────────────


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_float_rules_reject_non_finite_with_input_and_domain(value):
    with pytest.raises(ValidationError) as exc:
        validate_float("Radius", value, minimum=0.0, maximum=10.0)
    err = exc.value
    assert err.code == "non_finite"
    assert err.input == "Radius"
    assert err.expected == "finite number"
    assert "Radius" in err.message and "finite" in err.message
    assert err.to_dict()["input"] == "Radius"
    assert err.to_dict()["code"] == "non_finite"


@pytest.mark.parametrize("value", ["0.5", True, None, [1.0], {}])
def test_type_rules_reject_wrong_types_and_report_expected_type(value):
    with pytest.raises(ValidationError) as exc:
        validate_float("Radius", value)
    assert exc.value.code == "invalid_type"
    assert exc.value.input == "Radius"
    assert exc.value.expected == "finite number"

    with pytest.raises(ValidationError) as exc:
        validate_int("Columns", value)
    assert exc.value.code == "invalid_type"
    assert exc.value.input == "Columns"
    assert exc.value.expected == "integer"

    with pytest.raises(ValidationError) as exc:
        validate_bool("Enabled", value if value is not True else 1)
    assert exc.value.code == "invalid_type"
    assert exc.value.expected == "boolean"


def test_range_rules_report_domain_and_respect_exclusive_bounds():
    with pytest.raises(ValidationError) as exc:
        validate_float("Width", -0.1, minimum=0.0, maximum=2.0)
    err = exc.value
    assert err.code == "out_of_range"
    assert err.input == "Width"
    assert err.value == -0.1
    assert err.domain == {
        "minimum": 0.0,
        "maximum": 2.0,
        "exclusive_minimum": False,
        "exclusive_maximum": False,
    }
    assert "0.0" in err.message and "2.0" in err.message

    assert validate_float("Width", 0.0, minimum=0.0, maximum=2.0) == 0.0
    assert validate_float("Width", 2, minimum=0.0, maximum=2.0) == 2.0
    with pytest.raises(ValidationError) as exc:
        validate_float("Width", 0.0, minimum=0.0, exclusive_minimum=True)
    assert exc.value.code == "out_of_range"
    with pytest.raises(ValidationError) as exc:
        validate_float("Width", 2.0, maximum=2.0, exclusive_maximum=True)
    assert exc.value.code == "out_of_range"


def test_positive_integer_business_precondition_for_rows_and_columns():
    assert POSITIVE_INT.minimum == 1
    assert validate_positive_int("Columns", 1) == 1
    assert validate_positive_int("Rows", 4) == 4
    for bad in (-3, 0):
        with pytest.raises(ValidationError) as exc:
            validate_positive_int("Columns", bad)
        err = exc.value
        assert err.code == "out_of_range"
        assert err.input == "Columns"
        assert err.value == bad
        assert err.domain["minimum"] == 1
        assert "1" in err.message
    with pytest.raises(ValidationError) as exc:
        validate_positive_int("Columns", 2.5)
    assert exc.value.code == "invalid_type"
    assert exc.value.expected == "integer"
    with pytest.raises(ValidationError) as exc:
        validate_positive_int("Columns", True)
    assert exc.value.code == "invalid_type"


def test_enum_vector_string_and_bool_rules():
    choices = ("add", "subtract", "multiply", "divide", "sine")
    assert validate_enum("operation", "multiply", choices) == "multiply"
    with pytest.raises(ValidationError) as exc:
        validate_enum("operation", "power", choices)
    err = exc.value
    assert err.code == "invalid_enum"
    assert err.input == "operation"
    assert err.value == "power"
    assert err.domain == list(choices)
    assert "multiply" in err.message
    with pytest.raises(ValidationError) as exc:
        validate_enum("flag", True, (1, 2))
    assert exc.value.code == "invalid_enum"

    assert validate_vector("Offset", [1, 2, 3]) == (1.0, 2.0, 3.0)
    assert validate_vector("Offset", (0.5, -1.5, 2.0), length=3) == (0.5, -1.5, 2.0)
    with pytest.raises(ValidationError) as exc:
        validate_vector("Offset", (1.0, 2.0))
    assert exc.value.code == "invalid_type"
    assert exc.value.domain == {"length": 3}
    with pytest.raises(ValidationError) as exc:
        validate_vector("Offset", (1.0, float("inf"), 0.0))
    assert exc.value.code == "non_finite"
    assert exc.value.input == "Offset"
    with pytest.raises(ValidationError) as exc:
        validate_vector("Offset", "1,2,3")
    assert exc.value.code == "invalid_type"

    assert validate_string("Label", "ok") == "ok"
    with pytest.raises(ValidationError) as exc:
        validate_string("Label", "", non_empty=True)
    assert exc.value.code == "empty_string"
    assert exc.value.input == "Label"
    assert validate_bool("Enabled", False) is False
    assert validate_value("Rows", 2, FieldSpec.positive_integer()) == 2


def test_validate_fields_reports_missing_unknown_and_offending_input():
    specs = {
        "Columns": POSITIVE_INT,
        "Radius": FieldSpec.float(minimum=0.0, maximum=1.0),
        "Mode": FieldSpec.enum("grid", "ico"),
    }
    ok = validate_fields({"Columns": 2, "Radius": 0.5, "Mode": "grid"}, specs)
    assert ok == {"Columns": 2, "Radius": 0.5, "Mode": "grid"}

    with pytest.raises(ValidationError) as exc:
        validate_fields({"Radius": 0.5, "Mode": "grid"}, specs)
    assert exc.value.code == "missing_field"
    assert exc.value.input == "Columns"

    with pytest.raises(ValidationError) as exc:
        validate_fields({"Columns": 2, "Radius": 0.5, "Mode": "grid", "Extra": 1}, specs)
    assert exc.value.code == "unknown_field"
    assert exc.value.input == "Extra"

    with pytest.raises(ValidationError) as exc:
        validate_fields({"Columns": -1, "Radius": 0.5, "Mode": "grid"}, specs, prefix="writes[1].")
    assert exc.value.code == "out_of_range"
    assert exc.value.input == "writes[1].Columns"
    assert exc.value.domain["minimum"] == 1


# ── atomic batch writes ──────────────────────────────────────────────────────


def test_apply_writes_validates_all_before_mutating_graph():
    graph = Graph()
    rows = graph.add_interface_item("INT", "Rows", default_value=3, min_value=1)
    grid = grid_node(graph)
    before = graph.fingerprint()

    bad = [
        SetControlWrite("obj-a", rows, 4),
        SetNodePropWrite(grid, "operation", "MULTIPLY"),
        SetSocketDefaultWrite(grid, INPUT, "Socket_0", -2, spec=POSITIVE_INT),
    ]
    with pytest.raises(ValidationError) as exc:
        graph.apply_writes(bad)
    err = exc.value
    assert err.code == "out_of_range"
    assert err.input == "writes[2].Vertices X"
    assert err.domain["minimum"] == 1
    assert graph.fingerprint() == before
    assert graph.get_control("obj-a", rows, None) is None
    assert "operation" not in graph.node(grid).props
    assert graph.node(grid).input("Socket_0").default_value == 3

    with pytest.raises(ValidationError) as exc:
        graph.apply_writes([SetControlWrite("obj-a", rows, 4), SetControlWrite("obj-a", "Socket_99", 1)])
    assert exc.value.code == "unknown_interface_item"
    assert exc.value.input == "writes[1].identifier"
    assert graph.fingerprint() == before

    with pytest.raises(ValidationError) as exc:
        graph.apply_writes(["not-a-write"])
    assert exc.value.code == "invalid_write"
    assert exc.value.input == "writes[0].write"

    results = graph.apply_writes(
        [
            SetControlWrite("obj-a", rows, 4),
            SetNodePropWrite(grid, "operation", "MULTIPLY"),
            SetSocketDefaultWrite(grid, INPUT, "Socket_0", 5),
            RenameNodeWrite(grid, "Lattice"),
        ]
    )
    assert len(results) == 4
    assert graph.get_control("obj-a", rows) == 4
    assert graph.node(grid).props["operation"] == "MULTIPLY"
    assert graph.node(grid).input("Socket_0").default_value == 5
    assert graph.node(grid).name == "Lattice"
    assert graph.fingerprint() != before


# ── corrupted graph snapshots ────────────────────────────────────────────────


def _corrupt(mutator):
    snap = valid_snapshot()
    mutator(snap)
    return snap


CORRUPTIONS = [
    ("root", lambda s: None, "snapshot"),
    ("version", lambda s: s.__setitem__("version", 2), "snapshot.version"),
    ("version_bool", lambda s: s.__setitem__("version", True), "snapshot.version"),
    ("missing_nodes", lambda s: s.pop("nodes"), "snapshot.nodes"),
    ("nodes_type", lambda s: s.__setitem__("nodes", {}), "snapshot.nodes"),
    ("node_missing_handle", lambda s: s["nodes"][0].pop("handle"), "snapshot.nodes[0].handle"),
    ("node_duplicate_handle", lambda s: s["nodes"][1].__setitem__("handle", "n-grid"), "snapshot.nodes[1].handle"),
    ("node_empty_type", lambda s: s["nodes"][0].__setitem__("type", ""), "snapshot.nodes[0].type"),
    ("node_props_type", lambda s: s["nodes"][0].__setitem__("props", []), "snapshot.nodes[0].props"),
    ("node_props_non_finite", lambda s: s["nodes"][0]["props"].__setitem__("bad", float("nan")), "snapshot.nodes[0].props.bad"),
    (
        "socket_duplicate_id",
        lambda s: s["nodes"][0]["inputs"][1].__setitem__("id", "Socket_0"),
        "snapshot.nodes[0].inputs[1].id",
    ),
    (
        "socket_unknown_type",
        lambda s: s["nodes"][0]["inputs"][0].__setitem__("type", "NodeSocketBogus"),
        "snapshot.nodes[0].inputs[0].type",
    ),
    (
        "socket_default_type",
        lambda s: s["nodes"][0]["inputs"][0].__setitem__("default", "wide"),
        "snapshot.nodes[0].inputs[0].default",
    ),
    (
        "socket_default_non_finite",
        lambda s: s["nodes"][1]["inputs"][1].__setitem__("default", [0.0, float("inf"), 0.0]),
        "snapshot.nodes[1].inputs[1].default",
    ),
    (
        "link_missing_node",
        lambda s: s["links"][0].__setitem__("to_node", "ghost"),
        "snapshot.links[0].to_node",
    ),
    (
        "link_wrong_direction",
        lambda s: s["links"][0].__setitem__("from_socket", "Socket_0"),
        "snapshot.links[0].from_socket",
    ),
    (
        "link_type_mismatch",
        lambda s: s["links"][0].__setitem__("to_socket", "Offset"),
        "snapshot.links[0].to_socket",
    ),
    ("link_duplicate", lambda s: s["links"].append(dict(s["links"][0])), "snapshot.links[1]"),
    (
        "link_occupied",
        lambda s: s["links"].append({"from_node": "n-set", "from_socket": "Geometry", "to_node": "n-set", "to_socket": "Geometry"}),
        "snapshot.links[1].to_socket",
    ),
    (
        "interface_duplicate_id",
        lambda s: s["interface"].append(dict(s["interface"][0])),
        "snapshot.interface[1].identifier",
    ),
    (
        "interface_unknown_type",
        lambda s: s["interface"][0].__setitem__("item_type", "BOGUS"),
        "snapshot.interface[0].item_type",
    ),
    (
        "interface_range_order",
        lambda s: (s["interface"][0].__setitem__("min", 5.0), s["interface"][0].__setitem__("max", 1.0)),
        "snapshot.interface[0].max",
    ),
    (
        "interface_default_range",
        lambda s: s["interface"][0].__setitem__("default", 11.0),
        "snapshot.interface[0].default",
    ),
    (
        "control_missing_interface",
        lambda s: s["controls"]["obj-a"].__setitem__("Socket_9", 1.0),
        "snapshot.controls.obj-a.Socket_9",
    ),
    (
        "control_non_finite",
        lambda s: s["controls"]["obj-a"].__setitem__("Socket_0", float("nan")),
        "snapshot.controls.obj-a.Socket_0",
    ),
    (
        "control_out_of_range",
        lambda s: s["controls"]["obj-a"].__setitem__("Socket_0", 11.0),
        "snapshot.controls.obj-a.Socket_0",
    ),
    ("unknown_top_level_key", lambda s: s.__setitem__("extra", 1), "snapshot.extra"),
]


@pytest.mark.parametrize("name,mutator,path", CORRUPTIONS, ids=[row[0] for row in CORRUPTIONS])
def test_corrupted_graph_snapshots_are_rejected_with_structured_path(name, mutator, path):
    snap = valid_snapshot()
    if name == "root":
        snap = []
    else:
        mutator(snap)
    with pytest.raises(ValidationError) as exc:
        Graph.from_snapshot(snap)
    err = exc.value
    assert err.code == "corrupted_graph", (name, err.code, err.message)
    assert err.input.startswith(path), (name, path, err.input)
    assert err.message


def test_valid_snapshot_round_trips_with_stable_fingerprint_and_handles():
    original = Graph.from_snapshot(valid_snapshot())
    again = Graph.from_snapshot(original.to_snapshot())
    assert again.fingerprint() == original.fingerprint()
    assert again.node("n-grid").output("Mesh").handle == socket_handle("n-grid", OUTPUT, "Mesh")
    assert again.get_control("obj-a", "Socket_0") == 0.75
    assert again.interface_item("Socket_0").default_value == 0.5
    assert [link.handle for link in again.links()] == ["n-grid:Mesh->n-set:Geometry"]
