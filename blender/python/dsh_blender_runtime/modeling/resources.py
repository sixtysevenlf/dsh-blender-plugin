# -*- coding: utf-8 -*-
"""Stable modeling resource identity, copies, tombstones and controlled checkpoints.

Identity is a lowercase UUID v4 stored in the managed data-block's own namespace
(dsh_modeling custom property) and mirrored by a persistent scene index
(dsh_modeling_index on the scene) that records live membership and tombstones.
Names and bpy pointers are never identity. Modifiers cannot carry ID properties, so
their identity maps Blender's persistent Modifier.persistent_uid to a resource id
inside the owner object's namespace. Importing this module does not import bpy.
"""

import json
import re
import uuid
from dataclasses import dataclass, field

NAMESPACE = "dsh_modeling"
INDEX_NAMESPACE = "dsh_modeling_index"
MODIFIER_NAMESPACE = "dsh_modeling_modifiers"
CHECKPOINT_NAMESPACE = "dsh_modeling_checkpoint"
NAMESPACE_QUARANTINE = "dsh_modeling_invalid"
KINDS = ("object", "mesh", "material", "modifier", "node_tree", "scene_setting")
INDEX_VERSION = 1
UUID4_PATTERN = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
REF_KEYS = frozenset(("id", "kind", "revision", "generation"))
_CHECKPOINT_PREFIX = "__dsh_checkpoint__"
_SESSION_BLOCKS = {}
_COLLECTIONS = {"mesh": "meshes", "material": "materials", "node_tree": "node_groups"}


class ModelingError(Exception):
    """Domain error carrying one of the frozen modeling error codes."""

    def __init__(self, code, message="", details=None):
        super().__init__(message or code)
        self.code = code
        self.message = message
        self.details = dict(details or {})

    def as_dict(self):
        return {"code": self.code, "message": self.message, "details": dict(self.details)}


@dataclass(frozen=True)
class ResolvedResource:
    """A live resource after membership, generation and revision checks."""

    ref: dict
    block: object
    owner: object = None
    record: dict = field(default_factory=dict)


def new_resource_id():
    """Return a fresh lowercase UUID v4 resource identifier."""
    return str(uuid.uuid4())


def is_uuid4_lowercase(value):
    return isinstance(value, str) and bool(UUID4_PATTERN.fullmatch(value))


def validate_ref(ref):
    """Validate the frozen ResourceRef shape and return a normalized copy."""
    if not isinstance(ref, dict) or set(ref) != REF_KEYS:
        raise ModelingError("invalid_params", "resource ref must contain exactly id, kind, revision, generation")
    resource_id = ref["id"]
    if not is_uuid4_lowercase(resource_id):
        raise ModelingError("invalid_params", "resource id must be lowercase UUID v4", {"id": resource_id})
    kind = ref["kind"]
    if kind not in KINDS:
        raise ModelingError("invalid_params", "unknown resource kind", {"kind": kind})
    for key, minimum in (("revision", 1), ("generation", 0)):
        value = ref[key]
        if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
            raise ModelingError("invalid_params", "invalid resource " + key, {key: value})
    return {
        "id": resource_id,
        "kind": kind,
        "revision": ref["revision"],
        "generation": ref["generation"],
    }


def make_ref(resource_id, kind, revision=1, generation=0):
    """Build a validated ResourceRef."""
    return validate_ref({"id": resource_id, "kind": kind, "revision": revision, "generation": generation})


def encode_record(record):
    """Serialize the identity record persisted in a data-block namespace."""
    normalized = validate_ref(record)
    return json.dumps(normalized, sort_keys=True, separators=(",", ":"))


def decode_record(raw):
    """Decode a persisted identity record; malformed or foreign payloads return None."""
    if not isinstance(raw, str) or not raw:
        return None
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    try:
        return validate_ref(data)
    except ModelingError:
        return None


def identity_key(record):
    """Identity is id, kind and generation; names, metadata and revisions are not identity."""
    if not isinstance(record, dict):
        raise ModelingError("invalid_params", "identity record must be a dict")
    if "ref" in record and isinstance(record["ref"], dict):
        record = record["ref"]
    resource_id = record.get("id")
    kind = record.get("kind")
    generation = record.get("generation")
    if not is_uuid4_lowercase(resource_id) or kind not in KINDS:
        raise ModelingError("invalid_params", "record has no valid identity")
    if isinstance(generation, bool) or not isinstance(generation, int) or generation < 0:
        raise ModelingError("invalid_params", "invalid generation")
    return (resource_id, kind, generation)


