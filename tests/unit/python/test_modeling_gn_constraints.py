"""Pure GN constraint rules: types, non-finite numbers, grid counts, enums, zero amplitude and dependencies.

No bpy dependency: edit_controls and validation must import cleanly without Blender.
"""

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from dsh_blender_runtime.modeling.gn.validation import (  # noqa: E402
    AMPLITUDE_SPEC,
    MATH_OPERATIONS,
    POSITIVE_INT,
    FieldSpec,
    ValidationError,
    constraint_for_prop,
    constraint_for_socket,
    require_dependency,
    validate_amplitude,
    validate_constrained,
    validate_grid_count,
    validate_math_operation,
)


def test_edit_controls_and_validation_import_without_bpy():
    script = (
        "import sys\n"
        f"sys.path.insert(0, {str(PY_ROOT)!r})\n"
        "from dsh_blender_runtime.modeling.gn import edit_controls, validation\n"
        "assert 'bpy' not in sys.modules\n"
        "assert validation.POSITIVE_INT.minimum == 1\n"
        "assert edit_controls.control_plan_kinds() == ('control', 'node_prop', 'socket_default')\n"
        "print('ok')\n"
    )
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "ok"


@pytest.mark.parametrize("bad", [-3, 0, -1])
def test_grid_count_rejects_non_positive_rows_and_columns_with_domain(bad):
    with pytest.raises(ValidationError) as exc:
        validate_grid_count("Columns", bad)
    err = exc.value
    assert err.code == "out_of_range"
    assert err.input == "Columns"
    assert err.value == bad
    assert err.domain["minimum"] == 1
    assert "1" in err.message


@pytest.mark.parametrize(
    "bad,code,expected",
    [
        (2.5, "invalid_type", "integer"),
        ("3", "invalid_type", "integer"),
        (True, "invalid_type", "integer"),
        (float("nan"), "non_finite", "finite integer"),
        (float("inf"), "non_finite", "finite integer"),
    ],
)
def test_grid_count_rejects_wrong_types_and_non_finite(bad, code, expected):
    with pytest.raises(ValidationError) as exc:
        validate_grid_count("Rows", bad)
    err = exc.value
    assert err.code == code
    assert err.input == "Rows"
    assert err.expected == expected


def test_grid_count_accepts_positive_integer_boundaries():
    assert validate_grid_count("Columns", 1) == 1
    assert validate_grid_count("Rows", 64) == 64
    assert POSITIVE_INT.minimum == 1


def test_amplitude_explicitly_allows_zero_and_rejects_non_finite_or_wrong_type():
    assert AMPLITUDE_SPEC == FieldSpec.float()
    assert validate_amplitude("Amplitude", 0.0) == 0.0
    assert validate_amplitude("Amplitude", -0.0) == 0.0
    assert validate_amplitude("Amplitude", 2.5) == 2.5
    for bad in (float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValidationError) as exc:
            validate_amplitude("Amplitude", bad)
        assert exc.value.code == "non_finite"
        assert exc.value.input == "Amplitude"
    for bad in ("0.5", True, None, [0.0]):
        with pytest.raises(ValidationError) as exc:
            validate_amplitude("Amplitude", bad)
        assert exc.value.code == "invalid_type"
        assert exc.value.input == "Amplitude"
        assert exc.value.expected == "finite number"


def test_math_operation_enum_rejects_out_of_range_and_wrong_type():
    assert "MULTIPLY" in MATH_OPERATIONS and "SINE" in MATH_OPERATIONS
    assert validate_math_operation("MULTIPLY") == "MULTIPLY"
    assert validate_math_operation("SINE") == "SINE"
    with pytest.raises(ValidationError) as exc:
        validate_math_operation("NOT_A_REAL_OP")
    err = exc.value
    assert err.code == "invalid_enum"
    assert err.input == "operation"
    assert err.value == "NOT_A_REAL_OP"
    assert "MULTIPLY" in err.domain and "SINE" in err.domain
    with pytest.raises(ValidationError) as exc:
        validate_math_operation(123)
    assert exc.value.code == "invalid_type"
    assert exc.value.input == "operation"


def test_business_constraints_are_looked_up_by_node_type_and_field():
    grid_x = constraint_for_socket("GeometryNodeMeshGrid", "Vertices X", "Vertices X")
    grid_y = constraint_for_socket("GeometryNodeMeshGrid", "Vertices Y", "Vertices Y")
    assert grid_x is not None and grid_x.kind == "int" and grid_x.minimum == 1
    assert grid_y is not None and grid_y.minimum == 1
    assert constraint_for_socket("GeometryNodeMeshGrid", "Size X", "Size X").kind == "float"
    assert constraint_for_socket("ShaderNodeMath", "Value", "Value").kind == "float"
    assert constraint_for_socket("GeometryNodeMeshGrid", "Missing", "Missing") is None
    operation = constraint_for_prop("ShaderNodeMath", "operation")
    assert operation is not None and operation.kind == "enum" and "MULTIPLY" in operation.choices
    assert constraint_for_prop("ShaderNodeMath", "not_a_prop") is None


@pytest.mark.parametrize("identifier", ["Vertices X", "Vertices Y"])
def test_grid_constraints_preserve_stable_identifiers_and_stricter_declared_bounds(identifier):
    rule = constraint_for_socket("GeometryNodeMeshGrid", "Size X", identifier)
    assert rule == POSITIVE_INT
    with pytest.raises(ValidationError) as exc:
        validate_constrained("Samples", -3, FieldSpec.integer(minimum=-5), rule)
    assert exc.value.domain["minimum"] == 1
    with pytest.raises(ValidationError) as exc:
        validate_constrained("Samples", 1, FieldSpec.integer(minimum=2, maximum=8), rule)
    assert exc.value.domain["minimum"] == 2 and exc.value.domain["maximum"] == 8


def test_validate_constrained_merges_business_rules_without_clamping():
    with pytest.raises(ValidationError) as exc:
        validate_constrained("Columns", -3, FieldSpec.integer(), POSITIVE_INT)
    assert exc.value.code == "out_of_range"
    assert exc.value.input == "Columns"
    assert exc.value.domain["minimum"] == 1
    assert validate_constrained("Columns", 1, FieldSpec.integer(), POSITIVE_INT) == 1
    assert validate_constrained("Amplitude", 0.0, FieldSpec.float(), AMPLITUDE_SPEC) == 0.0
    with pytest.raises(ValidationError) as exc:
        validate_constrained("Amplitude", float("nan"), FieldSpec.float(), AMPLITUDE_SPEC)
    assert exc.value.code == "non_finite"
    assert validate_constrained("operation", "SINE", constraint_for_prop("ShaderNodeMath", "operation")) == "SINE"
    with pytest.raises(ValidationError) as exc:
        validate_constrained("operation", "BAD", constraint_for_prop("ShaderNodeMath", "operation"))
    assert exc.value.code == "invalid_enum"
    with pytest.raises(ValidationError) as exc:
        validate_constrained("Columns", "3", FieldSpec.integer(), POSITIVE_INT)
    assert exc.value.code == "invalid_type"


def test_require_dependency_reports_field_structured_missing_dependency():
    assert require_dependency("instance", True, dependency="modifier_instance") is True
    with pytest.raises(ValidationError) as exc:
        require_dependency("instance", False, dependency="modifier_instance", expected="object with a GN modifier instance")
    err = exc.value
    assert err.code == "missing_dependency"
    assert err.input == "instance"
    assert err.value == "modifier_instance"
    assert err.expected == "object with a GN modifier instance"
    assert err.domain is None
