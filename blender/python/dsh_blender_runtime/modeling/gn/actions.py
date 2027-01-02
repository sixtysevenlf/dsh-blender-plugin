# -*- coding: utf-8 -*-
"""Geometry Nodes action semantics for the trusted modeling kernel.

This module defines the public actions.validate/execute_read/apply_write entry
points for the eleven declared modeling_gn_* actions. Importing it never imports
bpy: validate() is pure, execute_read() only reads the live runtime and
apply_write() is only invoked inside the trusted write guard's protected callback
(this module registers no alternate write path). Results keep the unified
modeling domain shape used by modeling.actions.dispatch and place bounded action
content strictly under the gn field as strict JSON.
"""

import json

from .. import observe, resources, revisions
from . import catalog, edit_controls, edit_links, edit_nodes, graph, interface
from .action_inputs import (
    ACTION_NAMES,
    CATALOG_DESCRIPTION_CHARS,
    CATALOG_LIMIT,
    DISCONNECTED,
    MAX_KEYWORDS,
    MAX_LINKS,
    MAX_OBSERVATIONS,
    MAX_PROP_CHOICES,
    MAX_PROPERTIES,
    MAX_SEEDED,
    MAX_TEXT,
    MAX_USERS,
    MODELING_GN_ADD,
    MODELING_GN_ATTACH,
    MODELING_GN_CATALOG,
    MODELING_GN_CONNECT,
    MODELING_GN_CREATE,
    MODELING_GN_DEFAULT,
    MODELING_GN_EXPOSE,
    MODELING_GN_INSPECT,
    MODELING_GN_PROPERTY,
    MODELING_GN_SAMPLE,
    MODELING_GN_VALUE,
    NODE_STATE,
    READ_ACTIONS,
    REMOVED,
    SHARED_WRITE_ACTIONS,
    WRITE_ACTIONS,
    is_gn_action,
    is_read_action,
    is_write_action,
    validate_inputs,
)
from .action_results import (
    _artifact,
    _binding_page,
    _bounded_controls,
    _changed_bindings,
    _clip,
    _compact_added_node,
    _compact_graph,
    _compact_hit,
    _compact_interface,
    _compact_node_detail,
    _failure,
    _operator_observation,
    _owner_stamp,
    _read_ok,
    _sample_report,
    _targets_of,
    _tree_brief,
    _write_ok,
    clean_json,
)

__all__ = [
    "ACTION_NAMES",
    "CATALOG_DESCRIPTION_CHARS",
    "CATALOG_LIMIT",
    "MAX_KEYWORDS",
    "MAX_PROP_CHOICES",
    "MAX_PROPERTIES",
    "MAX_TEXT",
    "MODELING_GN_ADD",
    "MODELING_GN_ATTACH",
    "MODELING_GN_CATALOG",
    "MODELING_GN_CONNECT",
    "MODELING_GN_CREATE",
    "MODELING_GN_DEFAULT",
    "MODELING_GN_EXPOSE",
    "MODELING_GN_INSPECT",
    "MODELING_GN_PROPERTY",
    "MODELING_GN_SAMPLE",
    "MODELING_GN_VALUE",
    "READ_ACTIONS",
    "SHARED_WRITE_ACTIONS",
    "WRITE_ACTIONS",
    "apply_write",
    "clean_json",
    "execute_read",
    "is_gn_action",
    "is_read_action",
    "is_write_action",
    "validate",
]


# ── public validation entry point (defined here, pure implementation in action_inputs) ──


def validate(op, value):
    """Side-effect-free validation of declared GN fields and kinds; raises ModelingError."""
    return validate_inputs(op, value)


# ── observations ──────────────────────────────────────────────────────────────


def _observe_objects(object_refs, scene):
    """Observe current evaluated geometry for applicable object refs; skip inapplicable ones."""
    observations = []
    artifacts = []
    seen = set()
    for candidate in object_refs:
        if len(observations) >= MAX_OBSERVATIONS:
            break
        try:
            checked = resources.validate_ref(candidate)
        except Exception:
            continue
        if checked["id"] in seen or checked["kind"] != "object":
            continue
        seen.add(checked["id"])
        try:
            raw = observe.observe(checked, "evaluated", scene=scene, include_normals=False)
            compact = _operator_observation(raw)
        except Exception:
            continue
        if compact["view"] != "evaluated":
            continue
        observations.append(compact)
        artifacts.append(_artifact(compact))
    return observations, artifacts