class IdentityIndex:
    """Pure persistent scene membership index: live entries, tombstones and checkpoints."""

    def __init__(self, data=None):
        self.entries = {}
        self.checkpoints = {}
        if isinstance(data, dict) and data.get("version") == INDEX_VERSION:
            self._load_entries(data.get("entries"))
            self._load_checkpoints(data.get("checkpoints"))

    def _load_entries(self, raw_entries):
        if not isinstance(raw_entries, dict):
            return
        for resource_id, value in raw_entries.items():
            if not is_uuid4_lowercase(resource_id) or not isinstance(value, dict):
                continue
            kind = value.get("kind")
            generation = value.get("generation")
            if kind not in KINDS or isinstance(generation, bool) or not isinstance(generation, int) or generation < 0:
                continue
            status = value.get("status") if value.get("status") in ("live", "deleted") else "deleted"
            entry = {
                "kind": kind,
                "generation": generation,
                "status": status,
                "name": value.get("name") if isinstance(value.get("name"), str) else "",
            }
            owner_id = value.get("owner_id")
            if is_uuid4_lowercase(owner_id):
                entry["owner_id"] = owner_id
            reason = value.get("reason")
            if isinstance(reason, str) and reason:
                entry["reason"] = reason
            self.entries[resource_id] = entry

    def _load_checkpoints(self, raw_checkpoints):
        if not isinstance(raw_checkpoints, dict):
            return
        for checkpoint_id, value in raw_checkpoints.items():
            if not is_uuid4_lowercase(checkpoint_id) or not isinstance(value, dict):
                continue
            source_id = value.get("source_id")
            kind = value.get("kind")
            generation = value.get("generation")
            revision = value.get("revision")
            if (
                not is_uuid4_lowercase(source_id)
                or kind not in KINDS
                or isinstance(generation, bool)
                or not isinstance(generation, int)
                or generation < 0
                or isinstance(revision, bool)
                or not isinstance(revision, int)
                or revision < 1
            ):
                continue
            self.checkpoints[checkpoint_id] = {
                "checkpoint_id": checkpoint_id,
                "source_id": source_id,
                "kind": kind,
                "generation": generation,
                "revision": revision,
            }

    @classmethod
    def from_json(cls, raw):
        if not isinstance(raw, str) or not raw:
            return cls()
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            return cls()
        if not isinstance(data, dict) or data.get("version") != INDEX_VERSION:
            return cls()
        return cls(data)

    def to_json(self):
        return json.dumps(
            {"version": INDEX_VERSION, "entries": self.entries, "checkpoints": self.checkpoints},
            sort_keys=True,
            separators=(",", ":"),
        )

    def entry(self, resource_id):
        entry = self.entries.get(resource_id)
        return dict(entry) if entry is not None else None

    def live_ids(self):
        return sorted(resource_id for resource_id, entry in self.entries.items() if entry["status"] == "live")

    def register(self, resource_id, kind, generation=0, name="", owner_id=None):
        if not is_uuid4_lowercase(resource_id):
            raise ModelingError("invalid_params", "invalid resource id", {"id": resource_id})
        if kind not in KINDS:
            raise ModelingError("invalid_params", "unknown resource kind", {"kind": kind})
        if isinstance(generation, bool) or not isinstance(generation, int) or generation < 0:
            raise ModelingError("invalid_params", "invalid generation", {"generation": generation})
        entry = {
            "kind": kind,
            "generation": generation,
            "status": "live",
            "name": name if isinstance(name, str) else "",
        }
        if owner_id is not None:
            if not is_uuid4_lowercase(owner_id):
                raise ModelingError("invalid_params", "invalid owner id", {"owner_id": owner_id})
            entry["owner_id"] = owner_id
        self.entries[resource_id] = entry
        return dict(entry)

    def tombstone(self, resource_id, reason="deleted"):
        entry = self.entries.get(resource_id)
        if entry is None:
            return None
        entry["status"] = "deleted"
        entry["reason"] = reason
        return dict(entry)

    def membership(self, resource_id, kind=None, generation=None):
        entry = self.entries.get(resource_id)
        if entry is None or entry["status"] != "live":
            return "missing"
        if kind is not None and entry["kind"] != kind:
            return "kind_mismatch"
        if generation is not None and entry["generation"] != generation:
            return "stale_generation"
        return "ok"

    def rebind(self, resource_id, generation):
        entry = self.entries.get(resource_id)
        if entry is None or entry["status"] != "live":
            raise ModelingError("modeling_resource_missing", "resource is not live", {"id": resource_id})
        if isinstance(generation, bool) or not isinstance(generation, int) or generation < 0:
            raise ModelingError("invalid_params", "invalid generation", {"generation": generation})
        entry["generation"] = generation
        return generation

    def record_checkpoint(self, checkpoint_id, source_id, kind, generation, revision):
        if not is_uuid4_lowercase(checkpoint_id) or not is_uuid4_lowercase(source_id):
            raise ModelingError("invalid_params", "invalid checkpoint identifiers")
        if kind not in KINDS:
            raise ModelingError("invalid_params", "unknown checkpoint kind", {"kind": kind})
        record = {
            "checkpoint_id": checkpoint_id,
            "source_id": source_id,
            "kind": kind,
            "generation": generation,
            "revision": revision,
        }
        self.checkpoints[checkpoint_id] = record
        return dict(record)

    def checkpoint(self, checkpoint_id):
        record = self.checkpoints.get(checkpoint_id)
        return dict(record) if record is not None else None

    def pop_checkpoint(self, checkpoint_id):
        record = self.checkpoints.pop(checkpoint_id, None)
        return dict(record) if record is not None else None


