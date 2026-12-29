# -*- coding: utf-8 -*-
"""Strict JSON, error mapping, unified domain result builders and bounded projections.

Result data is strict JSON only: finite numbers, bounded strings/lists and no raw
bpy objects. Error codes are mapped against the generated declarations so native
codes survive only when declared (input_is_linked, out_of_range) and other
validation codes surface as invalid_params with bounded structured detail under
the gn.error field.
"""

import math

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
    "tree_id", "kind", "operation", "op",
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


def _bounded_controls(controls):
    if not isinstance(controls, dict):
        return {}
    out = {}
    for key, value in list(controls.items())[:MAX_CONTROLS]:
        if isinstance(key, str):
            out[key] = value
    return out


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


def _compact_graph_interfaces(tree, scene):
    try:
        described = interface.describe_controls(tree, scene=scene)
    except Exception:
        described = []
    interfaces = []
    for entry in list(described)[:MAX_INTERFACES]:
        interfaces.append(
            {
                key: entry.get(key)
                for key in (
                    "identifier", "bpy_identifier", "name", "socket_type", "type", "in_out",
                    "default", "min", "max", "range", "description", "supported",
                )
            }
        )
    return interfaces, len(described)


def _compact_graph_users(tree, scene):
    try:
        raw_users = graph.users_of_tree(tree, scene)
    except Exception:
        raw_users = []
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
                "controls": _bounded_controls(controls),
            }
        )
    return users, len(raw_users)


def _compact_graph(tree, tree_ref, scene):
    state = graph.tree_state(tree)
    nodes = _compact_graph_nodes(state)
    links = _compact_graph_links(state)
    interfaces, interface_count = _compact_graph_interfaces(tree, scene)
    users, user_count = _compact_graph_users(tree, scene)
    return {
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
            "interfaces": interface_count > MAX_INTERFACES,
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