# ── resource helpers ──────────────────────────────────────────────────────────


def _resolve_ref(ref, scene):
    """Resolve a validated reference against live membership, generation and revision."""
    return resources.resolve(ref, scene=scene, check_revision=True)


def _same_block(first, second):
    if first is second:
        return True
    try:
        return bool(first.as_pointer() == second.as_pointer())
    except (AttributeError, ReferenceError, TypeError):
        return False


def _instance_user(tree, ob, scene):
    for user in graph.users_of_tree(tree, scene):
        if _same_block(user.get("object"), ob):
            return user
    return None


def _user_object_refs(users):
    refs = []
    for user in users or []:
        ref = user.get("object_ref")
        if isinstance(ref, dict):
            refs.append(ref)
    return refs


def _check_shared_write(tree, tree_ref, scene, shared, operation):
    users = graph.users_of_tree(tree, scene)
    if len(users) > 1 and shared is not True:
        raise resources.ModelingError(
            "scope_forbidden",
            "shared node tree write requires shared=true",
            {
                "reason": "shared_scope_required",
                "operation": operation,
                "tree_id": tree_ref["id"],
                "users": [str(user.get("object_name") or "")[:128] for user in users[:MAX_USERS]],
            },
        )
    return users


def _require_advance(old_ref, new_ref):
    if not isinstance(new_ref, dict):
        raise resources.ModelingError("modeling_recovery_required", "write did not return a committed reference")
    try:
        checked = resources.validate_ref(new_ref)
    except resources.ModelingError:
        raise resources.ModelingError(
            "modeling_recovery_required", "write returned an invalid committed reference"
        ) from None
    if (
        checked["id"] != old_ref["id"]
        or checked["kind"] != old_ref["kind"]
        or checked["generation"] != old_ref["generation"]
        or checked["revision"] <= old_ref["revision"]
    ):
        raise resources.ModelingError(
            "modeling_recovery_required",
            "committed revision did not advance",
            {"id": checked["id"], "expected_revision": old_ref["revision"], "current_revision": checked["revision"]},
        )
    return checked


def _probe_state(op, params, scene):
    """Bounded state fingerprint used to distinguish rejection from partial writes."""
    try:
        scene_obj = resources._scene(scene)
        raw_index = scene_obj.get(resources.INDEX_NAMESPACE)
        state = {"index": raw_index if isinstance(raw_index, str) else ""}
        target = params.get("target")
        if isinstance(target, dict) and target.get("kind") == "node_tree":
            resolved = resources.resolve(target, scene=scene_obj, check_revision=False)
            tree = resolved.block
            state["tree"] = [resolved.ref["revision"], graph.tree_fingerprint(tree)]
            users = []
            for user in graph.users_of_tree(tree, scene_obj):
                modifier_ref = user.get("modifier_ref") or {}
                users.append([user.get("object_id") or "", user.get("modifier_uid") or "",
                              modifier_ref.get("revision", 0), modifier_ref.get("generation", 0)])
            state["users"] = sorted(users)
        elif isinstance(target, dict) and target.get("kind") == "object":
            resolved = resources.resolve(target, scene=scene_obj, check_revision=False)
            ob = resolved.block
            modifier_map = resources._read_modifier_map(ob)
            state["object"] = [
                resolved.ref["revision"],
                sorted([str(key), record.get("id", ""), record.get("revision", 0), record.get("generation", 0)]
                       for key, record in modifier_map.items()),
                graph.read_owner_controls(ob),
            ]
            tree_field = params.get("tree")
            if isinstance(tree_field, dict) and tree_field.get("kind") == "node_tree":
                tree_resolved = resources.resolve(tree_field, scene=scene_obj, check_revision=False)
                state["tree"] = [tree_resolved.ref["revision"], graph.tree_fingerprint(tree_resolved.block)]
        return json.dumps(clean_json(state), sort_keys=True, separators=(",", ":"), allow_nan=False)
    except Exception:
        return None


def _failure_after(op, error, params, before, scene):
    after = _probe_state(op, params, scene)
    mutated = before is None or after is None or before != after
    return _failure(op, error, targets=_targets_of(params), mutated=mutated)