def _bpy():
    import bpy

    return bpy


def _scene(scene=None):
    return scene if scene is not None else _bpy().context.scene


def _load_index(scene):
    return IdentityIndex.from_json(scene.get(INDEX_NAMESPACE))


def _save_index(scene, index):
    scene[INDEX_NAMESPACE] = index.to_json()


def _read_namespace(block, key=NAMESPACE):
    try:
        raw = block.get(key)
    except (AttributeError, TypeError):
        return None
    return decode_record(raw)


def _write_namespace(block, record, key=NAMESPACE):
    block[key] = encode_record(record)


def _remove_prop(block, key):
    try:
        del block[key]
    except (AttributeError, KeyError, TypeError):
        return False
    return True


def _quarantine_invalid_namespace(block):
    try:
        raw = block.get(NAMESPACE)
    except (AttributeError, TypeError):
        return
    if raw is not None and decode_record(raw) is None:
        block[NAMESPACE_QUARANTINE] = raw


def _kind_blocks(kind, scene):
    bpy = _bpy()
    if kind == "object":
        return list(scene.objects)
    if kind == "scene_setting":
        return [scene]
    collection_name = _COLLECTIONS.get(kind)
    if collection_name is None:
        return []
    return list(getattr(bpy.data, collection_name))


def _find_block_by_id(scene, kind, resource_id):
    for block in _kind_blocks(kind, scene):
        record = _read_namespace(block)
        if record is not None and record["id"] == resource_id and record["kind"] == kind:
            return block
    return None


def _session_key(scene, resource_id):
    return (scene.as_pointer(), resource_id)


def _session_remember(scene, resource_id, block):
    _SESSION_BLOCKS[_session_key(scene, resource_id)] = block


def _session_owner(scene, resource_id, candidate):
    key = _session_key(scene, resource_id)
    stored = _SESSION_BLOCKS.get(key)
    if stored is None:
        return None
    try:
        stored.name
    except ReferenceError:
        _SESSION_BLOCKS.pop(key, None)
        return None
    return stored.as_pointer() == candidate.as_pointer()


def _session_forget(scene, resource_id):
    _SESSION_BLOCKS.pop(_session_key(scene, resource_id), None)


def reset_session_cache():
    """Drop in-process pointer hints; persistent identity lives in data-blocks and the scene."""
    _SESSION_BLOCKS.clear()


def _read_modifier_map(owner):
    try:
        raw = owner.get(MODIFIER_NAMESPACE)
    except (AttributeError, TypeError):
        return {}
    if not isinstance(raw, str) or not raw:
        return {}
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    mapping = {}
    for key, value in data.items():
        if not isinstance(key, str) or not isinstance(value, dict):
            continue
        try:
            record = validate_ref(
                {
                    "id": value.get("id"),
                    "kind": "modifier",
                    "revision": value.get("revision"),
                    "generation": value.get("generation"),
                }
            )
        except ModelingError:
            continue
        mapping[key] = record
    return mapping


