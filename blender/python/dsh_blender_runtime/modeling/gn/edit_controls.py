# -*- coding: utf-8 -*-
"""Validated GN control/property writes, atomic batches and field-structured rejection.

Every write validates types, finite numbers, ranges, business preconditions (positive
grid rows/columns, math operation enum, explicit zero amplitude) and required
dependencies before touching bpy. Batches plan and validate all writes first, so any
failure leaves graph fingerprint, revisions and evaluation unchanged. No bpy import at
module load.
"""

from __future__ import annotations

from typing import Any, Mapping, Sequence

from .. import resources
from . import edit_nodes, graph
from .model import INPUT
from .validation import (
    FieldSpec,
    ValidationError,
    constraint_for_prop,
    constraint_for_socket,
    merge_specs,
    spec_for_socket_type,
    validate_scalar,
    validate_value,
)

PLAN_KINDS = ("control", "node_prop", "socket_default")


def control_plan_kinds() -> tuple[str, ...]:
    return PLAN_KINDS


def _missing_dependency(message: str, *, dependency: str, input_name: str, expected: str | None = None, **details: Any) -> resources.ModelingError:
    data = {"input": input_name, "dependency": dependency, "reason": "missing_dependency", "expected": expected}
    data.update(details)
    return graph._fail("missing_dependency", message, **data)


def _validate_prop(name: str, value: Any, spec: FieldSpec) -> Any:
    if spec.kind == "enum" and spec.choices:
        expected_type = type(spec.choices[0])
        if isinstance(value, bool) != (expected_type is bool) or not isinstance(value, expected_type):
            names = {str: "string", bool: "boolean", int: "integer", float: "finite number"}
            expected_name = names.get(expected_type, expected_type.__name__)
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be of type {expected_name}, got {type(value).__name__}",
                value=value,
                expected=expected_name,
                domain=list(spec.choices),
            )
    return validate_value(name, value, spec)


def _merge_checked(base: FieldSpec, extra: FieldSpec, input_name: str) -> FieldSpec:
    if extra.kind != base.kind:
        raise graph._fail(
            "invalid_params",
            f"constraint kind {extra.kind!r} does not match value kind {base.kind!r}",
            reason="invalid_spec",
            input=input_name,
            expected=base.kind,
            domain=[base.kind],
        )
    return merge_specs(base, extra)


def _find_instance(tree, ob, scene) -> dict:
    user = next((item for item in graph.users_of_tree(tree, scene) if item["object"] is ob), None)
    if user is None:
        raise _missing_dependency(
            "object has no modifier instance of this graph",
            dependency="modifier_instance",
            input_name="instance",
            expected="object with a NODES modifier referencing this graph",
            object_name=getattr(ob, "name", ""),
        )
    return user


def _plan_control(graph_or_tree, write: Mapping[str, Any], scene) -> dict:
    tree, tree_ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    ob = write.get("object")
    if ob is None:
        raise _missing_dependency("object is required", dependency="object", input_name="object", expected="bpy object")
    identifier = write.get("identifier")
    reg = graph.read_registry(tree)
    entry = graph._require_interface_entry(reg, identifier)
    _find_instance(tree, ob, scene)
    base = spec_for_socket_type(entry["socket_type"], minimum=entry.get("min"), maximum=entry.get("max"))
    if base is None:
        raise graph._fail(
            "invalid_params",
            f"socket type {entry['socket_type']} does not accept a control value",
            reason="invalid_control_type",
            input=entry["name"],
            identifier=entry["key"],
        )
    extra = write.get("spec")
    if extra is not None:
        if not isinstance(extra, FieldSpec):
            raise graph._fail("invalid_params", "spec must be a FieldSpec", reason="invalid_spec", input="spec")
        base = _merge_checked(base, extra, entry["name"])
    normalized = validate_value(entry["name"], write.get("value"), base)
    return {"kind": "control", "object": ob, "identifier": identifier, "value": normalized, "tree_ref": tree_ref}


