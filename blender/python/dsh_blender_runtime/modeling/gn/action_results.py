# -*- coding: utf-8 -*-
"""Strict JSON, error mapping, unified domain result builders and bounded projections.

Result data is strict JSON only: finite numbers, bounded strings/lists and no raw
bpy objects. Error codes are mapped against the generated declarations so native
codes survive only when declared (input_is_linked, out_of_range) and other
validation codes surface as invalid_params with bounded structured detail under
the gn.error field.
"""

import math
import re

from collections.abc import Mapping

from .. import resources
from . import edit_nodes, graph, interface, report
from .action_inputs import (
    CATALOG_DESCRIPTION_CHARS,
    MAX_CONTROLS,
    MAX_DETAIL,
    MAX_INTERFACES,
    MAX_KEYWORDS,
    MAX_LINKS,
    MAX_NODES,
    MAX_PROP_CHOICES,
    MAX_PROPERTIES,
    MAX_SOCKETS,
    MAX_SOURCES,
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
)

_COUNT_KEYS = (
    "vertices", "edges", "faces", "triangles", "boundary_edges", "loose_edges", "objects", "instances",
)
_DEFAULT_ERRORS = {
    MODELING_GN_CATALOG: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required",
        "session_not_ready", "unsupported", "modeling_resource_missing", "modeling_revision_conflict",
    )),
    MODELING_GN_INSPECT: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required",
        "session_not_ready", "unsupported", "modeling_resource_missing", "modeling_revision_conflict",
    )),
    MODELING_GN_SAMPLE: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required",
        "session_not_ready", "unsupported", "modeling_resource_missing", "modeling_revision_conflict",
        "modeling_coverage_incomplete",
    )),
    MODELING_GN_CREATE: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict",
    )),
    MODELING_GN_ADD: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict",
    )),
    MODELING_GN_PROPERTY: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict",
    )),
    MODELING_GN_DEFAULT: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict", "input_is_linked", "out_of_range",
    )),
    MODELING_GN_CONNECT: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict",
    )),
    MODELING_GN_EXPOSE: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict", "out_of_range",
    )),
    MODELING_GN_ATTACH: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict",
    )),
    MODELING_GN_VALUE: frozenset((
        "invalid_params", "caller_identity_required", "scope_forbidden", "session_required", "session_not_ready",
        "unsupported", "scope_conflict", "modeling_recovery_required", "modeling_resource_missing",
        "modeling_revision_conflict", "out_of_range",
    )),
}
_VALIDATION_CODES = frozenset((
    "invalid_type", "invalid_enum", "non_finite", "invalid_range", "invalid_out_of_range",
    "unknown_field", "missing_field", "empty_string",
))
_ERROR_TEXT_KEYS = (
    "input", "expected", "reason", "dependency", "handle", "property", "identifier", "object_name",
    "tree_id", "object_id", "kind", "operation", "op",
)
_ERROR_NUMBER_KEYS = ("expected_revision", "current_revision", "expected_generation", "current_generation")


def clean_json(value, *, depth=0, max_items=256):
    """Return strict JSON-safe data: finite numbers only, bounded strings and no raw objects."""
    if depth > 8:
        return None
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return int(value)
    if isinstance(value, float):
        number = float(value)
        return number if math.isfinite(number) else None
    if isinstance(value, str):
        return value if len(value) <= MAX_TEXT else value[:MAX_TEXT]
    if isinstance(value, Mapping):
        out = {}
        for index, (key, item) in enumerate(value.items()):
            if index >= max_items:
                break
            if not isinstance(key, str):
                key = str(key)
            if not key:
                continue
            out[key[:128]] = clean_json(item, depth=depth + 1, max_items=max_items)
        return out
    if isinstance(value, (list, tuple)):
        return [clean_json(item, depth=depth + 1, max_items=max_items) for item in list(value)[:max_items]]
    return None


def _clip(text, limit):
    if not isinstance(text, str):
        return ""
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 1)] + "\u2026"


