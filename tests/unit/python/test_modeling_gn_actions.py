"""Pure GN action semantics: validation, bounded receipts, native error mapping and facade.

No bpy dependency: importing actions or the gn domain and validating inputs must never
import Blender modules or touch scene state. Real evaluated behavior lives in the
Blender fixture tests/integration/blender/modeling/gn_actions.py.
"""

import copy
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from dsh_blender_runtime.modeling import gn as gn_domain, resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import actions, catalog  # noqa: E402


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def valid_inputs():
    obj = ref("object", 1)
    tree = ref("node_tree", 2)
    return {
        "modeling_gn_catalog": {"query": "Grid"},
        "modeling_gn_inspect": {"target": tree, "node": "n1"},
        "modeling_gn_sample": {"target": obj, "tree": tree},
        "modeling_gn_create": {"target": obj, "name": "Study"},
        "modeling_gn_add": {"target": tree, "node_type": "GeometryNodeMeshGrid"},
        "modeling_gn_property": {"target": tree, "node": "n1", "property": "operation", "choice": "ADD"},
        "modeling_gn_default": {"target": tree, "node": "n1", "socket": "Value", "value": -0.5},
        "modeling_gn_connect": {"target": tree, "source": "n1:output:Mesh", "destination": "n2:input:Geometry"},
        "modeling_gn_expose": {
            "target": tree,
            "name": "Height",
            "socket_type": "NodeSocketFloat",
            "direction": "INPUT",
            "minimum": -1,
            "maximum": 2,
        },
        "modeling_gn_attach": {"target": obj, "tree": tree},
        "modeling_gn_value": {"target": obj, "tree": tree, "identifier": "c1", "value": -0.25},
    }


def assert_failure_shape(result, code):
    assert result["ok"] is False
    assert result["committed"] is False and result["complete"] is False
    assert result["affected"] == [] and result["persistence"] is None
    assert result["observations"] == [] and result["artifacts"] == []
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["scene_changed"] is False
    assert result["failure"]["recovery"] == "rejected_before_write"
    assert isinstance(result["gn"], dict) and isinstance(result["gn"].get("error"), dict)
    json.dumps(result, allow_nan=False)


def expect_validation_error(op, value, expected="invalid_params"):
    with pytest.raises(resources.ModelingError) as exc:
        actions.validate(op, value)
    error = exc.value
    assert error.code == expected, (op, value, error.code, error.details)
    json.dumps(error.message)
    json.dumps(error.details, allow_nan=False)
    return error


class _FakeResolved:
    def __init__(self, ref_value, block=None):
        self.ref = dict(ref_value)
        self.block = block if block is not None else object()
        self.owner = None
        self.record = dict(ref_value)


def _fake_user(object_id, modifier_id, *, name="Obj", modifier_revision=1):
    return {
        "object": object(),
        "object_id": object_id,
        "object_name": name,
        "object_ref": resources.make_ref(object_id, "object", 1, 0),
        "modifier": object(),
        "modifier_ref": resources.make_ref(modifier_id, "modifier", modifier_revision, 0),
        "modifier_name": "GeometryNodes",
        "modifier_uid": "7",
        "controls": {},
    }


def _fake_catalog(count=20):
    records = []
    for index in range(count):
        node_id = "GeometryNodeMeshGrid" if index == 0 else "GeometryNodeFake%02d" % index
        label = "Grid" if index == 0 else "Fake %02d" % index
        keywords = ("grid", "mesh", "lattice") if index == 0 else ("fake", "synthetic")
        records.append(
            catalog.NodeRecord(
                id=node_id,
                label=label,
                description=("grid mesh generator " if index == 0 else "fake node ") + ("x" * 400),
                category="geometry",
                keywords=keywords,
                properties={"operation": tuple("OP%02d" % item for item in range(30))},
                inputs=(),
                outputs=(),
            )
        )
    runtime = {
        "blender_version": "4.2.23",
        "version_cycle": "release",
        "build_hash": "abc",
        "version_identity": "4.2.23|release|abc",
    }
    return catalog.build_catalog(runtime, records)


