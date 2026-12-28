# -*- coding: utf-8 -*-
"""Committed resource revisions and metadata-vs-geometry write discrimination.

Revisions advance only after a committed, geometry-relevant state transition. A
metadata-only write is acknowledged without bumping the revision, so cached
observations do not go stale for renames or display-only properties. Every commit
receipt carries the target's real dependency vector. Importing this module does not
import bpy.
"""

from . import resources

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
    from . import dependencies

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