def _write_modifier_map(owner, mapping):
    if mapping:
        owner[MODIFIER_NAMESPACE] = json.dumps(mapping, sort_keys=True, separators=(",", ":"))
    else:
        _remove_prop(owner, MODIFIER_NAMESPACE)


def _assign_new_identity(scene, index, block, kind, revision=1, generation=0):
    if kind == "modifier":
        raise ModelingError("invalid_params", "modifiers use adopt_modifier(owner, modifier)")
    _quarantine_invalid_namespace(block)
    if kind == "object":
        _remove_prop(block, MODIFIER_NAMESPACE)
        _remove_prop(block, CHECKPOINT_NAMESPACE)
    resource_id = new_resource_id()
    while index.entry(resource_id) is not None:
        resource_id = new_resource_id()
    record = {"id": resource_id, "kind": kind, "generation": generation, "revision": revision}
    _write_namespace(block, record)
    index.register(resource_id, kind, generation=generation, name=getattr(block, "name", ""))
    _save_index(scene, index)
    _session_remember(scene, resource_id, block)
    return make_ref(resource_id, kind, revision, generation)


def _ref_from_record(record):
    return make_ref(record["id"], record["kind"], record["revision"], record["generation"])


def adopt(block, kind=None, *, scene=None):
    """Adopt a data-block once, preserving existing data, metadata and any imported identity."""
    if kind == "modifier":
        raise ModelingError("invalid_params", "modifiers use adopt_modifier(owner, modifier)")
    scene = _scene(scene)
    index = _load_index(scene)
    record = _read_namespace(block)
    if record is not None:
        if kind is None:
            kind = record["kind"]
        if kind not in KINDS or record["kind"] != kind:
            raise ModelingError("invalid_params", "resource kind does not match stored identity", {"kind": kind})
        resource_id = record["id"]
        entry = index.entry(resource_id)
        if entry is not None and entry["status"] != "live":
            return _assign_new_identity(scene, index, block, kind)
        if entry is None:
            duplicates = [
                other
                for other in _kind_blocks(kind, scene)
                if other.as_pointer() != block.as_pointer()
                and (_read_namespace(other) or {}).get("id") == resource_id
            ]
            if duplicates:
                return _assign_new_identity(scene, index, block, kind)
            index.register(resource_id, kind, generation=record["generation"], name=getattr(block, "name", ""))
            _save_index(scene, index)
            _session_remember(scene, resource_id, block)
            return _ref_from_record(record)
        owner = _session_owner(scene, resource_id, block)
        if owner is False:
            return _assign_new_identity(scene, index, block, kind)
        if owner is None:
            duplicates = [
                other
                for other in _kind_blocks(kind, scene)
                if other.as_pointer() != block.as_pointer()
                and (_read_namespace(other) or {}).get("id") == resource_id
            ]
            if duplicates and getattr(block, "name", "") != entry.get("name", "") and any(
                getattr(other, "name", "") == entry.get("name", "") for other in duplicates
            ):
                return _assign_new_identity(scene, index, block, kind)
        _session_remember(scene, resource_id, block)
        changed = False
        current_name = getattr(block, "name", "")
        if entry.get("name") != current_name:
            entry["name"] = current_name
            changed = True
        if entry["kind"] != record["kind"] or entry["generation"] != record["generation"]:
            entry["kind"] = record["kind"]
            entry["generation"] = record["generation"]
            changed = True
        if changed:
            _save_index(scene, index)
        return _ref_from_record(record)
    if kind is None:
        raise ModelingError("invalid_params", "kind is required when adopting an unmanaged data-block")
    if kind not in KINDS:
        raise ModelingError("invalid_params", "unknown resource kind", {"kind": kind})
    return _assign_new_identity(scene, index, block, kind)


def ensure_identity(block, kind=None, *, scene=None):
    """Idempotent alias for adopt."""
    return adopt(block, kind, scene=scene)