# ── read handlers ─────────────────────────────────────────────────────────────


def _read_catalog(params, scene):
    query = params.get("query")
    try:
        catalog_obj = catalog.get_catalog()
    except Exception as error:
        raise resources.ModelingError("unsupported", "node catalog is unavailable: " + str(error)) from None
    summary = catalog_obj.summary() if hasattr(catalog_obj, "summary") else {}
    degraded = bool(getattr(catalog_obj, "degraded", False))
    hits = []
    total = 0
    truncated = False
    if query is None:
        records = list(getattr(catalog_obj, "records", ()) or ())
        total = len(records)
        window = records[:CATALOG_LIMIT]
        truncated = total > len(window)
        for record in window:
            hits.append(
                {
                    "id": record.id,
                    "label": record.label,
                    "description": _clip(record.description, CATALOG_DESCRIPTION_CHARS),
                    "description_missing": bool(record.description_missing),
                    "category": record.category,
                }
            )
    else:
        result = catalog_obj.search(query, limit=CATALOG_LIMIT, offset=0)
        total = result.total
        truncated = bool(result.truncated)
        degraded = bool(result.degraded)
        hits = [_compact_hit(hit) for hit in result.hits]
    gn = {
        "catalog": summary,
        "search": {
            "query": query,
            "total": total,
            "returned": len(hits),
            "truncated": truncated,
            "limit": CATALOG_LIMIT,
            "offset": 0,
            "degraded": degraded,
            "hits": hits,
        },
    }
    if summary.get("available"):
        gn["edits"] = {
            "op": MODELING_GN_PROPERTY,
            "inspect": MODELING_GN_INSPECT,
            "properties": [
                {"property": NODE_STATE, "choice": REMOVED},
                {"property_from": "inputs.handle", "choice": DISCONNECTED},
            ],
        }
    return _read_ok([], gn)


def _editable_properties(tree, nodes):
    """Enumerate graph state choices separately from Blender's native RNA properties."""
    handles = {node["handle"] for node in nodes}
    choices = [
        {"node": node["handle"], "property": NODE_STATE, "choice": REMOVED}
        for node in nodes if node["type"] not in graph.SYSTEM_NODE_TYPES
    ]
    for destination, sources in edit_links.input_sources(tree).items():
        owner, _, _ = graph._split_socket_handle(destination)
        if owner in handles and len(sources) == 1:
            choices.append({"node": owner, "property": destination, "choice": DISCONNECTED})
    return {"op": MODELING_GN_PROPERTY, "properties": choices[:MAX_LINKS], "truncated": len(choices) > MAX_LINKS}


def _read_inspect(params, scene):
    scene_obj = resources._scene(scene)
    resolved = _resolve_ref(params["target"], scene_obj)
    tree = resolved.block
    tree_ref = resolved.ref
    node_handle = params.get("node")
    if node_handle is not None and ":" not in node_handle:
        detail = edit_nodes.query_node(tree_ref, node_handle, scene=scene_obj)
        gn = {"tree": _tree_brief(tree_ref, tree), "node": _compact_node_detail(detail)}
        if node_handle == graph.GROUP_INPUT_HANDLE:
            page, cursor = _binding_page(tree, controls_only=True)
            gn["interfaces"] = list(page.values())
            if cursor:
                gn["next_inspect"] = cursor
        nodes = [gn["node"]]
    else:
        gn = _compact_graph(tree, tree_ref, scene_obj, start=node_handle)
        nodes = gn["nodes"]
    gn["edits"] = _editable_properties(tree, nodes)
    return _read_ok([tree_ref], gn)