def test_actions_and_domain_facade_import_without_bpy():
    bpy_before = sys.modules.get("bpy")
    script = "\n".join(
        [
            "import sys",
            "sys.path.insert(0, %r)" % str(PY_ROOT),
            "from dsh_blender_runtime.modeling import gn",
            "from dsh_blender_runtime.modeling.gn import actions",
            "assert 'bpy' not in sys.modules",
            "assert gn.PRIVATE_DOMAIN == 'modeling.gn'",
            "assert gn.READ_ACTIONS == actions.READ_ACTIONS",
            "assert gn.WRITE_ACTIONS == actions.WRITE_ACTIONS",
            "assert gn.ACTION_NAMES == actions.ACTION_NAMES",
            "assert gn.validate('modeling_gn_catalog', {}) == {}",
            "print('ok')",
        ]
    )
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "ok"
    assert actions.READ_ACTIONS == (
        "modeling_gn_catalog",
        "modeling_gn_inspect",
        "modeling_gn_sample",
    )
    assert actions.WRITE_ACTIONS == (
        "modeling_gn_create",
        "modeling_gn_add",
        "modeling_gn_property",
        "modeling_gn_default",
        "modeling_gn_connect",
        "modeling_gn_expose",
        "modeling_gn_attach",
        "modeling_gn_value",
    )
    assert actions.ACTION_NAMES == actions.READ_ACTIONS + actions.WRITE_ACTIONS
    assert set(actions.SHARED_WRITE_ACTIONS) == {
        "modeling_gn_add",
        "modeling_gn_property",
        "modeling_gn_default",
        "modeling_gn_connect",
        "modeling_gn_expose",
    }
    assert sys.modules.get("bpy") is bpy_before


def test_validate_accepts_declared_shapes_without_mutating_input():
    for op, value in valid_inputs().items():
        original = copy.deepcopy(value)
        params = actions.validate(op, value)
        assert value == original
        assert params == value, (op, params, value)
        assert params is not value
    assert actions.validate("modeling_gn_catalog", {}) == {}
    tree = ref("node_tree", 1)
    obj = ref("object", 1)
    assert actions.validate("modeling_gn_inspect", {"target": tree}) == {"target": tree}
    assert actions.validate("modeling_gn_create", {"target": obj, "name": "Graph"})["name"] == "Graph"
    shared = actions.validate(
        "modeling_gn_add", {"target": tree, "node_type": "GeometryNodeMeshGrid", "shared": True}
    )
    assert shared["shared"] is True
    geometry = actions.validate(
        "modeling_gn_expose",
        {"target": tree, "name": "Geometry", "socket_type": "NodeSocketGeometry", "direction": "OUTPUT"},
    )
    assert geometry["socket_type"] == "NodeSocketGeometry" and "default_value" not in geometry
    integer = actions.validate(
        "modeling_gn_expose",
        {
            "target": tree,
            "name": "Columns",
            "socket_type": "NodeSocketInt",
            "direction": "INPUT",
            "default_value": 4,
            "minimum": 1,
            "maximum": 16,
        },
    )
    assert integer["default_value"] == 4 and isinstance(integer["default_value"], int)


def test_validate_never_resolves_or_touches_graph_runtime(monkeypatch):
    bpy_before = sys.modules.get("bpy")

    def forbidden(*args, **kwargs):
        raise AssertionError("validate must not touch runtime state")

    for module, name in (
        (actions.resources, "resolve"),
        (actions.resources, "_scene"),
        (actions.graph, "users_of_tree"),
        (actions.graph, "tree_fingerprint"),
        (actions.catalog, "get_catalog"),
        (actions.observe, "observe"),
    ):
        monkeypatch.setattr(module, name, forbidden)
    for op, value in valid_inputs().items():
        assert actions.validate(op, value) == value
    assert actions.validate("modeling_gn_catalog", {}) == {}
    assert sys.modules.get("bpy") is bpy_before


@pytest.mark.parametrize(
    "op,value",
    [
        ("modeling_gn_unknown", {}),
        ("modeling_gn_", {}),
        ("not-an-action", {}),
        (123, {}),
        (None, {}),
    ],
)
def test_validate_rejects_unknown_actions(op, value):
    expect_validation_error(op, value, "unsupported")


def test_validate_rejects_non_object_values_for_every_action():
    for op in actions.ACTION_NAMES:
        for bad in (None, [], "text", 3, True):
            expect_validation_error(op, bad)


REQUIRED_FIELDS = {
    "modeling_gn_catalog": (),
    "modeling_gn_inspect": ("target",),
    "modeling_gn_sample": ("target", "tree"),
    "modeling_gn_create": ("target",),
    "modeling_gn_add": ("target", "node_type"),
    "modeling_gn_property": ("target", "node", "property", "choice"),
    "modeling_gn_default": ("target", "node", "socket", "value"),
    "modeling_gn_connect": ("target", "source", "destination"),
    "modeling_gn_expose": ("target", "name", "socket_type", "direction"),
    "modeling_gn_attach": ("target", "tree"),
    "modeling_gn_value": ("target", "tree", "identifier", "value"),
}