def _declared_errors(op):
    try:
        from ...generated import registry

        row = getattr(registry, "MODELING_ACTIONS", {}).get(op) if isinstance(op, str) else None
        if isinstance(row, dict):
            errors = row.get("errors")
            if isinstance(errors, (list, tuple, set, frozenset)) and all(isinstance(code, str) for code in errors):
                return frozenset(errors)
    except Exception:
        pass
    return _DEFAULT_ERRORS.get(op, frozenset())


def _map_code(op, code):
    if not isinstance(code, str) or not code:
        return "unsupported"
    if code in _declared_errors(op):
        return code
    if code in _VALIDATION_CODES or code in ("input_is_linked", "out_of_range"):
        return "invalid_params"
    return "unsupported"


def _bound_domain(domain):
    if isinstance(domain, Mapping):
        out = {}
        for index, (key, value) in enumerate(domain.items()):
            if index >= 16:
                break
            if not isinstance(key, str):
                continue
            if value is None or isinstance(value, (bool, int, str)):
                out[key[:64]] = value[:128] if isinstance(value, str) else value
            elif isinstance(value, float) and math.isfinite(value):
                out[key[:64]] = value
        return out
    if isinstance(domain, (list, tuple)):
        out = []
        for item in list(domain)[:32]:
            if item is None or isinstance(item, (bool, int)):
                out.append(item)
            elif isinstance(item, float) and math.isfinite(item):
                out.append(item)
            elif isinstance(item, str):
                out.append(item[:64])
        return out
    return None


def _error_gn(op, error, mapped_code):
    details = error.details if isinstance(getattr(error, "details", None), dict) else {}
    info = {"code": mapped_code}
    native = getattr(error, "code", None)
    if isinstance(native, str) and native and native != mapped_code:
        info["native"] = native[:64]
    for key in _ERROR_TEXT_KEYS:
        value = details.get(key)
        if isinstance(value, str) and value:
            info[key] = value[:MAX_TEXT]
    for key in _ERROR_NUMBER_KEYS:
        value = details.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            info[key] = value
    value = details.get("value")
    if isinstance(value, bool):
        info["value"] = value
    elif isinstance(value, str):
        info["value"] = value[:128]
    elif isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value)):
        info["value"] = value
    if "domain" in details:
        bounded = _bound_domain(details["domain"])
        if bounded is not None:
            info["domain"] = bounded
    users = details.get("users")
    if isinstance(users, (list, tuple)):
        info["users"] = [str(item)[:128] for item in list(users)[:MAX_USERS]]
    return clean_json(info)


def _clean_targets(targets):
    refs = []
    seen = set()
    for item in targets or []:
        try:
            ref = resources.validate_ref(item)
        except Exception:
            continue
        if ref["id"] in seen:
            continue
        seen.add(ref["id"])
        refs.append(ref)
    return refs


def _targets_of(value):
    params = value if isinstance(value, dict) else {}
    refs = []
    for key in ("target", "tree"):
        candidate = params.get(key)
        if isinstance(candidate, dict):
            try:
                ref = resources.validate_ref(candidate)
            except Exception:
                continue
            if ref["id"] not in {item["id"] for item in refs}:
                refs.append(ref)
    return refs


def _failure(op, error, *, targets=None, mutated=False):
    if not isinstance(error, resources.ModelingError):
        error = resources.ModelingError("unsupported", str(error) or "modeling GN action failed")
    if mutated:
        code = "modeling_recovery_required"
        scene_changed = "unknown"
        recovery = "needs_recovery"
    else:
        code = _map_code(op, error.code)
        scene_changed = False
        recovery = "rejected_before_write"
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": _clean_targets(targets),
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {"code": code, "scene_changed": scene_changed, "recovery": recovery},
        "gn": {"error": _error_gn(op, error, code)},
    }
    message = error.message if isinstance(error.message, str) else ""
    if message:
        result["detail"] = message[:MAX_DETAIL]
    return clean_json(result)


