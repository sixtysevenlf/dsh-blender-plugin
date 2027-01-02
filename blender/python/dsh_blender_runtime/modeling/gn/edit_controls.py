# -*- coding: utf-8 -*-
"""Validated GN control/property writes, atomic batches and field-structured rejection.

Every write validates types, finite numbers, ranges, business preconditions (positive
grid rows/columns, math operation enum, explicit zero amplitude) and required
dependencies before touching bpy. Batches plan and validate all writes first, so any
failure leaves graph fingerprint, revisions and evaluation unchanged. No bpy import at
module load.
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any, Mapping, Sequence

from .. import checkpoint, recovery, resources, revisions
from . import edit_nodes, graph
from .model import INPUT
from .validation import (
    FieldSpec,
    ValidationError,
    _range_domain,
    constraint_for_prop,
    constraint_for_socket,
    merge_specs,
    spec_for_socket_type,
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


def _control_constraints(tree, entry, base, pending=None):
    """Use the same constraints for value edits and proposed graph connections."""
    name = entry["name"]
    item = graph._find_bpy_interface_item(tree, entry["bpy_id"])
    if item is None or item.in_out != "INPUT" or item.socket_type != entry["socket_type"]:
        raise _missing_dependency(
            "control input is unavailable", dependency="interface_input", input_name=name,
            expected=entry["socket_type"], identifier=entry["key"],
        )
    destinations = [
        (link.to_node, link.to_socket) for link in tree.links
        if link.from_node.bl_idname == "NodeGroupInput" and link.from_socket.identifier == entry["bpy_id"]
    ]
    if pending is not None:
        destinations.append(pending)
    integer_destination = False
    for node, sock in destinations:
        rule = constraint_for_socket(node.bl_idname, sock.name, sock.identifier)
        target = graph.socket_value_spec(sock)
        if target is not None and target.kind in ("int", "float"):
            field = sock.bl_rna.properties.get("default_value")
            if field is not None:
                target = _rna_range(target, field)
            rule = _merge_checked(target, rule, name) if rule is not None else target
        if rule is None:
            continue
        if rule.kind == "int" and base.kind == "float":
            integer_destination = True
            rule = replace(rule, kind="float")
        elif rule.kind == "float" and base.kind == "int":
            rule = replace(rule, kind="int")
        if rule.kind == base.kind:
            base = _merge_checked(base, rule, name)
    return base, integer_destination


def _control_value(name, value, base, integer_destination):
    normalized = validate_value(name, value, base)
    if integer_destination and not normalized.is_integer():
        raise ValidationError(
            "invalid_type", name, f"{name} must be an integer for the connected input",
            value=value, expected="integer", domain=_range_domain(base),
        )
    return normalized


def validate_control_link(tree, bpy_id, node, sock, scene):
    """Reject an unsafe input before creating its link, including on future instances."""
    entries = [item for item in graph.read_registry(tree)["interfaces"].values()
               if item["in_out"] == "INPUT" and item["bpy_id"] == bpy_id]
    if len(entries) != 1:
        raise graph._fail("invalid_params", "missing or ambiguous group input", identifier=bpy_id)
    entry = entries[0]
    base = spec_for_socket_type(entry["socket_type"], minimum=entry.get("min"), maximum=entry.get("max"))
    if base is None:
        return
    name = entry["name"]
    rules = _control_constraints(tree, entry, base, (node, sock))
    owner_id = None
    try:
        _control_value(name, entry["default"], *rules)
        default = graph._find_bpy_interface_item(tree, bpy_id).default_value
        _control_value(name, graph._jsonable(default), *rules)
        for user in graph.users_of_tree(tree, scene):
            if bpy_id not in user["modifier"] or entry["key"] not in user["controls"]:
                raise graph._fail("modeling_resource_missing", "unseeded group input", identifier=bpy_id)
            owner_id = user["object_id"]
            _control_value(name, graph._jsonable(user["modifier"][bpy_id]), *rules)
            _control_value(name, user["controls"][entry["key"]], *rules)
    except ValidationError as error:
        failure = graph.validation_error(error)
        if owner_id:
            failure.details["object_id"] = owner_id
        raise failure from None


def _writable_rna(target, prop, name, reason):
    field = target.bl_rna.properties.get(prop)
    if field is None or field.is_readonly or target.is_property_readonly(prop):
        raise graph._fail(
            "invalid_params", f"{name} is not writable", input=name, reason=reason,
            expected="writable RNA property", prop=prop,
        )
    return field


def _rna_range(spec, field):
    if spec.kind in ("int", "float"):
        return merge_specs(spec, FieldSpec(spec.kind, minimum=field.hard_min, maximum=field.hard_max))
    return spec


def _plan_control(graph_or_tree, write: Mapping[str, Any], scene) -> dict:
    tree, _, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    ob = write.get("object")
    if ob is None:
        raise _missing_dependency("object is required", dependency="object", input_name="object", expected="bpy object")
    identifier = write.get("identifier")
    reg = graph.read_registry(tree)
    entry = graph._require_interface_entry(reg, identifier)
    user = _find_instance(tree, ob, scene)
    base = spec_for_socket_type(entry["socket_type"], minimum=entry.get("min"), maximum=entry.get("max"))
    if base is None or entry["in_out"] != "INPUT":
        raise graph._fail(
            "invalid_params",
            f"socket type {entry['socket_type']} does not accept a control value",
            reason="invalid_control_type",
            input=entry["name"],
            identifier=entry["key"],
        )
    if user["modifier_ref"] is None or entry["bpy_id"] not in user["modifier"] or identifier not in user["controls"]:
        raise _missing_dependency(
            "instance control is unavailable", dependency="modifier_input",
            input_name=entry["name"], expected="seeded instance control",
        )
    recovery.assert_resource_writable(user["modifier_ref"], scene=scene)
    extra = write.get("spec")
    if extra is not None:
        if not isinstance(extra, FieldSpec):
            raise graph._fail("invalid_params", "spec must be a FieldSpec", reason="invalid_spec", input="spec")
        base = _merge_checked(base, extra, entry["name"])
    normalized = _control_value(entry["name"], write.get("value"), *_control_constraints(tree, entry, base))
    return {
        "kind": "control", "object": ob, "identifier": identifier, "value": normalized,
        "input": entry["name"], "ref": user["modifier_ref"], "bpy_id": entry["bpy_id"],
        "previous": graph._jsonable(user["modifier"][entry["bpy_id"]]), "owner_value": user["controls"][identifier],
    }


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
    field = _writable_rna(sock, "default_value", error_name, "default_not_writable")
    base = _rna_range(base, field)
    business = constraint_for_socket(node.bl_idname, sock.name, sock.identifier)
    if business is not None:
        base = _merge_checked(base, business, error_name)
    extra = write.get("spec")
    if extra is not None:
        if not isinstance(extra, FieldSpec):
            raise graph._fail("invalid_params", "spec must be a FieldSpec", reason="invalid_spec", input="spec")
        base = _merge_checked(base, extra, error_name)
    normalized = validate_value(error_name, write.get("value"), base)
    recovery.assert_resource_writable(tree_ref, scene=scene)
    return {
        "kind": "socket_default", "node": handle, "direction": direction, "socket": sock.identifier,
        "value": normalized, "kind_value": kind, "ref": tree_ref, "input": error_name,
        "previous": graph._socket_default(sock),
    }


def _plan_node_prop(graph_or_tree, write: Mapping[str, Any], scene) -> dict:
    tree, tree_ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    handle = write.get("node")
    prop = write.get("prop")
    if not isinstance(prop, str) or not prop:
        raise graph._fail("invalid_params", "prop must be a non-empty string", reason="invalid_prop", input="prop")
    node = graph._find_node(tree, handle)
    spec = edit_nodes._rna_prop_spec(node, prop)
    field = _writable_rna(node, prop, prop, "invalid_node_property")
    if spec is None or getattr(field, "is_array", False) or getattr(field, "is_enum_flag", False):
        raise graph._fail(
            "invalid_params", f"{prop} is not a scalar node property", input=prop,
            reason="invalid_node_property", expected="writable scalar RNA property",
        )
    spec = _rna_range(spec, field)
    business = constraint_for_prop(node.bl_idname, prop)
    if business is not None:
        spec = _merge_checked(spec, business, prop)
    extra = write.get("spec")
    if extra is not None:
        if not isinstance(extra, FieldSpec):
            raise graph._fail("invalid_params", "spec must be a FieldSpec", reason="invalid_spec", input="spec")
        spec = _merge_checked(spec, extra, prop)
    normalized = _validate_prop(prop, write.get("value"), spec)
    recovery.assert_resource_writable(tree_ref, scene=scene)
    return {
        "kind": "node_prop", "node": handle, "prop": prop, "value": normalized, "ref": tree_ref,
        "input": prop, "previous": getattr(node, prop),
    }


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


def _restore_value(tree, plan, resolved):
    """Undo only this batch's literal values, preserving node and modifier identities."""
    previous = plan["previous"]
    if plan["kind"] == "control":
        modifier, ob = resolved.block, resolved.owner
        key, identifier = plan["bpy_id"], plan["identifier"]
        uid = str(modifier.persistent_uid)
        if graph._jsonable(modifier[key]) != previous:
            modifier[key] = previous
        if graph.read_owner_controls(ob)[uid][identifier] != plan["owner_value"]:
            graph._set_owner_control(ob, uid, identifier, plan["owner_value"])
        if graph._jsonable(modifier[key]) != previous or graph.read_owner_controls(ob)[uid][identifier] != plan["owner_value"]:
            raise ValueError("instance control restoration mismatch")
        graph._tag_instance(ob, tree)
        return
    node = graph._find_node(tree, plan["node"])
    if plan["kind"] == "socket_default":
        target, field = graph._find_socket(node, INPUT, plan["socket"]), "default_value"
    else:
        target, field = node, plan["prop"]
    if graph._jsonable(getattr(target, field)) != previous:
        setattr(target, field, previous)
    if graph._jsonable(getattr(target, field)) != previous:
        raise ValueError("node value restoration mismatch")


