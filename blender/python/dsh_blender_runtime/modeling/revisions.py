# -*- coding: utf-8 -*-
"""Committed resource revisions and metadata-vs-geometry write discrimination.

Revisions advance only after a committed, geometry-relevant state transition. A
metadata-only write is acknowledged without bumping the revision, so cached
observations do not go stale for renames or display-only properties. Every commit
receipt carries the target's real dependency vector. Importing this module does not
import bpy.
"""

import json

from . import checkpoint, dependencies, resources

FENCE_NAMESPACE = "dsh_modeling_fence"
FENCE_VERSION = 1
FENCE_HISTORY_LIMIT = 64

METADATA_FIELDS = {
    "object": frozenset(
        (
            "name",
            "custom_properties",
            "color",
            "display_type",
            "show_name",
            "show_axis",
            "show_wire",
            "show_all_edges",
            "show_in_front",
            "show_texture_space",
            "display_bounds_type",
            "hide_select",
            "select",
            "use_fake_user",
            "use_extra_user",
            "empty_display_type",
            "empty_display_size",
        )
    ),
    "mesh": frozenset(("name", "custom_properties", "use_fake_user", "use_extra_user", "preview")),
    "material": frozenset(("name", "custom_properties", "use_fake_user", "use_extra_user", "preview", "pass_index")),
    "modifier": frozenset(
        ("name", "custom_properties", "show_expanded", "show_in_editmode", "show_on_cage", "use_pin_to_last")
    ),
    "node_tree": frozenset(("name", "custom_properties", "use_fake_user", "use_extra_user", "preview")),
    "scene_setting": frozenset(("name", "custom_properties")),
}


def metadata_fields(kind):
    """Return the sorted metadata-only field names for a resource kind."""
    if kind not in resources.KINDS:
        raise resources.ModelingError("invalid_params", "unknown resource kind", {"kind": kind})
    return tuple(sorted(METADATA_FIELDS[kind]))


def _normalize_fields(fields):
    if isinstance(fields, (str, bytes)) or fields is None:
        raise resources.ModelingError("invalid_params", "changed fields must be an iterable of names")
    try:
        items = list(fields)
    except TypeError as error:
        raise resources.ModelingError("invalid_params", "changed fields must be an iterable of names") from error
    normalized = []
    for field in items:
        if not isinstance(field, str) or not field:
            raise resources.ModelingError("invalid_params", "field names must be non-empty strings", {"field": field})
        if field not in normalized:
            normalized.append(field)
    return normalized


def classify_fields(kind, fields):
    """Split changed field names into geometry-relevant and metadata-only groups."""
    if kind not in resources.KINDS:
        raise resources.ModelingError("invalid_params", "unknown resource kind", {"kind": kind})
    normalized = _normalize_fields(fields)
    metadata_names = METADATA_FIELDS[kind]
    metadata = sorted(field for field in normalized if field in metadata_names)
    relevant = sorted(field for field in normalized if field not in metadata_names)
    return {"kind": kind, "relevant": relevant, "metadata": metadata}


def commit_decision(kind, changed_fields):
    """Decide whether a write advances the committed revision; unknown fields are relevant."""
    classified = classify_fields(kind, changed_fields)
    relevant = classified["relevant"]
    metadata = classified["metadata"]
    return {
        "kind": kind,
        "advance": bool(relevant),
        "ignored": not relevant,
        "metadata_only": bool(metadata) and not relevant,
        "relevant": relevant,
        "metadata": metadata,
    }


def _update_revision(resolved, new_revision):
    kind = resolved.ref["kind"]
    if kind == "modifier":
        mapping = resources._read_modifier_map(resolved.owner)
        key = str(getattr(resolved.block, "persistent_uid", None))
        record = mapping.get(key)
        if record is None or record["id"] != resolved.ref["id"]:
            raise resources.ModelingError("modeling_resource_missing", "modifier mapping is missing")
        updated = dict(record)
        updated["revision"] = new_revision
        mapping[key] = updated
        resources._write_modifier_map(resolved.owner, mapping)
        return
    record = dict(resolved.record)
    record["revision"] = new_revision
    resources._write_namespace(resolved.block, record)


def _sync_name(scene, resolved):
    index = resources._load_index(scene)
    entry = index.entry(resolved.ref["id"])
    if entry is None or entry["status"] != "live":
        return
    current_name = getattr(resolved.block, "name", "")
    if entry.get("name") != current_name:
        entry["name"] = current_name
        resources._save_index(scene, index)


_FENCE_STATES = {}


def _scene_key(scene):
    try:
        return int(scene.as_pointer())
    except AttributeError:
        return id(scene)