def _read_ok(targets, gn, *, observations=None, artifacts=None):
    return clean_json(
        {
            "ok": True,
            "committed": False,
            "complete": True,
            "targets": _clean_targets(targets),
            "affected": [],
            "persistence": None,
            "observations": list(observations or []),
            "artifacts": list(artifacts or []),
            "failure": None,
            "gn": gn,
        }
    )


def _write_ok(targets, affected, gn, observations, artifacts):
    return clean_json(
        {
            "ok": True,
            "committed": True,
            "complete": True,
            "targets": _clean_targets(targets),
            "affected": _clean_targets(affected),
            "persistence": None,
            "observations": list(observations or []),
            "artifacts": list(artifacts or []),
            "failure": None,
            "gn": gn,
        }
    )


def _coverage_string(coverage):
    if isinstance(coverage, str):
        return coverage if coverage in ("complete", "partial", "unavailable") else "unavailable"
    if isinstance(coverage, dict):
        if coverage.get("complete") is True:
            return "complete"
        if coverage.get("unknown"):
            return "partial"
        return "unavailable"
    return "unavailable"


def _compact_bounds(bounds):
    if not isinstance(bounds, dict):
        return None
    out = {}
    for key in ("min", "max", "size"):
        raw = bounds.get(key)
        if not isinstance(raw, (list, tuple)) or len(raw) != 3:
            return None
        numbers = []
        for item in raw:
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                return None
            number = float(item)
            if not math.isfinite(number):
                return None
            numbers.append(number)
        out[key] = numbers
    return out


def _compact_observation_data(data):
    if not isinstance(data, dict):
        return {"space": None, "counts": {}, "bounds": None, "empty": False}
    counts = {}
    raw_counts = data.get("counts")
    if isinstance(raw_counts, dict):
        for key in _COUNT_KEYS:
            value = raw_counts.get(key)
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                counts[key] = value
    space = data.get("space")
    return {
        "space": space if isinstance(space, str) and len(space) <= 32 else None,
        "counts": counts,
        "bounds": _compact_bounds(data.get("bounds")),
        "empty": data.get("empty") is True,
    }


def _operator_observation(observation):
    if not isinstance(observation, dict):
        raise resources.ModelingError("unsupported", "observation shape is invalid")
    target = resources.validate_ref(observation.get("target"))
    view = observation.get("view")
    if view not in ("base", "evaluated"):
        raise resources.ModelingError("unsupported", "observation view is invalid")
    digest = observation.get("digest")
    if not isinstance(digest, str) or len(digest) != 64:
        raise resources.ModelingError("unsupported", "observation digest is invalid")
    revision_map = {}
    raw_revisions = observation.get("revisions")
    if isinstance(raw_revisions, dict):
        for resource_id, entry in raw_revisions.items():
            if not isinstance(resource_id, str) or not resources.is_uuid4_lowercase(resource_id):
                continue
            if isinstance(entry, dict):
                if entry.get("status", "live") != "live":
                    continue
                revision = entry.get("revision")
            else:
                revision = entry
            if isinstance(revision, int) and not isinstance(revision, bool) and revision >= 1:
                revision_map[resource_id] = revision
    revision_map[target["id"]] = target["revision"]
    return {
        "target": target,
        "view": view,
        "revisions": revision_map,
        "digest": digest,
        "coverage": _coverage_string(observation.get("coverage")),
        "data": _compact_observation_data(observation.get("data")),
    }


def _artifact(operator_observation):
    return {
        "id": "obs-" + operator_observation["target"]["id"],
        "kind": "observation",
        "reference": operator_observation["digest"],
    }