def _read_sample(params, scene):
    scene_obj = resources._scene(scene)
    obj_resolved = _resolve_ref(params["target"], scene_obj)
    tree_resolved = _resolve_ref(params["tree"], scene_obj)
    ob = obj_resolved.block
    tree = tree_resolved.block
    obj_ref = obj_resolved.ref
    tree_ref = tree_resolved.ref
    user = _instance_user(tree, ob, scene_obj)
    if user is None:
        raise resources.ModelingError(
            "modeling_resource_missing",
            "object has no modifier instance of this graph",
            {"reason": "missing_instance", "object_id": obj_ref["id"], "tree_id": tree_ref["id"]},
        )
    targets = [obj_ref]
    if tree_ref["id"] != obj_ref["id"]:
        targets.append(tree_ref)
    report_data = _sample_report(ob, scene_obj)
    try:
        observation = observe.observe(obj_ref, "evaluated", scene=scene_obj, include_normals=False)
        compact = _operator_observation(observation)
    except resources.ModelingError as error:
        failure = _failure(MODELING_GN_SAMPLE, error, targets=targets)
        if report_data is not None:
            failure["gn"]["report"] = clean_json(report_data)
        return clean_json(failure)
    except Exception as error:
        failure = _failure(
            MODELING_GN_SAMPLE, resources.ModelingError("unsupported", str(error)), targets=targets
        )
        if report_data is not None:
            failure["gn"]["report"] = clean_json(report_data)
        return clean_json(failure)
    controls = {}
    try:
        controls = graph.instance_controls(tree_ref, ob, scene=scene_obj)
    except Exception:
        controls = {}
    page, cursor = _binding_page(tree, controls_only=True, owner=_owner_stamp(obj_ref))
    gn = {
        **({"next_inspect": cursor} if cursor else {}),
        "tree": {"id": tree_ref["id"], "revision": tree_ref["revision"], "generation": tree_ref["generation"]},
        "sample": {
            "view": compact["view"],
            "digest": compact["digest"],
            "coverage": compact["coverage"],
            "controls": _bounded_controls(controls, page),
            "report": report_data,
        },
    }
    return _read_ok(targets, gn, observations=[compact], artifacts=[_artifact(compact)])


def execute_read(op, value, *, scene=None):
    """Execute one declared GN read action; callers are trusted kernel frames only."""
    try:
        params = validate(op, value)
    except resources.ModelingError as error:
        return _failure(op, error, targets=_targets_of(value))
    if op not in READ_ACTIONS:
        return _failure(op, resources.ModelingError("invalid_params", "action is not a GN read action"),
                        targets=_targets_of(params))
    try:
        if op == MODELING_GN_CATALOG:
            return _read_catalog(params, scene)
        if op == MODELING_GN_INSPECT:
            return _read_inspect(params, scene)
        return _read_sample(params, scene)
    except resources.ModelingError as error:
        return _failure(op, error, targets=_targets_of(params))
    except Exception as error:
        return _failure(op, resources.ModelingError("unsupported", str(error)), targets=_targets_of(params))


# ── write handlers (only inside the trusted guarded callback) ─────────────────


def _enum_choices(node, prop):
    if prop in graph._BASE_NODE_PROPS or prop in catalog.EXCLUDED_ENUM_PROPERTIES or prop.endswith("_icon"):
        raise resources.ModelingError(
            "invalid_params",
            "node property " + repr(prop) + " is not a writable enum property",
            {"input": "property", "reason": "unsupported_property", "property": prop},
        )
    rna_prop = None
    try:
        rna_prop = node.bl_rna.properties.get(prop)
    except (AttributeError, TypeError):
        rna_prop = None
    if rna_prop is None:
        raise resources.ModelingError(
            "invalid_params",
            "node property " + repr(prop) + " is not declared",
            {"input": "property", "reason": "unknown_node_property", "property": prop},
        )
    if getattr(rna_prop, "type", None) != "ENUM":
        raise resources.ModelingError(
            "invalid_params",
            "node property " + repr(prop) + " is not an enum",
            {"input": "property", "reason": "not_enum_property", "property": prop},
        )
    if getattr(rna_prop, "is_readonly", False) is True:
        raise resources.ModelingError(
            "invalid_params",
            "node property " + repr(prop) + " is read-only",
            {"input": "property", "reason": "readonly_property", "property": prop},
        )
    choices = []
    for item in getattr(rna_prop, "enum_items", ()) or ():
        identifier = getattr(item, "identifier", None)
        if isinstance(identifier, str) and identifier and identifier not in catalog.EXCLUDED_ENUM_ITEMS:
            choices.append(identifier)
    if not choices:
        raise resources.ModelingError(
            "invalid_params",
            "node property " + repr(prop) + " has no known enum choices",
            {"input": "property", "reason": "unknown_enum_domain", "property": prop},
        )
    return tuple(choices)