def test_validate_rejects_missing_and_extra_fields_for_every_action():
    inputs = valid_inputs()
    for op, value in inputs.items():
        for key in REQUIRED_FIELDS[op]:
            trimmed = {name: item for name, item in value.items() if name != key}
            error = expect_validation_error(op, trimmed)
            assert key in error.details.get("missing", []), (op, key, error.details)
        for key in set(value) - set(REQUIRED_FIELDS[op]):
            without_optional = {name: item for name, item in value.items() if name != key}
            assert actions.validate(op, without_optional) is not None
        for extra_key, extra_value in (
            ("persistence", "keep_live"),
            ("role", "main"),
            ("caller", {"id": "main"}),
            ("scope", "exclusive"),
            ("write_scope", "exclusive"),
            ("authorized", True),
            ("version", 1),
        ):
            error = expect_validation_error(op, dict(value, **{extra_key: extra_value}))
            assert extra_key in error.details.get("extra", []), (op, extra_key, error.details)
    expect_validation_error("modeling_gn_create", {"name": "NoTarget"})


def test_validate_enforces_resource_reference_shape_and_declared_kind():
    obj = ref("object", 1)
    tree = ref("node_tree", 1)
    mismatches = [
        ("modeling_gn_inspect", {"target": obj}),
        ("modeling_gn_sample", {"target": tree, "tree": tree}),
        ("modeling_gn_sample", {"target": obj, "tree": obj}),
        ("modeling_gn_create", {"target": tree}),
        ("modeling_gn_add", {"target": obj, "node_type": "GeometryNodeMeshGrid"}),
        ("modeling_gn_property", {"target": obj, "node": "n1", "property": "operation", "choice": "ADD"}),
        ("modeling_gn_default", {"target": obj, "node": "n1", "socket": "Value", "value": 1}),
        ("modeling_gn_connect", {"target": obj, "source": "a", "destination": "b"}),
        (
            "modeling_gn_expose",
            {"target": obj, "name": "Geometry", "socket_type": "NodeSocketGeometry", "direction": "OUTPUT"},
        ),
        ("modeling_gn_attach", {"target": tree, "tree": tree}),
        ("modeling_gn_attach", {"target": obj, "tree": obj}),
        ("modeling_gn_value", {"target": tree, "tree": tree, "identifier": "c1", "value": 1}),
        ("modeling_gn_value", {"target": obj, "tree": obj, "identifier": "c1", "value": 1}),
    ]
    for op, value in mismatches:
        error = expect_validation_error(op, value)
        assert error.details.get("expected") in ("object", "node_tree"), (op, error.details)
    bad_refs = [
        "not-a-ref",
        ["x"],
        {"id": "bad", "kind": "node_tree", "revision": 1, "generation": 0},
        {"id": resources.new_resource_id().upper(), "kind": "node_tree", "revision": 1, "generation": 0},
        {"id": resources.new_resource_id(), "kind": "unknown", "revision": 1, "generation": 0},
        {"id": resources.new_resource_id(), "kind": "node_tree", "revision": 0, "generation": 0},
        {"id": resources.new_resource_id(), "kind": "node_tree", "revision": True, "generation": 0},
        {"id": resources.new_resource_id(), "kind": "node_tree", "revision": 1, "generation": -1},
        {"id": resources.new_resource_id(), "kind": "node_tree", "revision": 1},
        {"id": resources.new_resource_id(), "kind": "node_tree", "revision": 1, "generation": 0, "name": "x"},
    ]
    for bad in bad_refs:
        expect_validation_error("modeling_gn_inspect", {"target": bad})
        expect_validation_error("modeling_gn_create", {"target": bad})


