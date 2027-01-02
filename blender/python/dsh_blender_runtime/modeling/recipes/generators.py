# -*- coding: utf-8 -*-
"""Adapt the existing mesh generators to the kernel creation batch and effect dispatcher."""

import contextvars
import functools
import inspect
import json

from .. import resources
from ..immediate import common as immediate
from . import common, generator_selftest
from .generator_assets import GeneratorAssets, destination

_CURRENT = contextvars.ContextVar("modeling_generator_batch", default=None)


def current():
    return _CURRENT.get()


def _conflict(message):
    raise resources.ModelingError("scope_conflict", message)


def _preflight(op, args, legacy=False):
    bpy = immediate.bpy_module()
    name = str(args["name"] or {"vehicle_loft": "Shell", "vehicle_base": "VehicleShell",
                               "human_base": "HumanBase", "human_head": "HeadBase"}.get(op, "Region"))
    names = [name]
    if op == "vehicle_regions":
        names = ["%s_%s" % (name, item.get("name") or "part") for item in args["regions"] or []]
    if args.get("wheels"):
        names.extend(name + "_wheel_" + side for side in ("fl", "fr", "rl", "rr"))
    if args.get("markers"):
        collection = name + ("_joints" if op == "human_base" else "_marks")
        existing = destination(bpy.context.scene, collection)
        if existing is not None and existing.objects and not legacy:
            _conflict("marker collection is already in use: " + collection)
    if legacy:
        for key in names:
            old = bpy.data.objects.get(key)
            if old is not None and (old.users != 1 or tuple(old.users_scene) != (bpy.context.scene,) or old.library):
                _conflict("replacement would affect another owner: " + key)
        return names
    if len(names) != len(set(names)) or any(bpy.data.objects.get(key) is not None for key in names):
        _conflict("a generator cannot replace an existing asset by name")
    if any(not key.strip() or len(key.encode()) > 63 or "\x00" in key for key in names):
        raise resources.ModelingError("invalid_params", "generator object name cannot be represented exactly")
    return names


def marker_collection(name):
    bpy = immediate.bpy_module()
    batch = current()
    scene = bpy.context.scene
    col = destination(scene, name)
    if col is None:
        col = generator_selftest.new_collection(name)
        if batch is not None:
            batch.undo_setup.callback(batch.discard_collection, col)
        scene.collection.children.link(col)
    elif batch is not None:
        if col.objects:
            _conflict("marker collection changed during generation")
    else:
        for ob in list(col.objects):
            if (ob.type == "EMPTY" and ob.users == 1 and tuple(ob.users_scene) == (scene,)
                    and ob.get("dsh.generator_marker") == name + "/" + ob.name and resources.NAMESPACE not in ob):
                bpy.data.objects.remove(ob, do_unlink=True)
    return col


def add_marker(collection, name, position, size, display="PLAIN_AXES"):
    ob = generator_selftest.new_object(name, None)
    batch = current()
    try:
        ob.empty_display_type = display
        ob.empty_display_size = size
        ob.location = position
        collection.objects.link(ob)
        if batch is None:
            ob["dsh.generator_marker"] = collection.name + "/" + ob.name
        else:
            batch.markers.append(batch.enroll(ob, "object", collection))
        return ob.name
    except Exception:
        if batch is not None:
            batch.interrupted(ob, None, collection)
        elif not ob.users:
            immediate.bpy_module().data.objects.remove(ob)
        raise


