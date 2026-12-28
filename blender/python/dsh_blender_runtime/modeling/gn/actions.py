# -*- coding: utf-8 -*-
"""Geometry Nodes action semantics for the trusted modeling kernel.

This module is the Python body of the eleven declared modeling_gn_* actions.
Importing it never imports bpy: validate() is pure, execute_read() only reads the
live runtime and apply_write() is only invoked inside the trusted write guard's
protected callback (this module registers no alternate write path). Results keep
the unified modeling domain shape used by modeling.actions.dispatch
(ok/committed/complete/targets/affected/persistence/observations/artifacts/
failure) and place bounded action content strictly under the gn field as strict
JSON. Writes report the old input targets and real current affected references
whose revisions advanced, plus applicable evaluated observation references.
"""

import json
import math

from collections.abc import Mapping

from .. import observe, resources, revisions
from . import catalog, edit_controls, edit_links, edit_nodes, graph, interface, report

MODELING_GN_CATALOG = "modeling_gn_catalog"
MODELING_GN_INSPECT = "modeling_gn_inspect"
MODELING_GN_SAMPLE = "modeling_gn_sample"
MODELING_GN_CREATE = "modeling_gn_create"
MODELING_GN_ADD = "modeling_gn_add"
MODELING_GN_PROPERTY = "modeling_gn_property"
MODELING_GN_DEFAULT = "modeling_gn_default"
MODELING_GN_CONNECT = "modeling_gn_connect"
MODELING_GN_EXPOSE = "modeling_gn_expose"
MODELING_GN_ATTACH = "modeling_gn_attach"
MODELING_GN_VALUE = "modeling_gn_value"

READ_ACTIONS = (MODELING_GN_CATALOG, MODELING_GN_INSPECT, MODELING_GN_SAMPLE)
WRITE_ACTIONS = (
    MODELING_GN_CREATE,
    MODELING_GN_ADD,
    MODELING_GN_PROPERTY,
    MODELING_GN_DEFAULT,
    MODELING_GN_CONNECT,
    MODELING_GN_EXPOSE,
    MODELING_GN_ATTACH,
    MODELING_GN_VALUE,
)
ACTION_NAMES = READ_ACTIONS + WRITE_ACTIONS
SHARED_WRITE_ACTIONS = frozenset(
    (MODELING_GN_ADD, MODELING_GN_PROPERTY, MODELING_GN_DEFAULT, MODELING_GN_CONNECT, MODELING_GN_EXPOSE)
)

EXPOSE_SOCKET_TYPES = ("NodeSocketInt", "NodeSocketFloat", "NodeSocketGeometry")
EXPOSE_DIRECTIONS = ("INPUT", "OUTPUT")

CATALOG_LIMIT = 12
CATALOG_DESCRIPTION_CHARS = 240
MAX_PROPERTIES = 8
MAX_PROP_CHOICES = 16
MAX_KEYWORDS = 12
MAX_TEXT = 512
MAX_DETAIL = 300
MAX_NODES = 48
MAX_LINKS = 64
MAX_INTERFACES = 24
MAX_USERS = 12
MAX_SOCKETS = 32
MAX_OBSERVATIONS = 8
MAX_SEEDED = 24
MAX_SOURCES = 8
MAX_CONTROLS = 24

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


# ── strict JSON and bounded helpers ───────────────────────────────────────────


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


def is_gn_action(op):
    return isinstance(op, str) and op in ACTION_NAMES


def is_read_action(op):
    return isinstance(op, str) and op in READ_ACTIONS


def is_write_action(op):
    return isinstance(op, str) and op in WRITE_ACTIONS


# ── pure argument validation ──────────────────────────────────────────────────


def _check_keys(args, required, optional=()):
    keys = set(args)
    required_set = set(required)
    optional_set = set(optional)
    missing = sorted(required_set - keys)
    extra = sorted(keys - required_set - optional_set)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared GN action schema",
            {"missing": missing, "extra": extra},
        )


def _expect_text(value, label):
    if not isinstance(value, str) or not value.strip():
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a non-empty string",
            {"input": label, "expected": "nonempty text"},
        )
    return value


def _expect_bool(value, label):
    if not isinstance(value, bool):
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a boolean",
            {"input": label, "expected": "boolean"},
        )
    return value


def _expect_number(value, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a finite number",
            {"input": label, "expected": "finite number"},
        )
    if isinstance(value, float) and not math.isfinite(value):
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a finite number",
            {"input": label, "expected": "finite number"},
        )
    return value if isinstance(value, int) else float(value)