def _fence_state(scene):
    key = _scene_key(scene)
    state = _FENCE_STATES.get(key)
    if state is None:
        state = {"version": FENCE_VERSION, "fingerprints": {}, "history": []}
        _FENCE_STATES[key] = state
    return state


def _strip_names(value):
    if isinstance(value, dict):
        return {key: _strip_names(item) for key, item in value.items() if key != "name"}
    if isinstance(value, list):
        return [_strip_names(item) for item in value]
    return value


def _clean_fingerprint_state(kind, state):
    metadata = METADATA_FIELDS.get(kind, frozenset())
    if isinstance(state, dict):
        state = {key: value for key, value in state.items() if key not in metadata}
    return _strip_names(state)


def _resource_fingerprint(resolved, scene):
    kind = resolved.ref["kind"]
    if kind == "mesh":
        return checkpoint._mesh_digest(resolved.block)
    if kind == "object":
        state = checkpoint._object_digest_state(checkpoint._object_snapshot(resolved.block, scene))
    elif kind == "modifier":
        mapping = resources._read_modifier_map(resolved.owner)
        state = checkpoint._modifier_digest_state(
            checkpoint._modifier_snapshot(resolved.block, resolved.owner, mapping, scene)
        )
    elif kind == "material":
        state = checkpoint._material_snapshot(resolved.block, scene)
    elif kind == "node_tree":
        state = checkpoint._node_tree_snapshot(resolved.block, scene)
    else:
        state = checkpoint._scene_setting_snapshot(resolved.block)
    return checkpoint.canonical_digest(_clean_fingerprint_state(kind, state))


def _fingerprint_entry(live_ref, fingerprint):
    return {
        "kind": live_ref["kind"],
        "generation": live_ref["generation"],
        "revision": live_ref["revision"],
        "fingerprint": fingerprint,
    }


def _store_live_baseline(scene, state, ref):
    try:
        resolved = resources.resolve(ref, scene=scene, check_revision=False)
        fingerprint = _resource_fingerprint(resolved, scene)
    except resources.ModelingError:
        return False
    live_ref = resolved.ref
    entry = _fingerprint_entry(live_ref, fingerprint)
    if state["fingerprints"].get(live_ref["id"]) == entry:
        return False
    state["fingerprints"][live_ref["id"]] = entry
    return True


def _live_ref_for_id(scene, index, resource_id):
    entry = index.entry(resource_id)
    if entry is None or entry["status"] != "live":
        return None
    probe = resources.make_ref(resource_id, entry["kind"], 1, entry["generation"])
    try:
        return resources.resolve(probe, scene=scene, check_revision=False)
    except resources.ModelingError:
        return None


def _record_fence_history(state, *, event, source, changed, affected, checked, read_only, reason=None):
    entry = {
        "event": event,
        "sequence": len(state["history"]) + 1,
        "source": source,
        "read_only": bool(read_only),
        "changed": list(changed),
        "affected": list(affected),
        "checked": int(checked),
    }
    if reason is not None:
        entry["reason"] = reason
    state["history"].append(entry)
    overflow = len(state["history"]) - FENCE_HISTORY_LIMIT
    if overflow > 0:
        del state["history"][:overflow]


def _affected_ids(scene, changed_refs):
    affected = set()
    for ref in changed_refs:
        affected.add(ref["id"])
        try:
            for dependent in dependencies.dependents_of(ref, scene=scene, recursive=True):
                affected.add(dependent["id"])
        except resources.ModelingError:
            continue
    return sorted(affected)


def _sync_one(scene, state, resolved):
    live_ref = resolved.ref
    fingerprint = _resource_fingerprint(resolved, scene)
    baseline = state["fingerprints"].get(live_ref["id"])
    if not isinstance(baseline, dict) or (
        baseline.get("kind") != live_ref["kind"]
        or baseline.get("generation") != live_ref["generation"]
    ):
        state["fingerprints"][live_ref["id"]] = _fingerprint_entry(live_ref, fingerprint)
        return None, True
    if baseline.get("fingerprint") != fingerprint:
        new_revision = live_ref["revision"] + 1
        _update_revision(resolved, new_revision)
        new_ref = resources.make_ref(
            live_ref["id"], live_ref["kind"], new_revision, live_ref["generation"]
        )
        state["fingerprints"][live_ref["id"]] = _fingerprint_entry(new_ref, fingerprint)
        return new_ref, True
    if baseline.get("revision") != live_ref["revision"]:
        state["fingerprints"][live_ref["id"]] = _fingerprint_entry(live_ref, fingerprint)
        return None, True
    return None, False