class GeneratorBatch(GeneratorAssets):
    def __init__(self, context):
        super().__init__(common.require_scene(), context, ())
        self.items = {}
        self.markers = []
        self.steps = []
        self.nested = None

    def create(self, name, mesh):
        start = len(self.object_names)
        try:
            item = self.add(mesh, name)
        except Exception:
            ob = None
            if len(self.object_names) > start:
                candidate = immediate.bpy_module().data.objects.get(self.object_names[start])
                if candidate is not None and candidate.data == mesh:
                    ob = candidate
            self.interrupted(ob, mesh, self.scene.collection)
            raise
        self.items[item["object"]] = item
        if item["name"] != name:
            _conflict("generator output name changed")
        return item["object"]

    def retire_trial(self, ob):
        """Retire only a cutter or a convergence iteration owned by this batch."""
        item = self.items.pop(ob)
        del self.created[item["name"]]
        for ref in (item["object_ref"], item["mesh_ref"]):
            self._discard_created(ref, ())
            self.refs.remove(ref)
            self.baked_mesh_ids.add(ref["id"])

    def action(self, ob, op, *, persistence="bake", **parameters):
        item = self.items[ob]
        args = dict(parameters, target=item["object_ref"], persistence=persistence)
        receipt = common.execute_action(op, args, self.context)
        if (receipt.get("ok") is not True or receipt.get("committed") is not True
                or receipt.get("complete") is not True or item["object_ref"] not in receipt.get("targets", [])
                or (receipt.get("effect") != parameters["effect"] if op == "modeling_effect_add" else receipt.get("op") != op)
                or receipt.get("persistence") != persistence or receipt.get("failure") is not None):
            self.nested = receipt
            raise resources.ModelingError("unsupported", receipt.get("detail") or op + " failed")
        ref = self.record_effect(item, receipt["affected"][0])
        item.update(object_ref=ref, mesh_ref=resources.current_ref(ob.data, "mesh", scene=self.scene))
        self.steps.append({"op": op, "persistence": persistence, "target": ref})

    def subdivide(self, ob, levels, persistence="keep_live"):
        self.action(ob, "modeling_effect_add", persistence=persistence, effect="subdivision_surface",
                    parameters={"levels": int(levels), "render_levels": int(levels)})

    def receipt(self, op, domain):
        refs = [item["object_ref"] for item in self.items.values()]
        observations, artifacts = self.finish(refs)
        for ref in self.markers:
            if resources.resolve(ref, scene=self.scene).block != self.enrolled[ref["id"]][0]:
                _conflict("marker identity changed")
        domain.update(marker_refs=self.markers, steps=self.steps)
        persistence = "keep_live" if any(ob.modifiers for ob in self.items) else "bake"
        return common.success(op, affected=refs, observations=observations, artifacts=artifacts,
                              persistence=persistence, domain=domain)


def generator(op):
    """Nested region lofts participate in their parent's single creation batch."""
    def wrap(fn):
        signature = inspect.signature(fn)

        @functools.wraps(fn)
        def run(*args, **kwargs):
            context = common.active_context()
            if current() is not None:
                return fn(*args, **kwargs)
            if context is None:
                if op in ("human_base", "human_head", "vehicle_base"):
                    bound = signature.bind(*args, **kwargs)
                    bound.apply_defaults()
                    try:
                        _preflight(op, bound.arguments, legacy=True)
                    except resources.ModelingError as error:
                        return json.dumps({"ok": False, "error": error.message}, ensure_ascii=False)
                return fn(*args, **kwargs)
            try:
                bound = signature.bind(*args, **kwargs)
                bound.apply_defaults()
                names = _preflight(op, bound.arguments)
                batch = GeneratorBatch(context)
            except Exception as error:
                return json.dumps(common.failure(op, getattr(error, "code", "invalid_params"), detail=error))
            token = _CURRENT.set(batch)
            try:
                domain = json.loads(fn(*args, **kwargs))
                if not domain.get("ok") or set(batch.created) != set(names):
                    raise resources.ModelingError("invalid_params", domain.get("error") or "incomplete generator result")
                return json.dumps(batch.receipt(op, domain), ensure_ascii=False, allow_nan=False)
            except Exception as error:
                if not batch.refs and not batch.mesh_names and immediate.fingerprint_restored(batch.scene, batch.fingerprint):
                    return json.dumps(common.failure(op, getattr(error, "code", "invalid_params"), detail=error))
                return json.dumps(batch.failure(op, error, nested=batch.nested), ensure_ascii=False)
            finally:
                _CURRENT.reset(token)

        return run
    return wrap