def _expect_ref(value, label, kind):
    try:
        ref = resources.validate_ref(value)
    except resources.ModelingError as error:
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a " + kind + " resource reference: " + error.message,
            {"input": label, "expected": kind},
        ) from None
    if ref["kind"] != kind:
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a " + kind + " resource reference",
            {"input": label, "expected": kind, "kind": ref["kind"]},
        )
    return ref


def _optional_shared(args, params):
    if "shared" in args:
        params["shared"] = _expect_bool(args["shared"], "shared")
    return params


def _validate_catalog(args):
    _check_keys(args, (), ("query",))
    params = {}
    if "query" in args:
        params["query"] = _expect_text(args["query"], "query")
    return params


def _validate_inspect(args):
    _check_keys(args, ("target",), ("node",))
    params = {"target": _expect_ref(args["target"], "target", "node_tree")}
    if "node" in args:
        params["node"] = _expect_text(args["node"], "node")
    return params


def _validate_sample(args):
    _check_keys(args, ("target", "tree"))
    return {
        "target": _expect_ref(args["target"], "target", "object"),
        "tree": _expect_ref(args["tree"], "tree", "node_tree"),
    }


def _validate_create(args):
    _check_keys(args, ("target",), ("name",))
    params = {"target": _expect_ref(args["target"], "target", "object")}
    if "name" in args:
        params["name"] = _expect_text(args["name"], "name")
    return params