def test_validate_enforces_text_bool_number_and_enum_kinds():
    obj = ref("object", 1)
    tree = ref("node_tree", 1)
    text_cases = [
        ("modeling_gn_catalog", {"query": ""}),
        ("modeling_gn_catalog", {"query": "   "}),
        ("modeling_gn_catalog", {"query": 5}),
        ("modeling_gn_catalog", {"query": None}),
        ("modeling_gn_inspect", {"target": tree, "node": ""}),
        ("modeling_gn_inspect", {"target": tree, "node": 5}),
        ("modeling_gn_create", {"target": obj, "name": ""}),
        ("modeling_gn_create", {"target": obj, "name": 5}),
        ("modeling_gn_add", {"target": tree, "node_type": ""}),
        ("modeling_gn_add", {"target": tree, "node_type": 5}),
        ("modeling_gn_property", {"target": tree, "node": "", "property": "operation", "choice": "ADD"}),
        ("modeling_gn_property", {"target": tree, "node": "n1", "property": " ", "choice": "ADD"}),
        ("modeling_gn_property", {"target": tree, "node": "n1", "property": "operation", "choice": ""}),
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "", "value": 1}),
        ("modeling_gn_connect", {"target": tree, "source": "", "destination": "b"}),
        ("modeling_gn_connect", {"target": tree, "source": "a", "destination": 2}),
        ("modeling_gn_value", {"target": obj, "tree": tree, "identifier": "", "value": 1}),
        ("modeling_gn_expose", {"target": tree, "name": "", "socket_type": "NodeSocketFloat", "direction": "INPUT"}),
    ]
    for op, value in text_cases:
        error = expect_validation_error(op, value)
        assert error.details.get("input") == "input" or error.details.get("input") in (
            "query",
            "node",
            "name",
            "node_type",
            "property",
            "choice",
            "socket",
            "source",
            "destination",
            "identifier",
        ), (op, error.details)
    for bad in ("true", 1, None):
        expect_validation_error(
            "modeling_gn_add", {"target": tree, "node_type": "GeometryNodeMeshGrid", "shared": bad}
        )
    number_cases = [
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "Value", "value": "1"}),
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "Value", "value": True}),
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "Value", "value": None}),
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "Value", "value": float("nan")}),
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "Value", "value": float("inf")}),
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "Value", "value": float("-inf")}),
        ("modeling_gn_default", {"target": tree, "node": "n1", "socket": "Value", "value": [1]}),
        ("modeling_gn_value", {"target": obj, "tree": tree, "identifier": "c1", "value": "2"}),
        ("modeling_gn_value", {"target": obj, "tree": tree, "identifier": "c1", "value": float("nan")}),
        (
            "modeling_gn_expose",
            {
                "target": tree,
                "name": "Height",
                "socket_type": "NodeSocketFloat",
                "direction": "INPUT",
                "default_value": "0",
            },
        ),
        (
            "modeling_gn_expose",
            {
                "target": tree,
                "name": "Height",
                "socket_type": "NodeSocketFloat",
                "direction": "INPUT",
                "minimum": True,
            },
        ),
        (
            "modeling_gn_expose",
            {
                "target": tree,
                "name": "Height",
                "socket_type": "NodeSocketFloat",
                "direction": "INPUT",
                "maximum": float("inf"),
            },
        ),
    ]
    for op, value in number_cases:
        error = expect_validation_error(op, value)
        assert error.details.get("expected") == "finite number", (op, error.details)
    for socket_type in ("RNA", "NodeSocketVector", "NodeSocketBool", "NodeSocketString", "NodeSocketObject", 5):
        error = expect_validation_error(
            "modeling_gn_expose",
            {"target": tree, "name": "X", "socket_type": socket_type, "direction": "INPUT"},
        )
        assert error.details.get("input") == "socket_type"
        assert error.details.get("domain") == ["NodeSocketInt", "NodeSocketFloat", "NodeSocketGeometry"]
    for direction in ("BOTH", "input", "output", 1):
        error = expect_validation_error(
            "modeling_gn_expose",
            {"target": tree, "name": "X", "socket_type": "NodeSocketFloat", "direction": direction},
        )
        assert error.details.get("input") == "direction"
        assert error.details.get("domain") == ["INPUT", "OUTPUT"]
    geometry_input = expect_validation_error(
        "modeling_gn_expose",
        {"target": tree, "name": "Geometry", "socket_type": "NodeSocketGeometry", "direction": "INPUT"},
    )
    assert geometry_input.details.get("reason") == "unsupported_control_type"
    for key, value in (("default_value", 1), ("minimum", 0), ("maximum", 2)):
        geometry_value = expect_validation_error(
            "modeling_gn_expose",
            {
                "target": tree,
                "name": "Geometry",
                "socket_type": "NodeSocketGeometry",
                "direction": "OUTPUT",
                key: value,
            },
        )
        assert geometry_value.details.get("reason") == "unsupported_default"
        assert geometry_value.details.get("input") == key