def _plan_socket_default(graph_or_tree, write: Mapping[str, Any], scene) -> dict:
    tree, tree_ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    handle = write.get("node")
    direction = write.get("direction", INPUT)
    if direction != INPUT:
        raise graph._fail("invalid_params", "default values only exist on input sockets", reason="invalid_direction", input="direction")
    node = graph._find_node(tree, handle)
    sock = graph._find_socket(node, direction, write.get("socket"))
    error_name = edit_nodes._socket_error_name(node, sock)
    if sock.is_linked:
        raise graph._fail(
            "input_is_linked",
            f"input socket {sock.name!r} ({sock.identifier}) is linked",
            reason="input_is_linked",
            input=error_name,
            handle=edit_nodes.socket_address(handle, direction, sock.identifier),
        )
    kind = graph._socket_kind(sock)
    base = edit_nodes.spec_for_kind(kind)
    if base is None:
        raise graph._fail("invalid_params", f"socket kind {kind!r} does not accept a literal default", reason="invalid_socket_type", input=error_name)
    business = constraint_for_socket(node.bl_idname, sock.name, sock.identifier)
    if business is not None:
        base = _merge_checked(base, business, error_name)
    extra = write.get("spec")
    if extra is not None:
        if not isinstance(extra, FieldSpec):
            raise graph._fail("invalid_params", "spec must be a FieldSpec", reason="invalid_spec", input="spec")
        base = _merge_checked(base, extra, error_name)
    normalized = validate_value(error_name, write.get("value"), base)
    return {"kind": "socket_default", "node": handle, "direction": direction, "socket": sock.identifier, "value": normalized, "kind_value": kind, "tree_ref": tree_ref}


def _plan_node_prop(graph_or_tree, write: Mapping[str, Any], scene) -> dict:
    tree, tree_ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    handle = write.get("node")
    prop = write.get("prop")
    if not isinstance(prop, str) or not prop:
        raise graph._fail("invalid_params", "prop must be a non-empty string", reason="invalid_prop", input="prop")
    node = graph._find_node(tree, handle)
    spec = edit_nodes._rna_prop_spec(node, prop)
    business = constraint_for_prop(node.bl_idname, prop)
    if business is not None:
        spec = business if spec is None else _merge_checked(spec, business, prop)
    extra = write.get("spec")
    if extra is not None:
        if not isinstance(extra, FieldSpec):
            raise graph._fail("invalid_params", "spec must be a FieldSpec", reason="invalid_spec", input="spec")
        spec = extra if spec is None else _merge_checked(spec, extra, prop)
    try:
        normalized = _validate_prop(prop, write.get("value"), spec) if spec is not None else validate_scalar(prop, write.get("value"))
    except ValidationError:
        raise
    return {"kind": "node_prop", "node": handle, "prop": prop, "value": normalized, "tree_ref": tree_ref}


def set_control(graph_or_tree, ob, identifier, value, *, spec=None, scene=None, scope=None) -> dict:
    """Validate and write one per-instance control value without partial changes."""
    try:
        plan = _plan_control(graph_or_tree, {"object": ob, "identifier": identifier, "value": value, "spec": spec}, scene)
    except ValidationError as err:
        raise graph.validation_error(err) from None
    return graph.set_instance_control(graph_or_tree, ob, identifier, plan["value"], scene=scene, scope=scope)