def adopt_modifier(owner, modifier, *, scene=None):
    """Adopt a modifier via the owner object's namespace keyed by persistent_uid."""
    scene = _scene(scene)
    owner_ref = adopt(owner, "object", scene=scene)
    uid = getattr(modifier, "persistent_uid", None)
    if isinstance(uid, bool) or not isinstance(uid, int):
        raise ModelingError("unsupported", "modifier has no stable persistent_uid in this Blender version")
    index = _load_index(scene)
    mapping = _read_modifier_map(owner)
    key = str(uid)
    existing = mapping.get(key)
    if existing is not None:
        resource_id = existing["id"]
        entry = index.entry(resource_id)
        if entry is None:
            index.register(
                resource_id,
                "modifier",
                generation=existing["generation"],
                name=modifier.name,
                owner_id=owner_ref["id"],
            )
            _save_index(scene, index)
            return _ref_from_record(existing)
        if entry["status"] == "live" and entry.get("owner_id") == owner_ref["id"]:
            if entry.get("name") != modifier.name:
                entry["name"] = modifier.name
                _save_index(scene, index)
            return _ref_from_record(existing)
    resource_id = new_resource_id()
    while index.entry(resource_id) is not None:
        resource_id = new_resource_id()
    record = {"id": resource_id, "kind": "modifier", "generation": 0, "revision": 1}
    mapping[key] = record
    _write_modifier_map(owner, mapping)
    index.register(resource_id, "modifier", generation=0, name=modifier.name, owner_id=owner_ref["id"])
    _save_index(scene, index)
    return _ref_from_record(record)


def current_ref(block, kind=None, *, scene=None, owner=None):
    """Return the current ref for an already managed block without modifying state."""
    scene = _scene(scene)
    if owner is not None or kind == "modifier":
        if owner is None:
            raise ModelingError("invalid_params", "owner object is required for modifier references")
        uid = getattr(block, "persistent_uid", None)
        if isinstance(uid, bool) or not isinstance(uid, int):
            raise ModelingError("modeling_resource_missing", "modifier has no persistent_uid")
        mapping = _read_modifier_map(owner)
        record = mapping.get(str(uid))
        if record is None:
            raise ModelingError("modeling_resource_missing", "modifier is not managed")
        index = _load_index(scene)
        if index.membership(record["id"], "modifier", record["generation"]) != "ok":
            raise ModelingError("modeling_resource_missing", "modifier is not live", {"id": record["id"]})
        return _ref_from_record(record)
    record = _read_namespace(block)
    if record is None:
        raise ModelingError("modeling_resource_missing", "data-block is not managed")
    if kind is not None and record["kind"] != kind:
        raise ModelingError("invalid_params", "resource kind does not match stored identity", {"kind": kind})
    return _ref_from_record(record)


def _resolve_modifier(ref, entry, scene, index, check_revision):
    owner_id = entry.get("owner_id")
    if not is_uuid4_lowercase(owner_id):
        raise ModelingError("modeling_resource_missing", "modifier owner is missing", {"id": ref["id"]})
    owner = _find_block_by_id(scene, "object", owner_id)
    if owner is None:
        raise ModelingError("modeling_resource_missing", "modifier owner is missing", {"id": ref["id"]})
    mapping = _read_modifier_map(owner)
    match = None
    for key, record in mapping.items():
        if record["id"] == ref["id"]:
            match = (key, record)
            break
    if match is None:
        raise ModelingError("modeling_resource_missing", "modifier is missing or deleted", {"id": ref["id"]})
    key, record = match
    if record["kind"] != "modifier" or record["generation"] != entry["generation"]:
        raise ModelingError(
            "modeling_revision_conflict",
            "modifier generation is stale",
            {"id": ref["id"], "expected_generation": ref["generation"], "current_generation": record["generation"]},
        )
    modifier = None
    for candidate in owner.modifiers:
        if str(getattr(candidate, "persistent_uid", None)) == key:
            modifier = candidate
            break
    if modifier is None:
        raise ModelingError("modeling_resource_missing", "modifier is missing or deleted", {"id": ref["id"]})
    if ref["revision"] != record["revision"] and check_revision:
        raise ModelingError(
            "modeling_revision_conflict",
            "resource revision mismatch",
            {"id": ref["id"], "expected_revision": ref["revision"], "current_revision": record["revision"]},
        )
    current = _ref_from_record(record)
    return ResolvedResource(ref=current, block=modifier, owner=owner, record=dict(record))


