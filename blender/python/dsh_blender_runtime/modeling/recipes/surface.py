# -*- coding: utf-8 -*-
"""Enroll the public surface loft's single generated mesh without changing its section algorithm."""

import json

from ...kernel import kit
from .. import resources
from ..immediate import common as immediate
from . import common
from .generator_assets import GeneratorAssets, destination

OP = "surface_loft"


def _capture(batch, name, target, existing, kind):
    # The legacy module may fail while serializing its receipt, after the object was linked.
    # Identify a single new local surface by its links, fresh mesh and generator metadata.
    col = destination(batch.scene, target)
    if col is None or (existing is not None and col != existing):
        return None
    matches = [ob for ob in col.objects if (not name or ob.name == name)
               and ob.as_pointer() not in batch.fingerprint["objects"] and ob.type == "MESH"
               and ob.data.as_pointer() not in batch.fingerprint["meshes"] and ob.data.users == 1
               and tuple(ob.users_collection) == (col,) and tuple(ob.users_scene) == (batch.scene,)
               and ob.get("surface.kind") == kind and ob.get("surface.spec_hash")
               and resources.NAMESPACE not in ob and resources.NAMESPACE not in ob.data]
    if len(matches) != 1:
        return None
    ob = matches[0]
    if existing is None:
        batch.undo_setup.callback(batch.discard_collection, col)
    ref = batch.enroll_pair(ob, col)
    batch.created[ob.name] = ob
    return ob, ref


def loft(payload, invoke):
    context = common.normalize_context(common.active_context())
    scene = common.require_scene()
    data = immediate.bpy_module().data
    try:
        # Match geometry.surface's dispatch_table and _coll normalization, including @artifacts.
        values = kit.resolve_refs({key: payload.get(key) for key in ("name", "collection", "spec")})
        spec = values["spec"]
        kind = str(spec.get("kind") or "").strip().lower() if isinstance(spec, dict) else "loft"
        name = str(values["name"] or "").strip().replace("\n", " ")
        target = str(values["collection"] or "").strip() or "COL_surface"
        existing = destination(scene, target)
    except Exception as error:
        return common.failure(OP, getattr(error, "code", "invalid_params"), detail=error)
    if name and (len(name.encode()) > 63 or "\x00" in name or data.objects.get(name) is not None):
        return common.failure(OP, "scope_conflict", detail="surface output name is unavailable")
    batch = GeneratorAssets(scene, context, ())
    collections = {item.as_pointer() for item in data.collections}
    try:
        try:
            raw = invoke()
        finally:
            captured = _capture(batch, name, target, existing, kind)
        domain = json.loads(raw) if isinstance(raw, str) else raw
        if not domain.get("ok"):
            if immediate.fingerprint_restored(scene, batch.fingerprint) and collections == {
                item.as_pointer() for item in data.collections
            }:
                return common.failure(OP, "invalid_params", detail=domain.get("error"))
            raise RuntimeError("surface generator failed after creating data")
        if captured is None:
            raise RuntimeError("unverified surface asset")
        ob, ref = captured
        if (domain["object"] != ob.name or domain["mesh"] != ob.data.name or domain["collection"] != target
                or domain["spec_hash"] != ob.get("surface.spec_hash")):
            raise RuntimeError("surface result does not match its generated asset")
        observations, artifacts = batch.finish([ref])
        return common.success(OP, affected=[ref], observations=observations, artifacts=artifacts,
                              persistence="bake", domain=domain)
    except Exception as error:
        return batch.failure(OP, error)