def test_wrong_effect_and_bad_input_fail_closed_before_touching_bpy():
    script = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PY_ROOT),
            "from dsh_blender_runtime.modeling import resources",
            "from dsh_blender_runtime.modeling.gn import actions",
            "tree = resources.make_ref(resources.new_resource_id(), 'node_tree', 1, 0)",
            "r1 = actions.execute_read('modeling_gn_add', {'target': tree, 'node_type': 'GeometryNodeMeshGrid'})",
            "r2 = actions.apply_write('modeling_gn_catalog', {})",
            "r3 = actions.execute_read('modeling_gn_inspect', {'target': 'nope'})",
            "r4 = actions.apply_write('modeling_gn_default', {'target': tree, 'node': 'n1', 'socket': 'Value', 'value': float('nan')})",
            "assert 'bpy' not in sys.modules",
            "print(json.dumps({'tree': tree, 'r1': r1, 'r2': r2, 'r3': r3, 'r4': r4}))",
        ]
    )
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    payload = json.loads(done.stdout.strip().splitlines()[-1])
    tree = payload["tree"]
    assert_failure_shape(payload["r1"], "invalid_params")
    assert payload["r1"]["targets"] == [tree]
    assert_failure_shape(payload["r2"], "invalid_params")
    assert payload["r2"]["targets"] == []
    assert_failure_shape(payload["r3"], "invalid_params")
    assert payload["r3"]["targets"] == []
    assert_failure_shape(payload["r4"], "invalid_params")
    assert payload["r4"]["targets"] == [tree]
    assert payload["r4"]["gn"]["error"]["input"] == "value"
    assert payload["r4"]["failure"]["scene_changed"] is False
    assert payload["r4"]["failure"]["recovery"] == "rejected_before_write"


def test_unknown_action_failure_reports_unsupported():
    result = actions.apply_write("modeling_gn_nope", {})
    assert_failure_shape(result, "unsupported")
    assert result["gn"]["error"]["input"] == "op"


def test_catalog_read_is_bounded_honest_and_strict_json(monkeypatch):
    bpy_before = sys.modules.get("bpy")
    monkeypatch.setattr(actions.catalog, "get_catalog", lambda *args, **kwargs: _fake_catalog(20))
    listing = actions.execute_read("modeling_gn_catalog", {})
    assert listing["ok"] is True and listing["complete"] is True and listing["committed"] is False
    assert listing["targets"] == [] and listing["affected"] == []
    assert listing["persistence"] is None and listing["failure"] is None
    assert listing["observations"] == [] and listing["artifacts"] == []
    assert listing["gn"]["catalog"]["creatable"] == 20 and listing["gn"]["catalog"]["available"] is True
    search = listing["gn"]["search"]
    assert search["query"] is None and search["total"] == 20
    assert search["returned"] == actions.CATALOG_LIMIT and search["truncated"] is True
    assert search["limit"] == actions.CATALOG_LIMIT
    for hit in search["hits"]:
        assert len(hit["description"]) <= actions.CATALOG_DESCRIPTION_CHARS
    json.dumps(listing, allow_nan=False)

    found = actions.execute_read("modeling_gn_catalog", {"query": "grid"})
    hits = found["gn"]["search"]["hits"]
    assert [hit["id"] for hit in hits] == ["GeometryNodeMeshGrid"]
    assert found["gn"]["search"]["truncated"] is False and found["gn"]["search"]["total"] == 1
    assert hits[0]["label"] == "Grid" and hits[0]["category"] == "geometry"
    assert len(hits[0]["properties"]["operation"]) == actions.MAX_PROP_CHOICES
    assert len(hits[0].get("keywords", [])) <= actions.MAX_KEYWORDS
    json.dumps(found, allow_nan=False)

    many = actions.execute_read("modeling_gn_catalog", {"query": "fake"})
    assert many["gn"]["search"]["total"] == 19 and many["gn"]["search"]["returned"] == actions.CATALOG_LIMIT
    assert many["gn"]["search"]["truncated"] is True

    empty = actions.execute_read("modeling_gn_catalog", {"query": "nothing-matches-this"})
    assert empty["ok"] is True and empty["complete"] is True
    assert empty["gn"]["search"]["hits"] == [] and empty["gn"]["search"]["total"] == 0
    assert empty["gn"]["search"]["truncated"] is False

    monkeypatch.setattr(
        actions.catalog,
        "get_catalog",
        lambda *args, **kwargs: catalog.degraded_catalog("bpy unavailable: ImportError"),
    )
    degraded = actions.execute_read("modeling_gn_catalog", {})
    assert degraded["ok"] is True and degraded["complete"] is True
    assert degraded["gn"]["catalog"]["available"] is False
    assert degraded["gn"]["catalog"]["degraded"] is True
    assert "bpy unavailable" in degraded["gn"]["catalog"]["reason"]
    assert degraded["gn"]["search"]["hits"] == [] and degraded["gn"]["search"]["total"] == 0
    degraded_query = actions.execute_read("modeling_gn_catalog", {"query": "grid"})
    assert degraded_query["ok"] is True and degraded_query["gn"]["search"]["hits"] == []
    json.dumps(degraded, allow_nan=False)
    assert sys.modules.get("bpy") is bpy_before