def _validate_enum_choice(node, prop, choice):
    choices = _enum_choices(node, prop)
    if choice not in choices:
        raise resources.ModelingError(
            "invalid_enum",
            "choice " + repr(choice) + " is not allowed for property " + repr(prop)
            + "; expected one of " + repr(list(choices)),
            {"input": "choice", "value": choice, "expected": "known enum choice",
             "domain": list(choices), "property": prop},
        )
    return choice


def _resolve_input_socket(node, node_handle, selector):
    matches = [sock for sock in node.inputs if getattr(sock, "identifier", None) == selector]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        raise resources.ModelingError(
            "invalid_params",
            "input socket identifier " + repr(selector) + " is ambiguous",
            {"input": "socket", "reason": "ambiguous_socket", "value": selector},
        )
    if ":" in selector:
        target_node, direction, socket_id = graph._split_socket_handle(selector)
        if target_node != node_handle:
            raise resources.ModelingError(
                "invalid_params",
                "socket handle does not belong to the addressed node",
                {"input": "socket", "reason": "socket_node_mismatch", "value": selector},
            )
        if direction != "input":
            raise resources.ModelingError(
                "invalid_params",
                "default values only exist on input sockets",
                {"input": "socket", "reason": "invalid_direction", "value": selector},
            )
        matches = [sock for sock in node.inputs if getattr(sock, "identifier", None) == socket_id]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise resources.ModelingError(
                "invalid_params",
                "input socket identifier " + repr(socket_id) + " is ambiguous",
                {"input": "socket", "reason": "ambiguous_socket", "value": selector},
            )
    raise resources.ModelingError(
        "invalid_params",
        "input socket " + repr(selector) + " was not found on node " + repr(node_handle),
        {"input": "socket", "reason": "unknown_socket", "value": selector},
    )


def _apply_create(op, params, scene):
    scene_obj = resources._scene(scene)
    target = _resolve_ref(params["target"], scene_obj)
    ob = target.block
    obj_ref = target.ref
    before = _probe_state(op, params, scene_obj)
    try:
        handle = graph.create_private_graph(ob, scene=scene_obj, name=params.get("name"))
        tree_ref = resources.validate_ref(handle.tree_ref)
        modifier_ref = resources.validate_ref(handle.modifier_ref)
        post_obj = resources.resolve(obj_ref, scene=scene_obj, check_revision=False).ref
        _require_advance(obj_ref, post_obj)
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects([post_obj], scene_obj)
    gn = {"object_id": obj_ref["id"], "tree_ref": tree_ref, "modifier_ref": modifier_ref}
    return _write_ok([obj_ref], [post_obj], gn, observations, artifacts)


def _apply_add(op, params, scene):
    scene_obj = resources._scene(scene)
    resolved = _resolve_ref(params["target"], scene_obj)
    tree = resolved.block
    tree_ref = resolved.ref
    users = _check_shared_write(tree, tree_ref, scene_obj, params.get("shared") is True, "add_node")
    before = _probe_state(op, params, scene_obj)
    try:
        result = edit_nodes.add_node(tree_ref, params["node_type"], scene=scene_obj)
        new_tree_ref = _require_advance(tree_ref, result.get("tree_ref"))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects(_user_object_refs(users), scene_obj)
    gn = {"node": _compact_added_node(result)}
    return _write_ok([tree_ref], [new_tree_ref], gn, observations, artifacts)


def _apply_property(op, params, scene):
    scene_obj = resources._scene(scene)
    resolved = _resolve_ref(params["target"], scene_obj)
    tree = resolved.block
    tree_ref = resolved.ref
    users = _check_shared_write(tree, tree_ref, scene_obj, params.get("shared") is True, "set_node_prop")
    node = graph._find_node(tree, params["node"])
    prop, choice = params["property"], params["choice"]
    gn = {"node": params["node"], "property": prop, "choice": choice}
    before = _probe_state(op, params, scene_obj)
    try:
        if choice == REMOVED:
            result = edit_nodes.remove_node(tree_ref, params["node"], scene=scene_obj)
        elif choice == DISCONNECTED:
            sources = edit_links.input_sources(tree).get(prop, [])
            if len(sources) != 1:
                raise graph._fail("invalid_params", "input must have exactly one incoming link",
                                  reason="ambiguous_link" if sources else "link_not_found", handle=prop)
            result = edit_links.disconnect(tree_ref, sources[0], prop, scene=scene_obj)
            gn.update({"from": result["from"], "to": result["to"]})
        else:
            _validate_enum_choice(node, prop, choice)
            result = edit_controls.set_node_prop(tree_ref, params["node"], prop, choice, scene=scene_obj)
            gn["choice"] = result["value"]
        new_tree_ref = _require_advance(tree_ref, result.get("tree_ref"))
        if choice in (REMOVED, DISCONNECTED):
            gn.update(_changed_bindings(tree))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects(_user_object_refs(users), scene_obj)
    return _write_ok([tree_ref], [new_tree_ref], gn, observations, artifacts)