def _rejection_hint(op, params, error):
    """Select numeric correction facts without copying exception text or scene names."""
    code = error["code"]
    name = error.get("input")
    if not isinstance(name, str) or not re.fullmatch(r"[\w .()\-]{1,80}", name):
        return None
    if re.search(r"secret|token|passwd|password|api[_-]?key|bearer|sk-", name, re.I):
        return None
    hint = {"code": code, "input": name}
    value = params.get("value")
    if op == MODELING_GN_DEFAULT:
        socket = params["socket"]
        hint["handle"] = socket if ":" in socket else edit_nodes.socket_address(params["node"], "input", socket)
    elif op == MODELING_GN_VALUE:
        hint["identifier"] = params["identifier"]
    elif op == MODELING_GN_EXPOSE and name == "default_value":
        value = params.get(name)
    elif op == MODELING_GN_CONNECT and code == "invalid_params" and error.get("native") in ("out_of_range", "invalid_type"):
        hint.update(source=params["source"], handle=params["destination"])
        value = error.get("value")
    else:
        return None
    if type(value) not in (int, float) or not math.isfinite(value):
        return None
    hint["value"] = value
    if code == "input_is_linked" and error.get("handle") == hint.get("handle") and op == MODELING_GN_DEFAULT:
        hint["expected"] = "unlinked_input"
    elif error.get("native") == "invalid_type" and op == MODELING_GN_CONNECT:
        if not isinstance(value, float) or value.is_integer():
            return None
        hint["expected"] = "integer"
    elif (code == "out_of_range" or error.get("native") == "out_of_range") and error.get("value") == value:
        domain = error["domain"]
        bounds = {k: domain[k] for k in ("minimum", "maximum") if type(domain.get(k)) in (int, float)}
        if not (value < bounds.get("minimum", value) or value > bounds.get("maximum", value)):
            return None
        hint["domain"] = bounds
    else:
        return None
    return hint


def rejection_evidence(op, params, domain, post, scene):
    """Read a current instance under the coordinator after verified non-mutation."""
    from .. import dependencies, observe, recovery

    failure = domain["failure"]
    if (domain.get("committed") is not False or domain.get("complete") is not False or domain.get("affected") != []
            or failure.get("scene_changed") is not False or failure.get("recovery") != "rejected_before_write"
            or domain.get("targets") != _targets_of(params)):
        return None
    error = domain["gn"]["error"]
    hint = _rejection_hint(op, params, error)
    if not hint or hint["code"] != failure["code"]:
        return None
    tree_ref = params.get("tree", params["target"])
    tree = resources.resolve(tree_ref, scene=scene, check_revision=True).block
    if graph.read_registry(tree).get("fingerprint") != graph.tree_fingerprint(tree):
        return None
    if op == MODELING_GN_VALUE and interface.resolve_binding(tree, params["identifier"])["name"] != hint["input"]:
        return None
    if op == MODELING_GN_DEFAULT:
        node_id, direction, sock_id = graph._split_socket_handle(hint["handle"])
        node = graph._find_node(tree, node_id)
        sock = graph._find_socket(node, direction, sock_id)
        if edit_nodes._socket_error_name(node, sock) != hint["input"] or bool(sock.is_linked) != (hint["code"] == "input_is_linked"):
            return None
    users = graph.users_of_tree(tree, scene)
    owner = params["target"]["id"] if op == MODELING_GN_VALUE else error.get("object_id")
    if owner:
        users = [u for u in users if u["object_id"] == owner]
    if not users or (owner and len(users) != 1):
        return None
    obj, modifier = users[0]["object_ref"], users[0]["modifier_ref"]
    checked = {item["ref"]["id"]: item for item in post["resources"]}
    for ref in (obj, modifier, params["target"]):
        entry = checked[ref["id"]]
        if entry["ref"] != ref or entry["post_ref"] != ref or not entry["digest"] or entry["digest"] != entry["post_digest"]:
            return None
        recovery.assert_resource_observable(ref, scene=scene)
        resources.resolve(ref, scene=scene, check_revision=True)
    raw = observe.observe(obj, "evaluated", scene=scene, include_normals=False)
    current = dependencies.dependency_vector(obj, scene=scene)
    if raw["revisions"] != current or set(current).intersection(recovery.tainted_resources(scene=scene)):
        return None
    observation = _operator_observation(raw)
    if (observation["coverage"] != "complete" or observation["view"] != "evaluated" or observation["target"] != obj
            or set(current) != set(observation["revisions"])):
        return None
    for ref in (obj, modifier, tree_ref):
        item = current[ref["id"]]
        if any(item[field] != ref[field] for field in ("kind", "generation", "revision")):
            return None
    observation["data"] = {}
    # The bounded text projection must retain all three binding stamps even on deep stacks.
    required = {ref["id"]: ref["revision"] for ref in (obj, tree_ref, modifier)}
    observation["revisions"] = {**required, **observation["revisions"]}
    proof = {"op": op, "targets": _targets_of(params), "modifier": modifier,
             "observations": [observation], "artifacts": [_artifact(observation)]}
    return {"error": hint, "rejection": proof}


