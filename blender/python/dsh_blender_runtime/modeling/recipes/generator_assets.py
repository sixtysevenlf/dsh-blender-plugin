# -*- coding: utf-8 -*-
"""Scene-local generator destinations and rollback for interrupted enrollment."""

from .. import resources
from ..immediate import common as immediate
from .replacement import ReplacementBatch


def destination(scene, name):
    """An empty collection may still be owned by another scene through a shared parent."""
    if not name.strip() or len(name.encode()) > 63 or "\x00" in name:
        raise resources.ModelingError("invalid_params", "collection name cannot be represented exactly")
    data = immediate.bpy_module().data
    col = data.collections.get(name)
    if col is None:
        return None
    local = list(scene.collection.children_recursive)
    if (col not in local or col.library or col.users != 1
            or any(col in list(other.collection.children_recursive) for other in data.scenes if other != scene)
            or any(parent.users > 1 and col in list(parent.children_recursive) for parent in local)):
        raise resources.ModelingError("scope_conflict", "collection is not exclusive to this scene: " + name)
    return col


class GeneratorAssets(ReplacementBatch):
    """Keep exact ownership even if adoption raises between linking and returning refs."""

    def discard_collection(self, col):
        if col.objects or col.children or col.users > 1:
            raise resources.ModelingError("scope_conflict", "new collection gained another user")
        if col.users:
            self.scene.collection.children.unlink(col)
        if col.users:
            raise resources.ModelingError("scope_conflict", "collection is still in use")
        immediate.bpy_module().data.collections.remove(col)

    def enroll(self, block, kind, owner):
        ref = resources.adopt(block, kind, scene=self.scene)
        self.enrolled[ref["id"]] = (block, owner)
        self.refs.append(ref)
        return ref

    def interrupted(self, ob, mesh, owner):
        # Adoption can fail before or after assigning an identity. Use normal batch
        # rollback for live IDs. Only unregistered, unshared new blocks can be removed here.
        data = immediate.bpy_module().data
        for block, kind, group, collection in ((ob, "object", "objects", owner), (mesh, "mesh", "meshes", None)):
            if block is None or block.as_pointer() in self.fingerprint[group]:
                continue
            if resources.NAMESPACE in block:
                ref = resources.current_ref(block, kind, scene=self.scene)
                if ref not in self.refs:
                    self.refs.append(ref)
                self.enrolled[ref["id"]] = (block, collection)
            elif not block.users or (kind == "object" and block.users == 1
                                     and tuple(block.users_collection) == (owner,)
                                     and tuple(block.users_scene) == (self.scene,)):
                getattr(data, group).remove(block, do_unlink=True)

    def enroll_pair(self, ob, collection):
        mesh = ob.data
        try:
            self.enroll(mesh, "mesh", None)
            return self.enroll(ob, "object", collection)
        except Exception:
            self.interrupted(ob, mesh, collection)
            raise