def _batch_baselines(scene, refs):
    """Mirror the revision writer's affected set without sampling uncommitted live edits."""
    fingerprints = revisions._fence_state(scene)["fingerprints"]
    return {
        uid: {
            key: dict(fingerprints[key]) if key in fingerprints else None
            for key in revisions._affected_ids(scene, [ref])
        }
        for uid, ref in refs.items()
    }


def _rollback_batch(tree, attempted, results, fingerprint, stored, baselines, scene):
    # Under Blender's single writer the failing setter can have published at most
    # one revision. Never rewind a different generation or an intervening commit.
    original = {plan["ref"]["id"]: plan["ref"] for plan in attempted}
    expected = dict(original)
    for result in results:
        target = result["receipt"]["target"]
        expected[target["id"]] = target
    current = {}
    for uid, ref in expected.items():
        live = resources.resolve(ref, scene=scene, check_revision=False)
        if live.ref != ref and not (
            uid == attempted[-1]["ref"]["id"] and live.ref["revision"] == ref["revision"] + 1
        ):
            raise ValueError("batch target revision changed")
        current[uid] = live
    for plan in reversed(attempted):
        _restore_value(tree, plan, current[plan["ref"]["id"]])
    if graph.tree_fingerprint(tree) != fingerprint:
        raise ValueError("graph restoration mismatch")
    if any(ref["kind"] == "node_tree" for ref in original.values()):
        registry = graph.read_registry(tree)
        registry["fingerprint"] = stored
        graph.write_registry(tree, registry)
        for user in graph.users_of_tree(tree, scene):
            graph._tag_instance(user["object"], tree)
    for uid, ref in original.items():
        if current[uid].ref != ref:
            revisions._update_revision(current[uid], ref["revision"])
    for ref in original.values():
        resources.resolve(ref, scene=scene, check_revision=True)
    # A fresh observation here would absorb unrelated edits pending external sync.
    fingerprints = revisions._fence_state(scene)["fingerprints"]
    for uid in original:
        for key, previous in baselines[uid].items():
            if previous is None:
                fingerprints.pop(key, None)
            else:
                fingerprints[key] = previous