def _sample_report(ob, scene):
    try:
        raw = report.evaluated_report(ob, scene=scene)
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None
    realized = raw.get("realized") if isinstance(raw.get("realized"), dict) else {}
    instances = raw.get("instances") if isinstance(raw.get("instances"), dict) else {}
    return {
        "evaluated_type": raw.get("evaluated_type"),
        "domain": raw.get("domain"),
        "base": raw.get("base"),
        "realized": {key: realized.get(key) for key in ("supported", "status", "counts", "bounds", "empty", "reason")},
        "instances": {
            "supported": instances.get("supported"),
            "status": instances.get("status"),
            "count": instances.get("count"),
            "vertices": instances.get("vertices"),
            "edges": instances.get("edges"),
            "faces": instances.get("faces"),
            "bounds": instances.get("bounds"),
            "empty": instances.get("empty"),
            "reason": instances.get("reason"),
            "sources": list(instances.get("sources") or [])[:MAX_SOURCES],
        },
        "totals": raw.get("totals"),
        "domains": raw.get("domains"),
        "coverage": raw.get("coverage"),
        "verdict": raw.get("verdict"),
    }


def _owner_stamp(ref):
    return f"{ref['id']}:{ref['revision']}:{ref['generation']}"


def _binding_page(tree, start=None, *, changed_only=False, controls_only=False, owner=None):
    """Page the same stable interface order across writes, inspect and per-instance reads."""
    registry = graph.read_registry(tree)
    changed = set(registry.get("binding_changes", []))
    entries = registry["interfaces"]
    keys = sorted(entries, key=lambda key: (key not in changed, key))
    if changed_only:
        keys = [key for key in keys if key in changed]
    if controls_only:
        keys = [key for key in keys if entries[key]["in_out"] == "INPUT"]

    def handle(key):
        entry = entries[key]
        if entry["in_out"] == "INPUT":
            return edit_nodes.socket_address(graph.GROUP_INPUT_HANDLE, "output", entry["bpy_id"])
        return edit_nodes.socket_address(graph.GROUP_OUTPUT_HANDLE, "input", entry["bpy_id"])

    offset = 0
    if start is not None:
        matches = [index for index, key in enumerate(keys) if handle(key) == start]
        if len(matches) != 1:
            raise graph._fail("invalid_params", "unknown or ambiguous interface socket", handle=start)
        offset = matches[0]
    end = offset + min(MAX_INTERFACES, MAX_CONTROLS)
    page = {}
    for key in keys[offset:end]:
        entry = entries[key]
        page[key] = {"bpy_identifier": entry["bpy_id"], "identifier": entry.get("binding", key)}
        if key in changed:
            page[key]["binding_changed"] = True
    cursor = {"op": MODELING_GN_INSPECT, "node": handle(keys[end])} if end < len(keys) else None
    if cursor and owner:
        cursor["node"] += "@" + owner
    return page, cursor


def _changed_bindings(tree):
    page, cursor = _binding_page(tree, changed_only=True)
    result = {"interfaces": list(page.values())} if page else {}
    if cursor:
        result["next_inspect"] = cursor
    return result


def _bounded_controls(controls, bindings):
    if not isinstance(controls, dict):
        return {}
    return {entry["identifier"]: controls[key] for key, entry in bindings.items() if key in controls}


