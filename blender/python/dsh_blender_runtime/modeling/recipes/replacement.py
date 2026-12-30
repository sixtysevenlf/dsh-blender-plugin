# -*- coding: utf-8 -*-
"""Stage replacement objects in the kernel batch, retaining originals through observation."""

from contextlib import ExitStack

from .. import checkpoint, recovery, resources
from ..immediate import common as immediate_common
from . import common


def _identity(block, kind, scene):
    if resources.NAMESPACE not in block:
        return None
    ref = resources.current_ref(block, kind, scene=scene)
    data = immediate_common.bpy_module().data
    peers = data.objects if kind == "object" else data.meshes
    if resources.resolve(ref, scene=scene).block != block or any(
        other != block and (resources.decode_record(other.get(resources.NAMESPACE)) or {}).get("id") == ref["id"]
        for other in peers
    ):
        raise resources.ModelingError("scope_conflict", "replacement resource identity is ambiguous")
    recovery.assert_resource_writable(ref, scene=scene)
    return ref


def _original(ob, scene):
    if len(ob.users_collection) > 1 or any(owner != scene for owner in ob.users_scene):
        raise resources.ModelingError("scope_conflict", "replacement would unlink another collection or scene")
    mesh = ob.data if ob.type == "MESH" else None
    return (
        ob, _identity(ob, "object", scene), tuple(ob.users_collection),
        checkpoint.canonical_digest(checkpoint._object_digest_state(checkpoint._object_snapshot(ob, scene))),
        mesh, _identity(mesh, "mesh", scene) if mesh is not None else None,
        checkpoint._mesh_digest(mesh) if mesh is not None else None,
    )