def resolve(ref, *, scene=None, check_revision=True):
    """Resolve a ResourceRef against live membership, stored identity and optional revision."""
    ref = validate_ref(ref)
    scene = _scene(scene)
    index = _load_index(scene)
    entry = index.entry(ref["id"])
    if entry is None or entry["status"] != "live":
        raise ModelingError(
            "modeling_resource_missing",
            "resource is missing or deleted",
            {"id": ref["id"], "membership": index.membership(ref["id"])},
        )
    if entry["kind"] != ref["kind"]:
        raise ModelingError(
            "modeling_resource_missing",
            "resource kind mismatch",
            {"id": ref["id"], "expected_kind": ref["kind"], "actual_kind": entry["kind"]},
        )
    if entry["generation"] != ref["generation"]:
        raise ModelingError(
            "modeling_revision_conflict",
            "resource generation is stale",
            {"id": ref["id"], "expected_generation": ref["generation"], "current_generation": entry["generation"]},
        )
    if ref["kind"] == "modifier":
        return _resolve_modifier(ref, entry, scene, index, check_revision)
    block = _find_block_by_id(scene, ref["kind"], ref["id"])
    if block is None:
        raise ModelingError("modeling_resource_missing", "resource is not present in the scene", {"id": ref["id"]})
    record = _read_namespace(block)
    if (
        record is None
        or record["id"] != ref["id"]
        or record["kind"] != ref["kind"]
        or record["generation"] != ref["generation"]
    ):
        raise ModelingError("modeling_resource_missing", "stored resource identity does not match", {"id": ref["id"]})
    if ref["revision"] != record["revision"] and check_revision:
        raise ModelingError(
            "modeling_revision_conflict",
            "resource revision mismatch",
            {"id": ref["id"], "expected_revision": ref["revision"], "current_revision": record["revision"]},
        )
    current = _ref_from_record(record)
    return ResolvedResource(ref=current, block=block, owner=None, record=dict(record))


def duplicate(block, kind, *, scene=None, new_name=None):
    """Copy a managed data-block and assign the copy a fresh identity (never two same-id live resources)."""
    if kind == "modifier":
        raise ModelingError("unsupported", "duplicate a modifier through its owner object stack")
    if kind not in KINDS:
        raise ModelingError("invalid_params", "unknown resource kind", {"kind": kind})
    scene = _scene(scene)
    index = _load_index(scene)
    copy_block = block.copy()
    if new_name:
        copy_block.name = new_name
    ref = _assign_new_identity(scene, index, copy_block, kind)
    return copy_block, ref


def _tombstone_owned_modifiers(scene, index, owner_id):
    for resource_id, entry in index.entries.items():
        if entry["kind"] == "modifier" and entry.get("owner_id") == owner_id and entry["status"] == "live":
            index.tombstone(resource_id, reason="owner_deleted")
            _session_forget(scene, resource_id)


def delete(ref_or_block, kind=None, *, scene=None, owner=None):
    """Delete a live resource and record a tombstone so old refs stay invalid."""
    scene = _scene(scene)
    if isinstance(ref_or_block, dict):
        resolved = resolve(ref_or_block, scene=scene, check_revision=False)
        ref = resolved.ref
        block = resolved.block
        owner = resolved.owner
    else:
        block = ref_or_block
        if kind == "modifier":
            if owner is None:
                raise ModelingError("invalid_params", "owner object is required to delete a modifier")
            ref = current_ref(block, "modifier", scene=scene, owner=owner)
        else:
            if kind is None:
                record = _read_namespace(block)
                if record is None:
                    raise ModelingError("modeling_resource_missing", "data-block is not managed")
                kind = record["kind"]
            ref = current_ref(block, kind, scene=scene)
    index = _load_index(scene)
    bpy = _bpy()
    if ref["kind"] == "modifier":
        uid = str(getattr(block, "persistent_uid", None))
        mapping = _read_modifier_map(owner)
        mapping.pop(uid, None)
        _write_modifier_map(owner, mapping)
        owner.modifiers.remove(block)
    elif ref["kind"] == "object":
        bpy.data.objects.remove(block, do_unlink=True)
        _tombstone_owned_modifiers(scene, index, ref["id"])
    elif ref["kind"] in _COLLECTIONS:
        getattr(bpy.data, _COLLECTIONS[ref["kind"]]).remove(block)
    index.tombstone(ref["id"], reason="deleted")
    _save_index(scene, index)
    _session_forget(scene, ref["id"])
    return ref