def test_graph_state_properties_are_discoverable_and_require_unambiguous_selectors(monkeypatch):
    monkeypatch.setattr(actions.catalog, "get_catalog", lambda: _fake_catalog())
    edits = actions.execute_read("modeling_gn_catalog", {})["gn"]["edits"]
    assert edits == {
        "op": "modeling_gn_property",
        "inspect": "modeling_gn_inspect",
        "properties": [
            {"property": "node_state", "choice": "REMOVED"},
            {"property_from": "inputs.handle", "choice": "DISCONNECTED"},
        ],
    }
    target = ref("node_tree")
    args = {"target": target, "node": "n1", "property": "n1:input:Value_001", "choice": "DISCONNECTED"}
    assert actions.validate(edits["op"], args) == args
    remove = {**args, "property": "node_state", "choice": "REMOVED"}
    assert actions.validate(edits["op"], remove) == remove
    for change in (
        {"property": "n2:input:Value_001"}, {"property": "n1:output:Value"}, {"property": "n1:input:"},
        {"property": "Value"}, {"property": "node_state"}, {"choice": "REMOVED"},
        {"source": "n2:output:Value"}, {"shared": 1},
    ):
        expect_validation_error(edits["op"], {**args, **change})
    for change in ({"choice": "DISCONNECTED"}, {"node": "n1:input:Value"}, {"property": "operation"}):
        expect_validation_error(edits["op"], {**remove, **change})


def test_binding_pages_recover_every_changed_interface_once():
    from dsh_blender_runtime.modeling.gn import action_inputs, action_results, graph

    entries = {}
    for index in range(2 * action_inputs.MAX_INTERFACES + 1):
        key = f"Socket_{index}"
        entries[key] = {"bpy_id": key, "in_out": "INPUT", "key": key, "binding": resources.new_resource_id()}
    registry = {"interfaces": entries, "binding_changes": list(entries)}
    tree = {graph.GN_NAMESPACE: json.dumps(registry)}
    cursor, seen = None, {}
    while True:
        page, cursor = action_results._binding_page(tree, cursor and cursor["node"], changed_only=not seen)
        assert 0 < len(page) <= action_inputs.MAX_INTERFACES
        assert not (seen.keys() & page.keys())
        assert all(row["binding_changed"] for row in page.values())
        seen.update(page)
        if cursor is None:
            break
        assert cursor["op"] == actions.MODELING_GN_INSPECT
    assert {key: item["identifier"] for key, item in seen.items()} == graph.control_bindings(tree)
    assert all(key == item["bpy_identifier"] for key, item in seen.items())


def test_graph_state_write_plan_cannot_be_reused_for_another_selection():
    from dsh_blender_runtime.modeling import writesets
    from dsh_blender_runtime.modeling.gn import guard

    op = actions.MODELING_GN_PROPERTY
    args = {"target": ref("node_tree"), "node": "n1", "property": "n1:input:Value_001", "choice": "DISCONNECTED"}
    plan = writesets.derive_write_plan(op, args)
    assert guard._plan_matches(op, args, plan)
    for change in (
        {"property": "n1:input:Value"}, {"property": "node_state", "choice": "REMOVED"},
        {"node": "n2", "property": "n2:input:Value_001"}, {"shared": True},
    ):
        assert not guard._plan_matches(op, {**args, **change}, plan)