def _apply_default(op, params, scene):
    scene_obj = resources._scene(scene)
    resolved = _resolve_ref(params["target"], scene_obj)
    tree = resolved.block
    tree_ref = resolved.ref
    users = _check_shared_write(tree, tree_ref, scene_obj, params.get("shared") is True, "set_socket_default")
    node = graph._find_node(tree, params["node"])
    sock = _resolve_input_socket(node, params["node"], params["socket"])
    before = _probe_state(op, params, scene_obj)
    try:
        result = edit_controls.set_socket_default(
            tree_ref, params["node"], "input", sock.identifier, params["value"], scene=scene_obj
        )
        new_tree_ref = _require_advance(tree_ref, result.get("tree_ref"))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects(_user_object_refs(users), scene_obj)
    gn = {
        "socket": result.get("socket"),
        "socket_id": result.get("socket_id"),
        "name": result.get("name"),
        "value": result.get("value"),
    }
    return _write_ok([tree_ref], [new_tree_ref], gn, observations, artifacts)


def _apply_connect(op, params, scene):
    scene_obj = resources._scene(scene)
    resolved = _resolve_ref(params["target"], scene_obj)
    tree = resolved.block
    tree_ref = resolved.ref
    users = _check_shared_write(tree, tree_ref, scene_obj, params.get("shared") is True, "connect")
    before = _probe_state(op, params, scene_obj)
    try:
        result = edit_links.connect(tree_ref, params["source"], params["destination"], scene=scene_obj)
        new_tree_ref = _require_advance(tree_ref, result.get("tree_ref"))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects(_user_object_refs(users), scene_obj)
    gn = {"from": result.get("from"), "to": result.get("to"), "link": result.get("link"), **_changed_bindings(tree)}
    return _write_ok([tree_ref], [new_tree_ref], gn, observations, artifacts)


def _apply_expose(op, params, scene):
    scene_obj = resources._scene(scene)
    resolved = _resolve_ref(params["target"], scene_obj)
    tree = resolved.block
    tree_ref = resolved.ref
    users = _check_shared_write(tree, tree_ref, scene_obj, params.get("shared") is True, "add_interface_item")
    before = _probe_state(op, params, scene_obj)
    try:
        result = interface.expose_control(
            tree_ref,
            name=params["name"],
            socket_type=params["socket_type"],
            in_out=params["direction"],
            default_value=params.get("default_value"),
            min_value=params.get("minimum"),
            max_value=params.get("maximum"),
            scene=scene_obj,
        )
        new_tree_ref = _require_advance(tree_ref, result.get("tree_ref"))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    seeded = []
    affected = [new_tree_ref]
    for entry in list(result.get("seeded") or [])[:MAX_SEEDED]:
        if not isinstance(entry, dict):
            continue
        seeded.append(
            {"object_id": entry.get("object_id"), "modifier_ref": entry.get("modifier_ref"), "value": entry.get("value")}
        )
        try:
            modifier_ref = resources.validate_ref(entry.get("modifier_ref"))
        except Exception:
            continue
        if modifier_ref["id"] not in {item["id"] for item in affected}:
            affected.append(modifier_ref)
    observations, artifacts = _observe_objects(_user_object_refs(users), scene_obj)
    gn = {"interface": _compact_interface(result), "seeded": seeded}
    return _write_ok([tree_ref], affected, gn, observations, artifacts)