def _reconcile_live_entries(scene, index, summary):
    changed = False
    for resource_id in list(index.live_ids()):
        entry = index.entry(resource_id)
        if entry["kind"] == "modifier":
            owner = _find_block_by_id(scene, "object", entry.get("owner_id", ""))
            if owner is None:
                index.tombstone(resource_id, reason="owner_missing")
                summary["tombstoned"] += 1
                changed = True
                continue
            mapping = _read_modifier_map(owner)
            match = None
            for key, record in mapping.items():
                if record["id"] == resource_id:
                    match = (key, record)
                    break
            if match is None or not any(
                str(getattr(modifier, "persistent_uid", None)) == match[0] for modifier in owner.modifiers
            ):
                index.tombstone(resource_id, reason="missing")
                summary["tombstoned"] += 1
                changed = True
            continue
        block = _find_block_by_id(scene, entry["kind"], resource_id)
        if block is None:
            index.tombstone(resource_id, reason="missing")
            summary["tombstoned"] += 1
            changed = True
    return changed


def _reconcile_grouped_blocks(scene, index, summary):
    changed = False
    for kind in ("object", "mesh", "material", "node_tree", "scene_setting"):
        grouped = {}
        for block in _kind_blocks(kind, scene):
            record = _read_namespace(block)
            if record is None or record["kind"] != kind:
                continue
            grouped.setdefault(record["id"], []).append(block)
        for resource_id, blocks in grouped.items():
            entry = index.entry(resource_id)
            if len(blocks) > 1:
                canonical = None
                for block in blocks:
                    if _session_owner(scene, resource_id, block) is True:
                        canonical = block
                        break
                if canonical is None and entry is not None:
                    for block in blocks:
                        if getattr(block, "name", "") == entry.get("name", ""):
                            canonical = block
                            break
                if canonical is None:
                    canonical = blocks[0]
                for block in blocks:
                    if block.as_pointer() != canonical.as_pointer():
                        _assign_new_identity(scene, index, block, kind)
                        summary["reassigned"] += 1
                        changed = True
                continue
            if entry is None or entry["status"] != "live":
                if entry is not None and entry["status"] != "live":
                    _assign_new_identity(scene, index, blocks[0], kind)
                    summary["reassigned"] += 1
                else:
                    index.register(resource_id, kind, generation=0, name=getattr(blocks[0], "name", ""))
                    summary["registered"] += 1
                changed = True
                _session_remember(scene, resource_id, blocks[0])
    return changed


def _reconcile_modifier_maps(scene, index, summary):
    changed = False
    for block in _kind_blocks("object", scene):
        owner_ref = _read_namespace(block)
        if owner_ref is None:
            continue
        mapping = _read_modifier_map(block)
        dirty = False
        for key, record in mapping.items():
            modifier = next(
                (candidate for candidate in block.modifiers if str(getattr(candidate, "persistent_uid", None)) == key),
                None,
            )
            if modifier is None:
                continue
            entry = index.entry(record["id"])
            if entry is None:
                index.register(record["id"], "modifier", generation=record["generation"], name=modifier.name, owner_id=owner_ref["id"])
                summary["registered"] += 1
                changed = True
                dirty = True
            elif entry["status"] == "live" and entry.get("name") != modifier.name:
                entry["name"] = modifier.name
                changed = True
                dirty = True
        if dirty:
            _write_modifier_map(block, mapping)
    return changed


def reconcile(*, scene=None):
    """Repair membership: tombstone vanished resources, reassign duplicate copies, register imports."""
    scene = _scene(scene)
    index = _load_index(scene)
    summary = {"tombstoned": 0, "reassigned": 0, "registered": 0}
    changed = _reconcile_live_entries(scene, index, summary)
    changed = _reconcile_grouped_blocks(scene, index, summary) or changed
    changed = _reconcile_modifier_maps(scene, index, summary) or changed
    if changed:
        _save_index(scene, index)
    summary["live"] = len(index.live_ids())
    return summary


def _checkpoint_block(scene, checkpoint_id):
    for block in bpy_meshes(scene):
        raw = block.get(CHECKPOINT_NAMESPACE)
        if not isinstance(raw, str) or not raw:
            continue
        try:
            payload = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if isinstance(payload, dict) and payload.get("checkpoint_id") == checkpoint_id:
            return block
    return None


def bpy_meshes(scene=None):
    return list(_bpy().data.meshes)