def _compact_hit(hit):
    properties = {}
    raw_props = getattr(hit, "properties", None)
    if isinstance(raw_props, Mapping):
        for index, (key, choices) in enumerate(raw_props.items()):
            if index >= MAX_PROPERTIES:
                break
            if not isinstance(key, str):
                continue
            items = []
            for choice in list(choices or [])[:MAX_PROP_CHOICES]:
                items.append(str(choice)[:64])
            properties[key[:64]] = items
    keywords = [str(word)[:64] for word in list(getattr(hit, "keywords", ()) or [])[:MAX_KEYWORDS]]
    return {
        "id": hit.id,
        "label": hit.label,
        "description": _clip(hit.description, CATALOG_DESCRIPTION_CHARS),
        "description_missing": bool(hit.description_missing),
        "category": hit.category,
        "keywords": keywords,
        "properties": properties,
        "score": hit.score,
        "matched_fields": [str(field)[:64] for field in list(hit.matched_fields or [])[:8]],
    }


def _tree_brief(tree_ref, tree):
    return {
        "id": tree_ref["id"],
        "revision": tree_ref["revision"],
        "generation": tree_ref["generation"],
        "name": getattr(tree, "name", ""),
        "fingerprint": graph.read_registry(tree).get("fingerprint"),
    }


def _compact_node_detail(detail):
    def sockets(items):
        rows = []
        raw = list(items or [])
        for sock in raw[:MAX_SOCKETS]:
            rows.append(
                {
                    "handle": sock.get("handle"),
                    "id": sock.get("id"),
                    "name": sock.get("name"),
                    "type": sock.get("type"),
                    "kind": sock.get("kind"),
                    "direction": sock.get("direction"),
                    "index": sock.get("index"),
                    "enabled": bool(sock.get("enabled", True)),
                    "multi_input": bool(sock.get("multi_input", False)),
                    "linked": bool(sock.get("linked", False)),
                    "default": sock.get("default"),
                }
            )
        return rows, len(raw) > MAX_SOCKETS

    inputs = list(detail.get("inputs") or [])
    outputs = list(detail.get("outputs") or [])
    props = detail.get("props") if isinstance(detail.get("props"), Mapping) else {}
    props_out = {}
    for key in list(props)[:MAX_PROPERTIES]:
        props_out[str(key)[:64]] = props[key]
    inputs_out, inputs_cut = sockets(inputs)
    outputs_out, outputs_cut = sockets(outputs)
    return {
        "handle": detail.get("handle"),
        "type": detail.get("type"),
        "name": detail.get("name"),
        "label": detail.get("label") or "",
        "props": props_out,
        "inputs": inputs_out,
        "outputs": outputs_out,
        "truncated": {"inputs": inputs_cut, "outputs": outputs_cut, "props": len(props) > MAX_PROPERTIES},
    }


def _compact_graph_nodes(state):
    nodes = []
    for node in state.get("nodes", []):
        handle = node.get("handle")
        if not isinstance(handle, str) or not handle:
            continue
        sockets_in = [
            edit_nodes.socket_address(handle, "input", sock["id"])
            for sock in node.get("inputs", [])
            if isinstance(sock.get("id"), str)
        ]
        sockets_out = [
            edit_nodes.socket_address(handle, "output", sock["id"])
            for sock in node.get("outputs", [])
            if isinstance(sock.get("id"), str)
        ]
        nodes.append(
            {
                "handle": handle,
                "type": node.get("type"),
                "name": node.get("name"),
                "label": node.get("label") or "",
                "inputs": sockets_in[:MAX_SOCKETS],
                "outputs": sockets_out[:MAX_SOCKETS],
            }
        )
    return nodes


def _compact_graph_links(state):
    links = []
    for link in state.get("links", []):
        start, end = link.get("from"), link.get("to")
        if not (isinstance(start, list) and len(start) == 2 and isinstance(end, list) and len(end) == 2):
            continue
        links.append(
            {
                "from": edit_nodes.socket_address(start[0], "output", start[1]),
                "to": edit_nodes.socket_address(end[0], "input", end[1]),
            }
        )
    return links