def _apply_attach(op, params, scene):
    scene_obj = resources._scene(scene)
    target = _resolve_ref(params["target"], scene_obj)
    tree_resolved = _resolve_ref(params["tree"], scene_obj)
    ob = target.block
    obj_ref = target.ref
    tree_ref = tree_resolved.ref
    before = _probe_state(op, params, scene_obj)
    try:
        result = graph.attach_object(tree_ref, ob, scene=scene_obj)
        receipt = result.get("receipt") if isinstance(result.get("receipt"), dict) else {}
        new_obj_ref = _require_advance(obj_ref, receipt.get("target"))
        modifier_ref = resources.validate_ref(result.get("modifier_ref"))
        result_tree_ref = resources.validate_ref(result.get("tree_ref"))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects([new_obj_ref], scene_obj)
    gn = {"tree_ref": result_tree_ref, "object_id": result.get("object_id"), "modifier_ref": modifier_ref}
    return _write_ok([obj_ref, tree_ref], [new_obj_ref], gn, observations, artifacts)


def _apply_value(op, params, scene):
    scene_obj = resources._scene(scene)
    target = _resolve_ref(params["target"], scene_obj)
    tree_resolved = _resolve_ref(params["tree"], scene_obj)
    ob = target.block
    obj_ref = target.ref
    tree = tree_resolved.block
    tree_ref = tree_resolved.ref
    user = _instance_user(tree, ob, scene_obj)
    if user is None:
        raise resources.ModelingError(
            "modeling_resource_missing",
            "object has no modifier instance of this graph",
            {"reason": "missing_instance", "object_id": obj_ref["id"], "tree_id": tree_ref["id"]},
        )
    old_modifier_ref = user.get("modifier_ref")
    if not isinstance(old_modifier_ref, dict):
        raise resources.ModelingError(
            "modeling_resource_missing",
            "modifier instance identity is unavailable",
            {"reason": "missing_instance", "object_id": obj_ref["id"]},
        )
    before = _probe_state(op, params, scene_obj)
    try:
        entry = interface.resolve_binding(tree, params["identifier"])
        result = edit_controls.set_control(tree_ref, ob, entry["key"], params["value"], scene=scene_obj)
        new_modifier_ref = _require_advance(old_modifier_ref, result.get("modifier_ref"))
        receipt = revisions.commit_change(obj_ref, ["gn_input:" + params["identifier"]], scene=scene_obj)
        new_obj_ref = _require_advance(obj_ref, receipt.get("target"))
    except resources.ModelingError as error:
        if error.code == "missing_dependency":
            missing = resources.ModelingError("modeling_resource_missing", error.message, error.details)
            failure = _failure_after(op, missing, params, before, scene_obj)
            failure["gn"]["error"]["native"] = error.code
            return failure
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects([new_obj_ref], scene_obj)
    gn = {
        "identifier": params["identifier"],
        "value": result.get("value"),
        "object_id": result.get("object_id"),
        "modifier_ref": new_modifier_ref,
    }
    return _write_ok([obj_ref, tree_ref], [new_obj_ref, new_modifier_ref], gn, observations, artifacts)


_WRITE_HANDLERS = {
    MODELING_GN_CREATE: _apply_create,
    MODELING_GN_ADD: _apply_add,
    MODELING_GN_PROPERTY: _apply_property,
    MODELING_GN_DEFAULT: _apply_default,
    MODELING_GN_CONNECT: _apply_connect,
    MODELING_GN_EXPOSE: _apply_expose,
    MODELING_GN_ATTACH: _apply_attach,
    MODELING_GN_VALUE: _apply_value,
}


def apply_write(op, value, *, scene=None):
    """Apply one declared GN write; only the trusted write guard's protected callback may call this."""
    try:
        params = validate(op, value)
    except resources.ModelingError as error:
        return _failure(op, error, targets=_targets_of(value))
    if op not in WRITE_ACTIONS:
        return _failure(op, resources.ModelingError("invalid_params", "action is not a GN write action"),
                        targets=_targets_of(params))
    handler = _WRITE_HANDLERS[op]
    try:
        return handler(op, params, scene)
    except resources.ModelingError as error:
        return _failure(op, error, targets=_targets_of(params))
    except Exception as error:
        return _failure(op, resources.ModelingError("unsupported", str(error)), targets=_targets_of(params))
