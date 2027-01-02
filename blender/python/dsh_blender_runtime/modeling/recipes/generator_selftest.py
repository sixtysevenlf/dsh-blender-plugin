# -*- coding: utf-8 -*-
"""Track the exact temporary IDs allocated by a legacy generator selftest."""

from contextlib import contextmanager
from contextvars import ContextVar

from .. import resources
from ..immediate import common as immediate

_SCRATCH = ContextVar("generator_selftest", default=None)


def new_object(name, mesh):
    ob = immediate.bpy_module().data.objects.new(name, mesh)
    scope = _SCRATCH.get()
    if scope and name.startswith(scope[0]):
        scope[1].append((ob, mesh))
    return ob


def new_collection(name):
    col = immediate.bpy_module().data.collections.new(name)
    scope = _SCRATCH.get()
    if scope and name.startswith(scope[0]):
        scope[2].append(col)
    return col


def _clean(scene, objects, collections):
    data = immediate.bpy_module().data
    for ob, mesh in reversed(objects):
        # A previous convergence iteration or arch cutter may already have been retired.
        try:
            if not ob.as_pointer() or ob.users > 1 or ob.data != mesh or resources.NAMESPACE in ob:
                continue
            if any(owner != scene for owner in ob.users_scene):
                continue
            if any(col != scene.collection and col not in collections for col in ob.users_collection):
                continue
            data.objects.remove(ob, do_unlink=True)
            if mesh is not None and not mesh.users and resources.NAMESPACE not in mesh:
                data.meshes.remove(mesh)
        except ReferenceError:
            continue
    for col in collections:
        if not col.objects and not col.children and col.users == 1 and scene.collection.children.get(col.name) == col:
            data.collections.remove(col)


@contextmanager
def scratch():
    bpy = immediate.bpy_module()
    scene, layer = bpy.context.scene, bpy.context.view_layer
    selected, active = list(bpy.context.selected_objects), layer.objects.active
    name = ".dsh-" + resources.new_resource_id()
    if any(item.name.startswith(name) for group in (bpy.data.objects, bpy.data.collections) for item in group):
        raise resources.ModelingError("scope_conflict", "selftest name unavailable")
    objects, collections = [], []
    token = _SCRATCH.set((name, objects, collections))
    try:
        yield name
    finally:
        _SCRATCH.reset(token)
        _clean(scene, objects, collections)
        for ob in selected:
            ob.select_set(True, view_layer=layer)
        layer.objects.active = active