class ReplacementBatch(immediate_common.CreationBatch):
    """Keep the old IDs linked and untouched until all new IDs have valid evidence."""

    def __init__(self, scene, context, originals):
        super().__init__(scene)
        self.context = context
        self.originals = {ob.name: _original(ob, scene) for ob in originals}
        self.targets = [row[1] for row in self.originals.values() if row[1] is not None]
        self.created = {}
        self.enrolled = {}
        self.baked_mesh_ids = set()
        self.undo_setup = ExitStack()
        self.retiring = False

    def add(self, mesh, name, owner=None, collection=None):
        # A held name must not borrow a public suffix such as PLAN_base.001.
        held = name in self.originals and name not in self.created
        physical = ".dsh-" + resources.new_resource_id() if held else name
        item = super().add(mesh, physical, owner=owner, collection=collection)
        if held:
            item["name"] = name
        self.created[item["name"]] = item["object"]
        linked = self.scene.collection if collection is None else collection
        self.enrolled[item["object_ref"]["id"]] = (item["object"], linked)
        self.enrolled[item["mesh_ref"]["id"]] = (mesh, None)
        return item

    def record_effect(self, item, ref):
        # The formal effect advances the object revision and an explicit bake
        # retires the original mesh. Only enroll the actual new mesh in rollback.
        ob = item["object"]
        if resources.resolve(ref, scene=self.scene).block != ob:
            raise resources.ModelingError("scope_conflict", "effect target changed")
        self.refs[self.refs.index(item["object_ref"])] = ref
        mesh_ref = resources.current_ref(ob.data, "mesh", scene=self.scene)
        if mesh_ref != item["mesh_ref"]:
            if ob.data.as_pointer() in self.fingerprint["meshes"] or ob.data.users != 1:
                raise resources.ModelingError("scope_conflict", "unexpected shared bake result")
            self.baked_mesh_ids.add(item["mesh_ref"]["id"])
            self.enrolled[mesh_ref["id"]] = (ob.data, None)
            self.refs[self.refs.index(item["mesh_ref"])] = mesh_ref
        return ref

    def lookup(self, name):
        if name in self.created or name in self.originals:
            return self.created.get(name)
        ob = immediate_common.bpy_module().data.objects.get(name)
        return None if ob is not None and ob in self.created.values() else ob

    def _verify_original(self, name, original):
        ob = original[0]
        if ob.name != name or _original(ob, self.scene) != original:
            raise resources.ModelingError("scope_conflict", "replacement target changed during creation")

    def _verify_originals(self):
        for name, original in self.originals.items():
            self._verify_original(name, original)

    def _publish_name(self, block, kind, name):
        ref = _identity(block, kind, self.scene)
        if ref not in self.refs or self.enrolled[ref["id"]][0] != block:
            raise resources.ModelingError("scope_conflict", "replacement ownership changed")
        block.name = name
        index = resources._load_index(self.scene)
        if block.name != name or index.membership(ref["id"], kind, ref["generation"]) != "ok":
            raise resources.ModelingError("scope_conflict", "replacement name or identity is unavailable")
        index.register(ref["id"], kind, generation=ref["generation"], name=name)
        resources._save_index(self.scene, index)
        stored = resources._load_index(self.scene).entry(ref["id"])
        if stored != index.entry(ref["id"]) or resources.resolve(ref, scene=self.scene).block != block:
            raise resources.ModelingError("modeling_recovery_required", "replacement registration did not persist")

    def _retire(self):
        data = immediate_common.bpy_module().data
        for name, original in self.originals.items():
            # Earlier deletes can run Blender callbacks that change the next target.
            if self.retiring:
                self._verify_original(name, original)
            ob, ref, _, _, mesh, mesh_ref, _ = original
            self.retiring = True
            if ref is not None:
                resources.delete(ref, scene=self.scene)
            else:
                data.objects.remove(ob, do_unlink=True)
            if mesh is not None and mesh.users == 0:
                if _identity(mesh, "mesh", self.scene) != mesh_ref:
                    raise resources.ModelingError("scope_conflict", "retired mesh identity changed")
                if mesh_ref is not None:
                    resources.delete(mesh_ref, scene=self.scene)
                else:
                    data.meshes.remove(mesh)
        for name, ob in self.created.items():
            if name not in self.originals:
                continue
            self._publish_name(ob, "object", name)
            if data.meshes.get(name) is None:
                self._publish_name(ob.data, "mesh", name)

    def finish(self, refs):
        if not refs:
            raise resources.ModelingError("invalid_params", "recipe produced no objects")
        observations, artifacts = [], []
        for ref, ob in zip(refs, self.created.values(), strict=True):
            if resources.resolve(ref, scene=self.scene).block != ob:
                raise resources.ModelingError("scope_conflict", "recipe output identity changed")
            mesh_ref = resources.current_ref(ob.data, "mesh", scene=self.scene)
            observation, artifact = common.observe_ref(ref, self.scene)
            immediate_common.verify_observation(observation, ref, mesh_ref=mesh_ref, require_mesh=True)
            observations.append(observation)
            artifacts.append(artifact)
        immediate_common.verify_artifacts(artifacts, observations)
        self._verify_originals()
        self._retire()
        return observations, artifacts

    def _discard_created(self, ref, nested_targets):
        block, collection = self.enrolled[ref["id"]]
        live = _identity(block, ref["kind"], self.scene)
        if live != ref and (live not in nested_targets or resources.identity_key(live) != resources.identity_key(ref)):
            raise resources.ModelingError("scope_conflict", "resource changed during rollback")
        if collection is None:
            if block.users != 0:
                raise resources.ModelingError("scope_conflict", "another object now uses the recipe mesh")
        elif block.users != 1 or tuple(block.users_collection) != (collection,) or tuple(block.users_scene) != (self.scene,):
            raise resources.ModelingError("scope_conflict", "created object acquired another user")
        resources.delete(live, scene=self.scene)

    def _prune_deleted(self):
        # Read *after* every remove/unlink callback. Only this call's retired IDs
        # can be pruned. Later registrations and unrelated checkpoints stay live.
        raw = immediate_common.index_raw(self.scene)
        current = resources.IdentityIndex.from_json(raw)
        if raw is not None and raw != current.to_json():
            return False
        owned = self.baked_mesh_ids | {ref["id"] for ref in self.refs}
        before = resources.IdentityIndex.from_json(self.index_before)
        for uid, entry in list(current.entries.items()):
            if uid in owned or entry.get("owner_id") in owned:
                if entry["status"] != "deleted" or before.entry(uid) is not None:
                    return False
                del current.entries[uid]
        if immediate_common.index_raw(self.scene) != raw:
            return False
        if self.index_before is None and not current.entries and not current.checkpoints:
            return immediate_common.restore_index(self.scene, None)
        resources._save_index(self.scene, current)
        return immediate_common.index_raw(self.scene) == current.to_json()

    def _rollback_creation(self, nested_targets):
        if self.retiring:
            self._verify_originals()
        # A name alone cannot prove ownership after a failed add or a callback.
        try:
            for ref in reversed(self.refs):
                self._discard_created(ref, nested_targets)
        finally:
            self.undo_setup.close()
        self._verify_originals()
        return self._prune_deleted() and immediate_common.fingerprint_restored(self.scene, self.fingerprint)

    def failure(self, op, error, nested=None):
        info = (nested or {}).get("failure") or {}
        code = info.get("code") or getattr(error, "code", "unsupported")
        detail = (nested or {}).get("detail") or str(error)
        try:
            restored = self._rollback_creation((nested or {}).get("targets") or [])
        except Exception:
            restored = False
        if restored and code != "modeling_recovery_required" and (nested is None or (
            info.get("recovery") in ("rejected_before_write", "compensated") and info.get("scene_changed") is False
        )):
            return common.failure(op, code, targets=self.targets, detail=detail, recovery="compensated")
        targets = list(self.targets)
        if not restored:
            targets.extend(self.refs)
            if targets:
                scope = {"actor_id": self.context["caller"]["id"], "task_id": resources.new_resource_id(),
                         "resources": [ref["id"] for ref in targets]}
                try:
                    recovery.mark_resource_needs_recovery(scope, targets, reason=op, scene=self.scene)
                except Exception:
                    detail = "could not persist recovery state: " + detail
        result = common.failure(op, "modeling_recovery_required", targets=targets, detail=detail,
                                scene_changed="unknown", recovery="needs_recovery")
        result["hint"] = "场景可能已修改，请先核查并恢复受影响资源。"
        return result