def sync_external_changes(*, scene=None, source="external", record_history=False, reason=None):
    """Detect direct script edits by fingerprint and advance only changed revisions."""
    scene = resources._scene(scene)
    from . import recovery

    state = _fence_state(scene)
    index = resources._load_index(scene)
    # An unverified write is not a committed external edit. Keep its old baseline.
    pending = set(recovery.tainted_resources(scene=scene))
    changed_refs = []
    checked = 0
    for resource_id in sorted(index.live_ids()):
        if resource_id in pending:
            continue
        resolved = _live_ref_for_id(scene, index, resource_id)
        if resolved is None:
            continue
        checked += 1
        try:
            new_ref, _touched = _sync_one(scene, state, resolved)
        except resources.ModelingError:
            continue
        if new_ref is not None:
            changed_refs.append(new_ref)
    changed = sorted(ref["id"] for ref in changed_refs)
    affected = _affected_ids(scene, changed_refs)
    read_only = not changed
    if changed or record_history:
        _record_fence_history(
            state,
            event="external_fence" if record_history else "external_change",
            source=source,
            changed=changed,
            affected=affected,
            checked=checked,
            read_only=read_only,
            reason=reason,
        )
    return {
        "ok": True,
        "external_change_detected": bool(changed),
        "read_only": read_only,
        "changed": changed,
        "affected": affected,
        "checked": checked,
        "source": source,
    }


def publish_external_fence(*, scene=None, source="blender_py", reason=None):
    """Publish the post-script external-change fence and record only bypass facts."""
    if not isinstance(source, str) or not source.strip():
        raise resources.ModelingError("invalid_params", "fence source must be non-empty")
    if reason is not None and (not isinstance(reason, str) or not reason.strip()):
        raise resources.ModelingError("invalid_params", "fence reason must be non-empty")
    return sync_external_changes(
        scene=scene,
        source=source.strip(),
        record_history=True,
        reason=reason.strip() if isinstance(reason, str) else None,
    )


def external_fence_state(*, scene=None):
    """Read-only copy of session fence baselines and append-only bypass history."""
    scene = resources._scene(scene)
    return json.loads(json.dumps(_fence_state(scene), sort_keys=True))


def _refresh_after_write(scene, new_ref):
    state = _fence_state(scene)
    _store_live_baseline(scene, state, new_ref)
    try:
        dependents = dependencies.dependents_of(new_ref, scene=scene, recursive=True)
    except resources.ModelingError:
        dependents = []
    for dependent in dependents:
        _store_live_baseline(scene, state, dependent)


def remember_observation_baselines(ref, *, scene=None):
    """Record session fingerprints for the observed target and its live dependencies."""
    scene = resources._scene(scene)
    state = _fence_state(scene)
    _store_live_baseline(scene, state, ref)
    try:
        vector = dependencies.dependency_vector(ref, scene=scene)
    except resources.ModelingError:
        vector = {}
    for resource_id, meta in vector.items():
        if not isinstance(meta, dict) or meta.get("status", "live") != "live":
            continue
        candidate = resources.make_ref(
            resource_id,
            meta.get("kind", "object"),
            meta.get("revision", 1),
            meta.get("generation", 0),
        )
        _store_live_baseline(scene, state, candidate)


def commit_change(ref, changed_fields, *, scene=None):
    """Commit a write to a resource and return a receipt with its real dependency vector."""
    scene = resources._scene(scene)
    from . import recovery

    recovery.assert_resource_writable(ref, scene=scene)
    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    decision = commit_decision(resolved.ref["kind"], changed_fields)
    if "name" in decision["metadata"]:
        _sync_name(scene, resolved)
    if decision["advance"]:
        new_revision = resolved.ref["revision"] + 1
        _update_revision(resolved, new_revision)
        new_ref = resources.make_ref(
            resolved.ref["id"],
            resolved.ref["kind"],
            new_revision,
            resolved.ref["generation"],
        )
    else:
        new_ref = resolved.ref
    _refresh_after_write(scene, new_ref)
    vector = dependencies.dependency_vector(new_ref, scene=scene)
    return {
        "ok": True,
        "target": new_ref,
        "previous": resolved.ref,
        "advanced": decision["advance"],
        "ignored": decision["ignored"],
        "metadata_only": decision["metadata_only"],
        "revision": new_ref["revision"],
        "changed": {"relevant": decision["relevant"], "metadata": decision["metadata"]},
        "dependencies": vector,
    }


def write_revision(ref, changed_fields, *, scene=None):
    """Alias of commit_change for callers that name the write phase explicitly."""
    return commit_change(ref, changed_fields, scene=scene)
