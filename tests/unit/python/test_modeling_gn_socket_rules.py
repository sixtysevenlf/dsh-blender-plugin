"""Pure GN node/socket addressing rules for incremental editing (no bpy).

Socket facts are plain mappings with handle, id, name, direction and kind. Addressing
must prefer persistent handles/ids over display names; duplicate display names are
ambiguous and never guessed.
"""

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from dsh_blender_runtime.modeling.gn import edit_nodes  # noqa: E402,E501
from dsh_blender_runtime.modeling.gn.validation import FieldSpec, ValidationError  # noqa: E402

MATH_SOCKETS = (
    {"handle": "n1:input:Value", "id": "Value", "name": "Value", "direction": "input", "index": 0, "kind": "VALUE"},
    {"handle": "n1:input:Value_001", "id": "Value_001", "name": "Value", "direction": "input", "index": 1, "kind": "VALUE"},
    {"handle": "n1:output:Value", "id": "Value", "name": "Value", "direction": "output", "index": 0, "kind": "VALUE"},
)


def test_edit_nodes_imports_without_bpy_in_clean_interpreter():
    script = (
        "import sys\n"
        f"sys.path.insert(0, {str(PY_ROOT)!r})\n"
        "import dsh_blender_runtime.modeling.gn.edit_nodes as edit_nodes\n"
        "assert 'bpy' not in sys.modules\n"
        "assert edit_nodes.spec_for_kind('INT').kind == 'int'\n"
        "print('ok')\n"
    )
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "ok"


def test_socket_address_round_trip_and_distinct_duplicate_names():
    first = edit_nodes.socket_address("n1", "input", "Value")
    second = edit_nodes.socket_address("n1", "input", "Value_001")
    output = edit_nodes.socket_address("n1", "output", "Value")
    assert len({first, second, output}) == 3
    assert edit_nodes.parse_socket_address(first) == ("n1", "input", "Value")
    assert edit_nodes.parse_socket_address(second) == ("n1", "input", "Value_001")
    with pytest.raises(ValidationError) as exc:
        edit_nodes.socket_address("n1", "sideways", "Value")
    assert exc.value.code == "invalid_enum"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.parse_socket_address("not-a-socket")
    assert exc.value.code == "invalid_type"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.parse_socket_address("n1:sideways:Value")
    assert exc.value.code == "invalid_enum"


def test_select_socket_prefers_stable_handle_and_persistent_id():
    by_handle = edit_nodes.select_socket(MATH_SOCKETS, handle="n1:input:Value_001")
    assert by_handle["index"] == 1
    first = edit_nodes.select_socket(MATH_SOCKETS, socket_id="Value", direction="input")
    assert first["handle"] == "n1:input:Value"
    second = edit_nodes.select_socket(MATH_SOCKETS, socket_id="Value_001", direction="input")
    assert second["handle"] == "n1:input:Value_001"
    # A unique id without direction still resolves; a repeated id across directions is ambiguous.
    assert edit_nodes.select_socket(MATH_SOCKETS, socket_id="Value_001")["handle"] == "n1:input:Value_001"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket(MATH_SOCKETS, socket_id="Value")
    assert exc.value.code == "ambiguous_socket"
    assert set(exc.value.domain) == {"n1:input:Value", "n1:output:Value"}
    output = edit_nodes.select_socket(MATH_SOCKETS, socket_id="Value", direction="output")
    assert output["handle"] == "n1:output:Value"


def test_select_socket_never_guesses_duplicate_display_names():
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket(MATH_SOCKETS, display_name="Value", direction="input")
    assert exc.value.code == "ambiguous_socket"
    assert set(exc.value.domain) == {"n1:input:Value", "n1:input:Value_001"}
    unique_output = edit_nodes.select_socket(MATH_SOCKETS, display_name="Value", direction="output")
    assert unique_output["handle"] == "n1:output:Value"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket(MATH_SOCKETS, display_name="Missing")
    assert exc.value.code == "unknown_socket"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket(MATH_SOCKETS, handle="n1:input:Missing")
    assert exc.value.code == "unknown_socket"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket(MATH_SOCKETS, handle="n1:input:Value", direction="output")
    assert exc.value.code == "unknown_socket"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket(MATH_SOCKETS, direction="input")
    assert exc.value.code == "invalid_type"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket("not-a-list", socket_id="Value")
    assert exc.value.code == "invalid_type"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.select_socket(MATH_SOCKETS, socket_id="Value", direction="sideways")
    assert exc.value.code == "invalid_enum"


def test_socket_value_specs_validate_types_non_finite_and_ranges():
    assert edit_nodes.spec_for_kind("VALUE") == FieldSpec.float()
    assert edit_nodes.spec_for_kind("INT") == FieldSpec.integer()
    assert edit_nodes.spec_for_kind("VECTOR") == FieldSpec.vector(length=3)
    assert edit_nodes.spec_for_kind("BOOLEAN") == FieldSpec.boolean()
    assert edit_nodes.spec_for_kind("STRING") == FieldSpec.string()
    assert edit_nodes.spec_for_kind("GEOMETRY") is None
    assert edit_nodes.normalize_socket_value("VALUE", 2, name="Size") == 2.0
    assert edit_nodes.normalize_socket_value("INT", 3, name="Columns") == 3
    assert edit_nodes.normalize_socket_value("VECTOR", [1, 2, 3], name="Offset") == (1.0, 2.0, 3.0)
    assert edit_nodes.normalize_socket_value("BOOLEAN", True, name="Flag") is True
    with pytest.raises(ValidationError) as exc:
        edit_nodes.normalize_socket_value("VALUE", "wide", name="Size")
    assert exc.value.code == "invalid_type" and exc.value.input == "Size"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.normalize_socket_value("VALUE", float("nan"), name="Size")
    assert exc.value.code == "non_finite" and exc.value.input == "Size"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.normalize_socket_value("INT", 2.5, name="Columns")
    assert exc.value.code == "invalid_type" and exc.value.expected == "integer"
    with pytest.raises(ValidationError) as exc:
        edit_nodes.normalize_socket_value("INT", -3, name="Columns", minimum=1)
    assert exc.value.code == "out_of_range" and exc.value.domain["minimum"] == 1
    with pytest.raises(ValidationError) as exc:
        edit_nodes.normalize_socket_value("GEOMETRY", 1.0, name="Mesh")
    assert exc.value.code == "invalid_type"