def test_shared_tree_write_requires_explicit_shared_and_returns_unified_receipt(monkeypatch):
    old_tree = ref("node_tree", 4)
    new_tree = resources.make_ref(old_tree["id"], "node_tree", 5, old_tree["generation"])
    users = [
        _fake_user(resources.new_resource_id(), resources.new_resource_id(), name="A"),
        _fake_user(resources.new_resource_id(), resources.new_resource_id(), name="B"),
    ]
    calls = []

    def fake_add(graph_or_tree, node_type, *, scene=None):
        calls.append((dict(graph_or_tree), node_type))
        return {
            "handle": "n1",
            "type": node_type,
            "name": "Grid",
            "label": "Grid",
            "tree_ref": dict(new_tree),
            "receipt": {"target": dict(new_tree)},
            "sockets": {
                "handle": "n1",
                "type": node_type,
                "name": "Grid",
                "label": "Grid",
                "props": {},
                "inputs": [
                    {
                        "handle": "n1:input:Size X",
                        "id": "Size X",
                        "name": "Size X",
                        "type": "NodeSocketFloat",
                        "kind": "VALUE",
                        "direction": "input",
                    }
                ],
                "outputs": [
                    {
                        "handle": "n1:output:Mesh",
                        "id": "Mesh",
                        "name": "Mesh",
                        "type": "NodeSocketGeometry",
                        "kind": "GEOMETRY",
                        "direction": "output",
                    }
                ],
            },
        }

    monkeypatch.setattr(actions.resources, "_scene", lambda scene=None: scene if scene is not None else object())
    monkeypatch.setattr(actions, "_resolve_ref", lambda ref_value, scene: _FakeResolved(ref_value))
    monkeypatch.setattr(actions.graph, "users_of_tree", lambda tree, scene: list(users))
    monkeypatch.setattr(actions, "_probe_state", lambda op, params, scene: "same")
    monkeypatch.setattr(actions, "_observe_objects", lambda refs, scene: ([], []))
    monkeypatch.setattr(actions.edit_nodes, "add_node", fake_add)

    value = {"target": old_tree, "node_type": "GeometryNodeMeshGrid"}
    rejected = actions.apply_write("modeling_gn_add", value)
    assert_failure_shape(rejected, "scope_forbidden")
    assert rejected["targets"] == [old_tree]
    assert rejected["gn"]["error"]["reason"] == "shared_scope_required"
    assert rejected["gn"]["error"]["operation"] == "add_node"
    assert set(rejected["gn"]["error"]["users"]) == {"A", "B"}
    assert calls == []

    accepted = actions.apply_write("modeling_gn_add", dict(value, shared=True))
    assert accepted["ok"] is True and accepted["committed"] is True and accepted["complete"] is True
    assert accepted["failure"] is None and accepted["persistence"] is None
    assert accepted["targets"] == [old_tree]
    assert accepted["affected"] == [new_tree]
    assert accepted["affected"][0]["id"] == old_tree["id"]
    assert accepted["affected"][0]["revision"] > old_tree["revision"]
    assert calls == [(old_tree, "GeometryNodeMeshGrid")]
    node = accepted["gn"]["node"]
    assert node["handle"] == "n1" and node["type"] == "GeometryNodeMeshGrid"
    assert node["inputs"][0]["handle"] == "n1:input:Size X"
    assert node["outputs"][0]["handle"] == "n1:output:Mesh"
    assert accepted["observations"] == [] and accepted["artifacts"] == []
    json.dumps(accepted, allow_nan=False)