def _compact_graph_interfaces(tree, scene, bindings):
    described = {item["identifier"]: item for item in interface.describe_controls(tree, scene=scene)}
    interfaces = []
    fields = ("name", "socket_type", "type", "in_out", "default", "min", "max", "range", "description", "supported")
    for key, binding in bindings.items():
        interfaces.append({**binding, **{field: described[key].get(field) for field in fields}})
    return interfaces, len(described)


def _compact_graph_users(tree, scene, bindings, owner):
    try:
        raw_users = graph.users_of_tree(tree, scene)
    except Exception:
        raw_users = []
    if owner is not None:
        focused = [u for u in raw_users if u.get("object_ref") and _owner_stamp(u["object_ref"]) == owner]
        if len(focused) != 1:
            raise graph._fail("modeling_revision_conflict", "sample owner is missing, ambiguous or stale")
        raw_users = focused
    users = []
    for user in list(raw_users)[:MAX_USERS]:
        controls = user.get("controls") if isinstance(user.get("controls"), dict) else {}
        users.append(
            {
                "object_id": user.get("object_id"),
                "object_name": user.get("object_name"),
                "modifier_ref": user.get("modifier_ref"),
                "modifier_uid": user.get("modifier_uid"),
                "modifier_name": user.get("modifier_name"),
                "controls": _bounded_controls(controls, bindings),
            }
        )
    return users, len(raw_users)


def _compact_graph(tree, tree_ref, scene, start=None):
    state = graph.tree_state(tree)
    nodes = _compact_graph_nodes(state)
    links = _compact_graph_links(state)
    owner = None
    if start and "@" in start:
        start, owner = start.split("@", 1)
    bindings, cursor = _binding_page(tree, start, controls_only=owner is not None, owner=owner)
    interfaces, interface_count = _compact_graph_interfaces(tree, scene, bindings)
    users, user_count = _compact_graph_users(tree, scene, bindings, owner)
    return {
        **({"next_inspect": cursor} if cursor else {}),
        "tree": _tree_brief(tree_ref, tree),
        "nodes": nodes[:MAX_NODES],
        "links": links[:MAX_LINKS],
        "interfaces": interfaces,
        "users": users,
        "counts": {
            "nodes": len(nodes),
            "links": len(links),
            "interfaces": interface_count,
            "users": user_count,
        },
        "truncated": {
            "nodes": len(nodes) > MAX_NODES,
            "links": len(links) > MAX_LINKS,
            "interfaces": cursor is not None,
            "users": user_count > MAX_USERS,
        },
    }


def _compact_added_node(result):
    sockets = result.get("sockets") if isinstance(result.get("sockets"), dict) else {}
    inputs = list(sockets.get("inputs") or [])
    outputs = list(sockets.get("outputs") or [])

    def rows(items):
        out = []
        for sock in items[:MAX_SOCKETS]:
            out.append(
                {
                    "handle": sock.get("handle"),
                    "id": sock.get("id"),
                    "name": sock.get("name"),
                    "type": sock.get("type"),
                    "linked": bool(sock.get("linked", False)),
                }
            )
        return out

    return {
        "handle": result.get("handle"),
        "type": result.get("type"),
        "name": result.get("name"),
        "label": sockets.get("label") or result.get("label") or "",
        "inputs": rows(inputs),
        "outputs": rows(outputs),
        "truncated": {"inputs": len(inputs) > MAX_SOCKETS, "outputs": len(outputs) > MAX_SOCKETS},
    }


def _compact_interface(result):
    return {
        "identifier": result.get("identifier"),
        "bpy_identifier": result.get("bpy_identifier"),
        "name": result.get("name"),
        "socket_type": result.get("socket_type"),
        "direction": result.get("in_out"),
        "default_value": result.get("default_value"),
        "min_value": result.get("min_value"),
        "max_value": result.get("max_value"),
    }