def _validate_add(args):
    _check_keys(args, ("target", "node_type"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "node_type": _expect_text(args["node_type"], "node_type"),
    }
    return _optional_shared(args, params)


def _validate_property(args):
    _check_keys(args, ("target", "node", "property", "choice"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "node": _expect_text(args["node"], "node"),
        "property": _expect_text(args["property"], "property"),
        "choice": _expect_text(args["choice"], "choice"),
    }
    return _optional_shared(args, params)


def _validate_default(args):
    _check_keys(args, ("target", "node", "socket", "value"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "node": _expect_text(args["node"], "node"),
        "socket": _expect_text(args["socket"], "socket"),
        "value": _expect_number(args["value"], "value"),
    }
    return _optional_shared(args, params)


def _validate_connect(args):
    _check_keys(args, ("target", "source", "destination"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "source": _expect_text(args["source"], "source"),
        "destination": _expect_text(args["destination"], "destination"),
    }
    return _optional_shared(args, params)


def _validate_expose(args):
    _check_keys(args, ("target", "name", "socket_type", "direction"), ("default_value", "minimum", "maximum", "shared"))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "name": _expect_text(args["name"], "name"),
    }
    socket_type = args["socket_type"]
    if socket_type not in EXPOSE_SOCKET_TYPES:
        raise resources.ModelingError(
            "invalid_params",
            "socket_type must be one of " + repr(list(EXPOSE_SOCKET_TYPES)),
            {"input": "socket_type", "expected": "declared socket type", "domain": list(EXPOSE_SOCKET_TYPES)},
        )
    direction = args["direction"]
    if direction not in EXPOSE_DIRECTIONS:
        raise resources.ModelingError(
            "invalid_params",
            "direction must be one of " + repr(list(EXPOSE_DIRECTIONS)),
            {"input": "direction", "expected": "declared direction", "domain": list(EXPOSE_DIRECTIONS)},
        )
    params["socket_type"] = socket_type
    params["direction"] = direction
    numeric = {}
    for key in ("default_value", "minimum", "maximum"):
        if key in args:
            numeric[key] = _expect_number(args[key], key)
    if socket_type == "NodeSocketGeometry":
        if direction == "INPUT":
            raise resources.ModelingError(
                "invalid_params",
                "geometry interfaces can only be exposed as OUTPUT",
                {"input": "socket_type", "reason": "unsupported_control_type", "value": socket_type,
                 "domain": list(EXPOSE_SOCKET_TYPES)},
            )
        for key in ("default_value", "minimum", "maximum"):
            if key in numeric:
                raise resources.ModelingError(
                    "invalid_params",
                    "geometry interfaces do not accept " + key,
                    {"input": key, "reason": "unsupported_default"},
                )
    params.update(numeric)
    return _optional_shared(args, params)


def _validate_attach(args):
    _check_keys(args, ("target", "tree"))
    return {
        "target": _expect_ref(args["target"], "target", "object"),
        "tree": _expect_ref(args["tree"], "tree", "node_tree"),
    }


def _validate_value(args):
    _check_keys(args, ("target", "tree", "identifier", "value"))
    return {
        "target": _expect_ref(args["target"], "target", "object"),
        "tree": _expect_ref(args["tree"], "tree", "node_tree"),
        "identifier": _expect_text(args["identifier"], "identifier"),
        "value": _expect_number(args["value"], "value"),
    }


_VALIDATORS = {
    MODELING_GN_CATALOG: _validate_catalog,
    MODELING_GN_INSPECT: _validate_inspect,
    MODELING_GN_SAMPLE: _validate_sample,
    MODELING_GN_CREATE: _validate_create,
    MODELING_GN_ADD: _validate_add,
    MODELING_GN_PROPERTY: _validate_property,
    MODELING_GN_DEFAULT: _validate_default,
    MODELING_GN_CONNECT: _validate_connect,
    MODELING_GN_EXPOSE: _validate_expose,
    MODELING_GN_ATTACH: _validate_attach,
    MODELING_GN_VALUE: _validate_value,
}


def validate(op, value):
    """Side-effect-free validation of declared GN fields and kinds; raises ModelingError."""
    if not isinstance(op, str) or op not in _VALIDATORS:
        raise resources.ModelingError(
            "unsupported",
            "unsupported modeling GN action",
            {"input": "op", "op": op[:64] if isinstance(op, str) else type(op).__name__},
        )
    if not isinstance(value, dict):
        raise resources.ModelingError(
            "invalid_params",
            "modeling GN input must be an object",
            {"input": "value", "expected": "object"},
        )
    return _VALIDATORS[op](value)


# ── error mapping and unified domain results ──────────────────────────────────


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


# ── observations ──────────────────────────────────────────────────────────────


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
    return _read_ok([], gn)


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


def _compact_graph(tree, tree_ref, scene):
    state = graph.tree_state(tree)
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
    return {
        "tree": _tree_brief(tree_ref, tree),
        "nodes": nodes[:MAX_NODES],
        "links": links[:MAX_LINKS],
        "interfaces": interfaces,
        "users": users,
        "counts": {
            "nodes": len(nodes),
            "links": len(links),
            "interfaces": len(described),
            "users": len(raw_users),
        },
        "truncated": {
            "nodes": len(nodes) > MAX_NODES,
            "links": len(links) > MAX_LINKS,
            "interfaces": len(described) > MAX_INTERFACES,
            "users": len(raw_users) > MAX_USERS,
        },
    }


def _read_inspect(params, scene):
    scene_obj = resources._scene(scene)
    resolved = _resolve_ref(params["target"], scene_obj)
    tree = resolved.block
    tree_ref = resolved.ref
    node_handle = params.get("node")
    if node_handle is not None:
        detail = edit_nodes.query_node(tree_ref, node_handle, scene=scene_obj)
        gn = {"tree": _tree_brief(tree_ref, tree), "node": _compact_node_detail(detail)}
    else:
        gn = _compact_graph(tree, tree_ref, scene_obj)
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
    gn = {
        "tree": {"id": tree_ref["id"], "revision": tree_ref["revision"], "generation": tree_ref["generation"]},
        "sample": {
            "view": compact["view"],
            "digest": compact["digest"],
            "coverage": compact["coverage"],
            "controls": _bounded_controls(controls),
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
    _validate_enum_choice(node, params["property"], params["choice"])
    before = _probe_state(op, params, scene_obj)
    try:
        result = edit_controls.set_node_prop(
            tree_ref, params["node"], params["property"], params["choice"], scene=scene_obj
        )
        new_tree_ref = _require_advance(tree_ref, result.get("tree_ref"))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects(_user_object_refs(users), scene_obj)
    gn = {"node": params["node"], "property": params["property"], "choice": result.get("value")}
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
    gn = {"from": result.get("from"), "to": result.get("to"), "link": result.get("link")}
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
        result = graph.set_instance_control(tree_ref, ob, params["identifier"], params["value"], scene=scene_obj)
        new_modifier_ref = _require_advance(old_modifier_ref, result.get("modifier_ref"))
        receipt = revisions.commit_change(obj_ref, ["gn_input:" + params["identifier"]], scene=scene_obj)
        new_obj_ref = _require_advance(obj_ref, receipt.get("target"))
    except resources.ModelingError as error:
        return _failure_after(op, error, params, before, scene_obj)
    except Exception as error:
        return _failure_after(op, resources.ModelingError("unsupported", str(error)), params, before, scene_obj)
    observations, artifacts = _observe_objects([new_obj_ref], scene_obj)
    gn = {
        "identifier": result.get("identifier"),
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