def _quarantine_batch(scene, attempted, scope, details):
    refs = {plan["ref"]["id"]: plan["ref"] for plan in attempted}
    if scope is None:
        # A direct kernel batch has no caller task. Attribute its incident to this
        # module and only the attempted targets, never a synthetic user or grant.
        scope = checkpoint.RecoveryScope(__name__, resources.new_resource_id(), tuple(refs))
    result = recovery.mark_resource_needs_recovery(
        scope, list(refs.values()), scene=scene, reason="GN batch restoration could not be verified",
        details={"input": details["input"], "write_index": details["write_index"]},
    )
    details.update(resources=result["resources"], affected=result["affected"])


def _execute_batch(graph_or_tree, plans, scene, scope):
    if not plans:
        return {"applied": 0, "results": []}
    tree, _, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    fingerprint = graph.tree_fingerprint(tree)
    stored = graph.read_registry(tree).get("fingerprint")
    refs = {plan["ref"]["id"]: plan["ref"] for plan in plans}
    recovery_scope = None
    if scope not in (None, "shared", "exclusive"):
        recovery_scope = checkpoint.require_scope(scope, list(refs.values()))
    baselines = _batch_baselines(scene, refs)
    results = []
    for index, plan in enumerate(plans):
        try:
            if plan["kind"] == "control":
                result = set_control(tree, plan["object"], plan["identifier"], plan["value"], scene=scene, scope=scope)
            elif plan["kind"] == "socket_default":
                result = set_socket_default(tree, plan["node"], plan["direction"], plan["socket"], plan["value"], scene=scene, scope=scope)
            else:
                result = set_node_prop(tree, plan["node"], plan["prop"], plan["value"], scene=scene, scope=scope)
        except Exception as error:
            details = dict(error.details) if isinstance(error, resources.ModelingError) else {}
            details.update(input=f"writes[{index}].{plan['input']}", write_index=index)
            attempted = plans[:index + 1]
            try:
                _rollback_batch(tree, attempted, results, fingerprint, stored, baselines, scene)
            except Exception as restore_error:
                details.update(recovery="needs_recovery", scene_changed=True)
                _quarantine_batch(scene, attempted, recovery_scope, details)
                raise resources.ModelingError(
                    "modeling_recovery_required", "GN batch restoration could not be verified", details,
                ) from restore_error
            details.update(recovery="compensated", scene_changed=False)
            if isinstance(error, resources.ModelingError):
                raise resources.ModelingError(error.code, error.message, details) from None
            raise graph._fail("invalid_params", "GN write failed", **details) from error
        results.append(result)
    return {"applied": len(results), "results": results}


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
            error = graph.validation_error(err.with_prefix(f"writes[{index}]."))
            error.details["write_index"] = index
            raise error from None
        except resources.ModelingError as err:
            details = dict(err.details)
            fallback = "socket" if details.get("reason") == "unknown_socket" else "node"
            field = details.get("input") or details.get("prop") or details.get("identifier") or fallback
            details["input"] = f"writes[{index}].{field}"
            details["write_index"] = index
            raise resources.ModelingError(err.code, err.message, details) from None
    return _execute_batch(graph_or_tree, plans, scene, scope)