def test_native_declared_error_codes_survive_and_bounded_error_details(monkeypatch):
    tree = ref("node_tree", 3)
    fake_node = SimpleNamespace(
        inputs=[
            SimpleNamespace(identifier="Size X", name="Size X"),
            SimpleNamespace(identifier="Vertices X", name="Vertices X"),
        ]
    )
    monkeypatch.setattr(actions.resources, "_scene", lambda scene=None: scene if scene is not None else object())
    monkeypatch.setattr(actions, "_resolve_ref", lambda ref_value, scene: _FakeResolved(ref_value))
    monkeypatch.setattr(actions.graph, "users_of_tree", lambda tree_block, scene: [])
    monkeypatch.setattr(actions.graph, "_find_node", lambda tree_block, handle: fake_node)
    monkeypatch.setattr(actions, "_probe_state", lambda op, params, scene: "same")
    monkeypatch.setattr(actions, "_observe_objects", lambda refs, scene: ([], []))

    def raise_error(code, message, details):
        def inner(*args, **kwargs):
            raise resources.ModelingError(code, message, details)

        return inner

    monkeypatch.setattr(
        actions.edit_controls,
        "set_socket_default",
        raise_error(
            "input_is_linked",
            "input socket 'Size X' (Size X) is linked",
            {"reason": "input_is_linked", "input": "Size X", "handle": "n1:input:Size X"},
        ),
    )
    linked = actions.apply_write(
        "modeling_gn_default", {"target": tree, "node": "n1", "socket": "Size X", "value": 1.0}
    )
    assert_failure_shape(linked, "input_is_linked")
    assert linked["targets"] == [tree]
    assert linked["gn"]["error"]["reason"] == "input_is_linked"
    assert linked["gn"]["error"]["input"] == "Size X"
    assert linked["gn"]["error"]["handle"] == "n1:input:Size X"

    monkeypatch.setattr(
        actions.edit_controls,
        "set_socket_default",
        raise_error(
            "out_of_range",
            "Vertices X=-3 is out of range; legal domain: >= 1",
            {
                "input": "Vertices X",
                "value": -3,
                "expected": ">= 1",
                "domain": {"minimum": 1, "maximum": None},
            },
        ),
    )
    ranged = actions.apply_write(
        "modeling_gn_default",
        {"target": tree, "node": "n1", "socket": "Vertices X", "value": -3},
    )
    assert_failure_shape(ranged, "out_of_range")
    assert ranged["gn"]["error"]["input"] == "Vertices X"
    assert ranged["gn"]["error"]["domain"]["minimum"] == 1
    assert ranged["gn"]["error"]["value"] == -3

    monkeypatch.setattr(
        actions.edit_controls,
        "set_socket_default",
        raise_error(
            "invalid_type",
            "Vertices X must be an integer, got float",
            {"input": "Vertices X", "expected": "integer"},
        ),
    )
    mapped = actions.apply_write(
        "modeling_gn_default",
        {"target": tree, "node": "n1", "socket": "Vertices X", "value": 1.5},
    )
    assert_failure_shape(mapped, "invalid_params")
    assert mapped["gn"]["error"]["native"] == "invalid_type"
    assert mapped["gn"]["error"]["input"] == "Vertices X"

    probes = iter(["before", "after"])
    monkeypatch.setattr(actions, "_probe_state", lambda op, params, scene: next(probes))
    changed = actions.apply_write(
        "modeling_gn_default",
        {"target": tree, "node": "n1", "socket": "Vertices X", "value": 1},
    )
    assert changed["ok"] is False and changed["committed"] is False
    assert changed["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": "unknown",
        "recovery": "needs_recovery",
    }
    assert changed["gn"]["error"]["code"] == "modeling_recovery_required"
    assert changed["gn"]["error"]["native"] == "invalid_type"
    json.dumps(changed, allow_nan=False)


def test_clean_json_drops_raw_objects_and_non_finite_numbers():
    cleaned = actions.clean_json(
        {
            "ok": True,
            "nan": float("nan"),
            "inf": float("inf"),
            "tuple": (1, 2.5),
            "raw": object(),
            "nested": {"text": "y" * 900, "items": list(range(5))},
            "flag": False,
            "none": None,
        }
    )
    assert cleaned["nan"] is None and cleaned["inf"] is None
    assert cleaned["tuple"] == [1, 2.5]
    assert cleaned["raw"] is None
    assert cleaned["flag"] is False and cleaned["none"] is None
    assert len(cleaned["nested"]["text"]) == actions.MAX_TEXT
    json.dumps(cleaned, allow_nan=False)


def test_domain_facade_delegates_without_eager_imports():
    bpy_before = sys.modules.get("bpy")
    assert gn_domain.PRIVATE_DOMAIN == "modeling.gn"
    assert gn_domain.READ_ACTIONS == actions.READ_ACTIONS
    assert gn_domain.WRITE_ACTIONS == actions.WRITE_ACTIONS
    assert gn_domain.ACTION_NAMES == actions.ACTION_NAMES
    assert set(gn_domain.SHARED_WRITE_ACTIONS) == set(actions.SHARED_WRITE_ACTIONS)
    assert gn_domain.actions is actions
    assert gn_domain.validate("modeling_gn_catalog", {}) == {}
    assert gn_domain.is_gn_action("modeling_gn_add") is True
    assert gn_domain.is_gn_action("modeling_bevel_add") is False
    assert gn_domain.is_read_action("modeling_gn_catalog") is True
    assert gn_domain.is_read_action("modeling_gn_add") is False
    assert gn_domain.is_write_action("modeling_gn_add") is True
    assert gn_domain.is_write_action("modeling_gn_sample") is False
    failed = gn_domain.apply_write("modeling_gn_catalog", {})
    assert failed["ok"] is False and failed["failure"]["code"] == "invalid_params"
    assert sys.modules.get("bpy") is bpy_before