def set_socket_default(graph_or_tree, handle, direction, socket_id, value, *, spec=None, scene=None, scope=None) -> dict:
    """Validate and write one unlinked input socket default under business constraints."""
    try:
        plan = _plan_socket_default(graph_or_tree, {"node": handle, "direction": direction, "socket": socket_id, "value": value, "spec": spec}, scene)
    except ValidationError as err:
        raise graph.validation_error(err) from None
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    node = graph._find_node(tree, handle)
    sock = graph._find_socket(node, direction, socket_id)
    try:
        sock.default_value = edit_nodes._assign_default(plan["kind_value"], plan["value"])
    except (AttributeError, TypeError, ValueError) as exc:
        raise graph._fail(
            "invalid_params",
            f"socket default rejected: {exc}",
            reason="default_not_writable",
            input=edit_nodes._socket_error_name(node, sock),
        ) from None
    for user in graph.users_of_tree(tree, scene):
        graph._tag_instance(user["object"], tree)
    receipt = graph.commit_tree_write(tree, ["socket_default", sock.identifier], scene=scene)
    return {
        "node": handle,
        "socket": edit_nodes.socket_address(handle, direction, sock.identifier),
        "direction": direction,
        "socket_id": sock.identifier,
        "name": sock.name,
        "value": graph._jsonable(plan["value"]),
        "tree_ref": receipt["target"],
        "receipt": receipt,
    }


def set_node_prop(graph_or_tree, handle, prop, value, *, spec=None, scene=None, scope=None) -> dict:
    """Validate and write one node RNA property under business constraints."""
    try:
        plan = _plan_node_prop(graph_or_tree, {"node": handle, "prop": prop, "value": value, "spec": spec}, scene)
    except ValidationError as err:
        raise graph.validation_error(err) from None
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    node = graph._find_node(tree, handle)
    try:
        setattr(node, plan["prop"], plan["value"])
    except Exception as exc:
        raise graph._fail(
            "invalid_params",
            f"node property rejected: {exc}",
            reason="invalid_node_property",
            input=plan["prop"],
        ) from None
    for user in graph.users_of_tree(tree, scene):
        graph._tag_instance(user["object"], tree)
    receipt = graph.commit_tree_write(tree, ["node_props", plan["prop"]], scene=scene)
    return {
        "handle": handle,
        "prop": plan["prop"],
        "value": graph._jsonable(plan["value"]),
        "tree_ref": receipt["target"],
        "receipt": receipt,
    }


def apply_writes(graph_or_tree, writes, *, scene=None, scope=None) -> dict:
    """Validate every write before any bpy mutation, then apply all or nothing."""
    if isinstance(writes, (str, bytes, Mapping)) or not isinstance(writes, Sequence):
        raise graph._fail("invalid_params", "writes must be a sequence of write mappings", reason="invalid_writes")
    plans = []
    for index, write in enumerate(writes):
        if not isinstance(write, Mapping):
            raise graph._fail("invalid_params", "each write must be a mapping", reason="invalid_write", write_index=index)
        kind = write.get("kind")
        try:
            if kind == "control":
                plans.append(_plan_control(graph_or_tree, write, scene))
            elif kind == "socket_default":
                plans.append(_plan_socket_default(graph_or_tree, write, scene))
            elif kind == "node_prop":
                plans.append(_plan_node_prop(graph_or_tree, write, scene))
            else:
                raise graph._fail(
                    "invalid_params",
                    f"unknown write kind {kind!r}",
                    reason="invalid_write",
                    write_index=index,
                    input="kind",
                    domain=list(PLAN_KINDS),
                )
        except ValidationError as err:
            raise graph.validation_error(err.with_prefix(f"writes[{index}].")) from None
        except resources.ModelingError as err:
            details = dict(err.details)
            if isinstance(details.get("input"), str):
                details["input"] = f"writes[{index}].{details['input']}"
            details["write_index"] = index
            raise resources.ModelingError(err.code, err.message, details) from None
    results = []
    for plan in plans:
        if plan["kind"] == "control":
            results.append(set_control(graph_or_tree, plan["object"], plan["identifier"], plan["value"], scene=scene, scope=scope))
        elif plan["kind"] == "socket_default":
            results.append(set_socket_default(graph_or_tree, plan["node"], plan["direction"], plan["socket"], plan["value"], scene=scene, scope=scope))
        else:
            results.append(set_node_prop(graph_or_tree, plan["node"], plan["prop"], plan["value"], scene=scene, scope=scope))
    return {"applied": len(results), "results": results}