def create_checkpoint(ref, *, scene=None):
    """Snapshot a mesh resource as an internal, non-user-namespace checkpoint."""
    scene = _scene(scene)
    resolved = resolve(ref, scene=scene, check_revision=True)
    if resolved.ref["kind"] != "mesh":
        raise ModelingError("unsupported", "checkpoint snapshots currently support mesh resources only")
    index = _load_index(scene)
    checkpoint_id = new_resource_id()
    while index.checkpoint(checkpoint_id) is not None:
        checkpoint_id = new_resource_id()
    copy_block = resolved.block.copy()
    copy_block.name = _CHECKPOINT_PREFIX + checkpoint_id
    _remove_prop(copy_block, NAMESPACE)
    _remove_prop(copy_block, CHECKPOINT_NAMESPACE)
    copy_block[CHECKPOINT_NAMESPACE] = json.dumps(
        {
            "checkpoint_id": checkpoint_id,
            "source_id": resolved.ref["id"],
            "kind": "mesh",
            "source_generation": resolved.ref["generation"],
            "source_revision": resolved.ref["revision"],
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    if hasattr(copy_block, "use_fake_user"):
        copy_block.use_fake_user = True
    index.record_checkpoint(
        checkpoint_id,
        resolved.ref["id"],
        "mesh",
        resolved.ref["generation"],
        resolved.ref["revision"],
    )
    _save_index(scene, index)
    return {
        "checkpoint_id": checkpoint_id,
        "source": resolved.ref,
        "kind": "mesh",
        "name": copy_block.name,
    }


def list_checkpoints(*, scene=None):
    index = _load_index(_scene(scene))
    return [dict(record) for _, record in sorted(index.checkpoints.items())]


def restore_checkpoint(checkpoint_id, *, scene=None):
    """Restore checkpoint geometry into the live mesh and rebind identity with a new generation."""
    if not is_uuid4_lowercase(checkpoint_id):
        raise ModelingError("invalid_params", "invalid checkpoint id", {"checkpoint_id": checkpoint_id})
    scene = _scene(scene)
    index = _load_index(scene)
    record = index.checkpoint(checkpoint_id)
    if record is None:
        raise ModelingError("modeling_resource_missing", "checkpoint is missing")
    source_ref = make_ref(record["source_id"], record["kind"], record["revision"], record["generation"])
    resolved = resolve(source_ref, scene=scene, check_revision=True)
    if resolved.ref["kind"] != "mesh":
        raise ModelingError("unsupported", "checkpoint restore currently supports mesh resources only")
    checkpoint_block = _checkpoint_block(scene, checkpoint_id)
    if checkpoint_block is None:
        raise ModelingError("modeling_resource_missing", "checkpoint data-block is missing")
    import bmesh

    bm = bmesh.new()
    try:
        bm.from_mesh(checkpoint_block)
        bm.to_mesh(resolved.block)
    finally:
        bm.free()
    new_generation = record["generation"] + 1
    new_revision = record["revision"] + 1
    _write_namespace(
        resolved.block,
        {
            "id": record["source_id"],
            "kind": "mesh",
            "generation": new_generation,
            "revision": new_revision,
        },
    )
    index.rebind(record["source_id"], new_generation)
    index.pop_checkpoint(checkpoint_id)
    _save_index(scene, index)
    _session_remember(scene, record["source_id"], resolved.block)
    _bpy().data.meshes.remove(checkpoint_block)
    return {
        "checkpoint_id": checkpoint_id,
        "source": resolved.ref,
        "ref": make_ref(record["source_id"], "mesh", new_revision, new_generation),
        "kind": "mesh",
    }


def drop_checkpoint(checkpoint_id, *, scene=None):
    """Remove a checkpoint without touching the live resource."""
    if not is_uuid4_lowercase(checkpoint_id):
        raise ModelingError("invalid_params", "invalid checkpoint id", {"checkpoint_id": checkpoint_id})
    scene = _scene(scene)
    index = _load_index(scene)
    record = index.pop_checkpoint(checkpoint_id)
    if record is None:
        return {"checkpoint_id": checkpoint_id, "dropped": False}
    checkpoint_block = _checkpoint_block(scene, checkpoint_id)
    if checkpoint_block is not None:
        _bpy().data.meshes.remove(checkpoint_block)
    _save_index(scene, index)
    return {"checkpoint_id": checkpoint_id, "dropped": True}
