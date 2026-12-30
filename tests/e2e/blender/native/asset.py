# -*- coding: utf-8 -*-
"""Native E2E: workflow.asset (asset-library-v1).

Runs inside real Blender via the native launcher. Covers saving, reopening,
duplicate suffixes, thumbnails, failure cleanup, Windows filename cleanup,
current-file protection, the full ID_TYPE_COLLECTIONS probe, import mapping and
rollback, Essentials local import, current_file reuse, isolated selftest and
version headers. Every assertion goes through ctx.check/require.
"""

from __future__ import annotations

import hashlib
import importlib
import json
import os
import struct
import sys
import tempfile
import wave
from pathlib import Path

import bpy

_PROVIDER_REGISTERED = False
_PROVIDER_CALLS = 0
_TARGET_ROOT = ""


class _AttrTarget(dict):
    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


def _make_object(name):
    mesh = bpy.data.meshes.new(name + "_mesh")
    v = [(-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (0.5, 0.5, -0.5), (-0.5, 0.5, -0.5),
         (-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (0.5, 0.5, 0.5), (-0.5, 0.5, 0.5)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    mesh.from_pydata(v, [], f)
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    bpy.context.view_layer.update()
    return ob


def _make_material(name):
    return bpy.data.materials.new(name)


def _make_collection(name):
    coll = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(coll)
    return coll


def _target_value(root):
    root = os.path.abspath(str(root))
    os.makedirs(root, exist_ok=True)
    fields = {
        "libraryName": "DSH Assets",
        "libraryRoot": root,
        "subfolder": "",
        "libraryDir": root,
        "source": "dsh",
    }
    try:
        save_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.save")
        target_cls = getattr(save_mod, "SaveTarget", None)
        if target_cls is not None:
            for kwargs in (
                fields,
                {
                    "library_name": "DSH Assets",
                    "library_root": root,
                    "subfolder": "",
                    "library_dir": root,
                    "source": "dsh",
                },
            ):
                try:
                    return target_cls(**kwargs)
                except Exception:
                    continue
            try:
                return target_cls("DSH Assets", root, "", root, "dsh")
            except Exception:
                pass
    except Exception:
        pass
    return _AttrTarget(fields)


def _provider(*_args, **_kwargs):
    global _PROVIDER_CALLS
    _PROVIDER_CALLS += 1
    return _target_value(_TARGET_ROOT)


def _prepare_env(ctx, register_provider=True):
    global _PROVIDER_REGISTERED, _TARGET_ROOT
    asset = ctx.api("asset")
    root = os.path.abspath(str(Path(ctx.test_dir) / "assets"))
    os.makedirs(root, exist_ok=True)
    _TARGET_ROOT = root
    os.environ["DSH_ASSET_ROOT"] = root
    facts = importlib.import_module("dsh_blender_runtime.kernel.facts")
    env = dict(os.environ)
    try:
        facts.apply_session(assets={"root": root}, env=env)
    except TypeError:
        facts.apply_session()
    if register_provider:
        save_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.save")
        if not _PROVIDER_REGISTERED:
            save_mod.register_target_provider(_provider)
            _PROVIDER_REGISTERED = True
    return asset, root


def _dispatch(ctx, asset, op, args=None):
    res = ctx.call(asset, "dispatch", op, json.dumps(args or {}))
    if not isinstance(res, dict):
        raise AssertionError("asset dispatch %s returned non-object: %r" % (op, res))
    return res


def _items(res):
    rows = res.get("items")
    if not isinstance(rows, list):
        raise AssertionError("asset_list result missing items: %s" % json.dumps(res, ensure_ascii=False)[:500])
    return rows


def _find_row(rows, **ref_fields):
    for row in rows:
        ref = row.get("ref") if isinstance(row, dict) else None
        if not isinstance(ref, dict):
            continue
        if all(ref.get(key) == value for key, value in ref_fields.items()):
            return row
    return None


def _save(ctx, asset, args):
    return _dispatch(ctx, asset, "save", args)


def _list(ctx, asset, args=None):
    return _dispatch(ctx, asset, "list", args or {})


def _root_files(root):
    return sorted(Path(root).glob("*"))


def test_asset_selftest_fresh_public_entry(ctx):
    """Fresh native process: first public asset_selftest call must work without prior save import."""
    fresh = (
        "dsh_blender_runtime.workflow.asset" not in sys.modules
        and "dsh_blender_runtime.workflow.asset.save" not in sys.modules
    )
    ctx.require(
        "asset.selftest.fresh.unloaded_before",
        fresh,
        sorted(name for name in sys.modules if name.startswith("dsh_blender_runtime.workflow.asset")),
    )
    asset, root = _prepare_env(ctx, register_provider=False)
    sentinel = Path(root) / "sentinel.txt"
    sentinel.write_text("keep", encoding="utf-8")
    before_objects = sorted(o.name for o in bpy.data.objects)
    before_materials = sorted(m.name for m in bpy.data.materials)
    before_collections = sorted(c.name for c in bpy.data.collections)
    before_file = bpy.data.filepath
    before_calls = _PROVIDER_CALLS
    before_tmp = set(os.listdir(tempfile.gettempdir()))
    package = importlib.import_module("dsh_blender_runtime.workflow.asset")
    ctx.check(
        "asset.selftest.fresh.public_callables",
        callable(package.save)
        and callable(package.selftest)
        and set(package.API) == {"version", "dispatch", "save", "list", "get", "import", "selftest"}
        and all(callable(package.API[key]) for key in ("save", "list", "get", "import", "selftest")),
        [type(package.save).__name__, type(package.selftest).__name__, sorted(package.API)],
    )
    try:
        res = _dispatch(ctx, asset, "selftest", {})
    except Exception as exc:
        ctx.require(
            "asset.selftest.fresh.no_raw_exception",
            False,
            "%s: %s" % (type(exc).__name__, exc),
        )
        return
    ctx.require("asset.selftest.fresh.ok", res.get("ok") is True, json.dumps(res, ensure_ascii=False)[:800])
    steps = res.get("steps")
    ctx.require("asset.selftest.fresh.steps", isinstance(steps, list) and len(steps) >= 4, res)
    by_name = {step.get("step"): step for step in steps if isinstance(step, dict)}
    ctx.check(
        "asset.selftest.fresh.all_steps",
        set(by_name) >= {"save", "list", "get", "import"}
        and all(step.get("ok") is True for step in by_name.values()),
        by_name,
    )
    save_step = by_name.get("save") or {}
    ctx.check(
        "asset.selftest.fresh.save_ref",
        isinstance(save_step.get("path"), str)
        and save_step["path"].lower().endswith(".blend")
        and Path(save_step["path"]).is_file() is False,
        save_step,
    )
    ctx.check(
        "asset.selftest.fresh.provider_untouched",
        _PROVIDER_CALLS == before_calls,
        [_PROVIDER_CALLS, before_calls],
    )
    ctx.check(
        "asset.selftest.fresh.no_real_library_write",
        sorted(p.name for p in Path(root).iterdir()) == ["sentinel.txt"],
        [p.name for p in Path(root).iterdir()],
    )
    ctx.check(
        "asset.selftest.fresh.scene_unchanged",
        sorted(o.name for o in bpy.data.objects) == before_objects
        and sorted(m.name for m in bpy.data.materials) == before_materials
        and sorted(c.name for c in bpy.data.collections) == before_collections,
        {
            "objects": [o.name for o in bpy.data.objects],
            "materials": [m.name for m in bpy.data.materials],
            "collections": [c.name for c in bpy.data.collections],
        },
    )
    ctx.check("asset.selftest.fresh.filepath_unchanged", bpy.data.filepath == before_file, bpy.data.filepath)
    new_tmp = sorted(
        name
        for name in set(os.listdir(tempfile.gettempdir())) - before_tmp
        if name.startswith("dsh-asset")
    )
    ctx.check("asset.selftest.fresh.temp_cleaned", new_tmp == [], new_tmp)


def test_asset_save_list_get_roundtrip(ctx):
    asset, root = _prepare_env(ctx)
    chair = _make_object("Chair")
    wood = _make_material("Wood")
    crate = _make_collection("CrateSet")
    plastic = _make_material("Plastic")

    saved = []
    for label, args in (
        ("object convenience", {"object": chair.name}),
        ("material convenience", {"material": wood.name}),
        ("collection convenience", {"collection": crate.name}),
        ("id_type+name", {"id_type": "MATERIAL", "name": plastic.name}),
    ):
        res = _save(ctx, asset, args)
        ctx.require("asset.save.%s.ok" % label, res.get("ok") is True, json.dumps(res, ensure_ascii=False)[:600])
        ctx.require("asset.save.%s.path_exists" % label, Path(str(res.get("path", ""))).is_file(), res)
        ctx.check("asset.save.%s.in_dsh_root" % label, str(Path(res["path"]).parent).lower() == root.lower(), res["path"])
        ctx.check("asset.save.%s.ref" % label,
                  isinstance(res.get("ref"), dict) and res["ref"].get("source") == "dsh"
                  and res["ref"].get("library") == res.get("path") and res["ref"].get("name") == res.get("name"),
                  res.get("ref"))
        saved.append(res)

    expected = {
        ("OBJECT", "Chair"),
        ("MATERIAL", "Wood"),
        ("COLLECTION", "CrateSet"),
        ("MATERIAL", "Plastic"),
    }
    listed = _list(ctx, asset, {"source": "dsh", "library": root, "limit": 200})
    ctx.require("asset.list.roundtrip.ok", listed.get("ok") is True, json.dumps(listed, ensure_ascii=False)[:600])
    rows = _items(listed)
    seen = set()
    for row in rows:
        ref = row.get("ref")
        if isinstance(ref, dict):
            seen.add((ref.get("id_type"), ref.get("name")))
            ctx.check("asset.list.thumbnail_tristate", row.get("thumbnail") in ("embedded", "missing", "unreadable"), row)
            ctx.check("asset.list.no_pixels", "pixels" not in row and isinstance(row.get("thumbnail"), str), row)
    ctx.check("asset.list.roundtrip.refs", expected <= seen, sorted(seen))

    first = saved[0]
    got = _dispatch(ctx, asset, "get", {"ref": first["ref"]})
    ctx.require("asset.get.roundtrip.ok", got.get("ok") is True, json.dumps(got, ensure_ascii=False)[:600])
    ctx.check("asset.get.roundtrip.ref", got.get("ref", {}).get("name") == "Chair", got.get("ref"))
    ctx.check("asset.get.no_pixels", "pixels" not in got and "image_pixels" not in got, list(got))
    images = got.get("images") or []
    ctx.check("asset.get.at_most_one_image", len(images) <= 1, images)
    for image_path in images:
        p = Path(str(image_path))
        if p.is_file():
            try:
                img = bpy.data.images.load(str(p), check_existing=False)
                ctx.check("asset.get.png_128", int(img.size[0]) == 128 and int(img.size[1]) == 128, img.size[:])
                bpy.data.images.remove(img)
            finally:
                p.unlink(missing_ok=True)

    ctx.check("asset.list.scene_unchanged", set(o.name for o in bpy.data.objects) == {"Chair"},
              [o.name for o in bpy.data.objects])
    ctx.check("asset.list.scene_materials_unchanged", wood.name in bpy.data.materials and plastic.name in bpy.data.materials,
              [m.name for m in bpy.data.materials])


def test_asset_save_duplicate_suffix_preserves_existing(ctx):
    asset, root = _prepare_env(ctx)
    chair = _make_object("Chair")
    first = _save(ctx, asset, {"object": chair.name})
    ctx.require("asset.dup.first.ok", first.get("ok") is True, first)
    first_path = Path(first["path"])
    first_bytes = first_path.read_bytes()
    first_hash = hashlib.sha256(first_bytes).hexdigest()
    ctx.check("asset.dup.first_name", first_path.name == "Chair.blend", first_path.name)

    chair.asset_data.description = "second save description"
    second = _save(ctx, asset, {"object": chair.name})
    ctx.require("asset.dup.second.ok", second.get("ok") is True, second)
    second_path = Path(second["path"])
    ctx.check("asset.dup.second_name", second_path.name == "Chair-2.blend", second_path.name)
    ctx.check("asset.dup.distinct_paths", second_path != first_path, [str(first_path), str(second_path)])
    ctx.check("asset.dup.first_untouched", first_path.read_bytes() == first_bytes
              and hashlib.sha256(first_path.read_bytes()).hexdigest() == first_hash, "first file changed")
    ctx.check("asset.dup.list_no_duplicate", sum(1 for r in _items(_list(ctx, asset, {"source": "dsh", "library": root, "limit": 200}))
                                                   if r.get("ref", {}).get("name") == "Chair") == 2, "expected two files")


def test_asset_save_thumbnails_empty_collection(ctx):
    asset, root = _prepare_env(ctx)
    chair = _make_object("Chair")
    saved = _save(ctx, asset, {"object": chair.name})
    ctx.require("asset.thumb.object_save.ok", saved.get("ok") is True, saved)
    thumb = saved.get("thumbnail")
    ctx.check("asset.thumb.object_receipt_shape", isinstance(thumb, dict) and "available" in thumb, thumb)
    ctx.check("asset.thumb.empty_collection_setup", thumb.get("available") is True, thumb)

    listed = _items(_list(ctx, asset, {"source": "dsh", "library": root, "query": "Chair", "limit": 50}))
    row = _find_row(listed, id_type="OBJECT", name="Chair")
    ctx.require("asset.thumb.object_listed", row is not None, listed)
    ctx.check("asset.thumb.object_embedded", row.get("thumbnail") == "embedded", row)
    got = _dispatch(ctx, asset, "get", {"ref": row["ref"]})
    ctx.require("asset.thumb.object_get.ok", got.get("ok") is True, got)
    ctx.check("asset.thumb.object_get_available", got.get("thumbnail", {}).get("available") is True
              and bool(got.get("images")), got)
    for image_path in got.get("images") or []:
        Path(str(image_path)).unlink(missing_ok=True)

    empty = _make_collection("EmptySet")
    empty_saved = _save(ctx, asset, {"collection": empty.name})
    ctx.require("asset.thumb.empty_save.ok", empty_saved.get("ok") is True, empty_saved)
    empty_thumb = empty_saved.get("thumbnail") or {}
    ctx.check("asset.thumb.empty_collection_reason",
              empty_thumb.get("available") is False and empty_thumb.get("reason") == "empty_collection", empty_thumb)
    empty_rows = _items(_list(ctx, asset, {"source": "dsh", "library": root, "id_type": "COLLECTION", "query": "EmptySet"}))
    empty_row = _find_row(empty_rows, id_type="COLLECTION", name="EmptySet")
    ctx.require("asset.thumb.empty_listed", empty_row is not None, empty_rows)
    ctx.check("asset.thumb.empty_list_missing", empty_row.get("thumbnail") == "missing", empty_row)
    empty_get = _dispatch(ctx, asset, "get", {"ref": empty_row["ref"]})
    ctx.require("asset.thumb.empty_get.ok", empty_get.get("ok") is True, empty_get)
    ctx.check("asset.thumb.empty_no_image", empty_get.get("thumbnail", {}).get("available") is False
              and not empty_get.get("images"), empty_get)
    ctx.check("asset.thumb.empty_no_png_placeholder", not list(Path(root).glob("*.png")), _root_files(root))


def test_asset_save_failure_cleanup_and_unlink_warning(ctx):
    asset, root = _prepare_env(ctx)
    ob = _make_object("WarnObj")
    first = _save(ctx, asset, {"object": ob.name})
    ctx.require("asset.cleanup.first.ok", first.get("ok") is True, first)
    first_path = Path(first["path"])
    first_bytes = first_path.read_bytes()

    orig_link = os.link
    orig_replace = os.replace

    def bad_link(*_a, **_k):
        raise OSError("injected link unavailable")

    def bad_replace(_src, dst, *_a, **_k):
        if os.path.abspath(str(dst)).lower().startswith(root.lower()):
            raise PermissionError("injected replace failure")
        return orig_replace(_src, dst, *_a, **_k)

    os.link = bad_link
    os.replace = bad_replace
    try:
        failed = _save(ctx, asset, {"object": ob.name})
    finally:
        os.link = orig_link
        os.replace = orig_replace
    ctx.check("asset.cleanup.failure_structured", failed.get("ok") is False and isinstance(failed.get("error"), str)
              and bool(failed.get("error")) and bool(failed.get("hint")), failed)
    leftovers = [p.name for p in Path(root).iterdir() if p.name.startswith(".tmp-") or "-2" in p.name]
    ctx.check("asset.cleanup.no_partial_files", leftovers == [], leftovers)
    ctx.check("asset.cleanup.existing_untouched", first_path.read_bytes() == first_bytes, "original changed")

    orig_unlink = os.unlink

    def bad_unlink(path, *a, **k):
        if ".tmp-" in str(path):
            raise PermissionError("injected temp unlink failure")
        return orig_unlink(path, *a, **k)

    os.unlink = bad_unlink
    try:
        warned = _save(ctx, asset, {"object": ob.name})
    finally:
        os.unlink = orig_unlink
    ctx.require("asset.cleanup.warning_save.ok", warned.get("ok") is True, warned)
    warnings = warned.get("warnings")
    ctx.check("asset.cleanup.warning_shape",
              isinstance(warnings, list) and any(isinstance(w, dict) and w.get("code") == "temp_cleanup_failed"
                                                 and isinstance(w.get("message"), str) and w["message"]
                                                 for w in warnings), warnings)
    target_path = Path(warned.get("path", ""))
    ctx.check("asset.cleanup.warning_target_exists", target_path.is_file(), str(target_path))
    rows = _items(_list(ctx, asset, {"source": "dsh", "library": root, "query": "WarnObj", "limit": 200}))
    ctx.check("asset.cleanup.temp_ignored", len([r for r in rows if r.get("ref", {}).get("name") == "WarnObj"]) == 2,
              [r.get("ref") for r in rows])
    for p in Path(root).glob(".tmp-*"):
        try:
            p.unlink()
        except OSError:
            pass


def test_asset_save_cross_platform_names_and_current_file_guard(ctx):
    global _TARGET_ROOT
    asset, root = _prepare_env(ctx)
    names = [
        ("nul.txt", "MATERIAL", {"material": "nul.txt"}, "_nul.txt.blend"),
        ("CON", "MATERIAL", {"material": "CON"}, "_CON.blend"),
        ("com1", "MATERIAL", {"material": "com1"}, "_com1.blend"),
        ("Mat: Red|A?", "MATERIAL", {"material": "Mat: Red|A?"}, "Mat_ Red_A_.blend"),
        ("...", "MATERIAL", {"material": "..."}, "asset.blend"),
    ]
    for name, id_type, args, expected in names:
        mat = _make_material(name)
        res = _save(ctx, asset, args)
        ctx.require("asset.names.%s.ok" % name, res.get("ok") is True, res)
        ctx.check("asset.names.%s.expected" % name, Path(res["path"]).name == expected,
                  {"got": Path(res["path"]).name, "expected": expected, "name": mat.name})
        ctx.check("asset.names.%s.ref" % name, res.get("ref", {}).get("id_type") == id_type
                  and res.get("ref", {}).get("name") == name, res.get("ref"))

    # The current opened file must never be overwritten by asset_save.
    current_dir = Path(ctx.test_dir) / "current"
    current_dir.mkdir(parents=True, exist_ok=True)
    current_path = current_dir / "CurrentFile.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(current_path))
    current_bytes = current_path.read_bytes()
    ob = _make_object("CurrentFile")
    _TARGET_ROOT = str(current_dir)
    res = _save(ctx, asset, {"object": ob.name})
    ctx.check("asset.current_file.rejected", res.get("ok") is False and res.get("error") == "asset_path_invalid", res)
    ctx.check("asset.current_file.unchanged", current_path.read_bytes() == current_bytes, "current file modified")


def _sample_for_collection(coll_name):
    attr = coll_name
    if not hasattr(bpy.data, attr):
        return None
    try:
        if attr == "fonts":
            path = os.path.join(bpy.utils.system_resource("DATAFILES"), "fonts", "Inter.woff2")
            return bpy.data.fonts.load(path)
        if attr == "cache_files":
            path = os.path.join(tempfile.gettempdir(), "dsh_type_probe.pc2")
            with open(path, "wb") as handle:
                handle.write(b"POINTCACHE2\x00")
                handle.write(struct.pack("<iiffi", 1, 8, 0.0, 1.0, 1))
                handle.write(struct.pack("<24f", *([0.0] * 24)))
            before = {item.name for item in bpy.data.cache_files}
            bpy.ops.cachefile.open(filepath=path)
            fresh = [item for item in bpy.data.cache_files if item.name not in before]
            return fresh[-1] if fresh else None
        if attr == "movieclips":
            path = os.path.join(tempfile.gettempdir(), "dsh_type_probe.png")
            img = bpy.data.images.new("DSH_ASSET_PROBE_CLIP_IMAGE", 8, 8)
            img.filepath_raw = path
            img.file_format = "PNG"
            img.save()
            bpy.data.images.remove(img)
            return bpy.data.movieclips.load(path)
        if attr == "sounds":
            path = os.path.join(tempfile.gettempdir(), "dsh_type_probe.wav")
            with wave.open(path, "wb") as handle:
                handle.setnchannels(1)
                handle.setsampwidth(2)
                handle.setframerate(8000)
                handle.writeframes(b"\x00\x00" * 800)
            return bpy.data.sounds.load(path)
        if attr == "paint_curves":
            mesh = bpy.data.meshes.new("DSH_ASSET_PROBE_PAINT_MESH")
            ob = bpy.data.objects.new("DSH_ASSET_PROBE_PAINT_OBJECT", mesh)
            bpy.context.scene.collection.objects.link(ob)
            bpy.context.view_layer.objects.active = ob
            ob.select_set(True)
            win = bpy.context.window
            scr = bpy.context.screen
            area = next((a for a in scr.areas if a.type == "VIEW_3D"), None) if scr else None
            region = next((r for r in area.regions if r.type == "WINDOW"), None) if area else None
            if win is None or scr is None or area is None or region is None:
                return None
            brush = bpy.data.brushes.new("DSH_ASSET_PROBE_PAINT_BRUSH", mode="TEXTURE_PAINT")
            brush.stroke_method = "CURVE"
            try:
                with bpy.context.temp_override(window=win, screen=scr, area=area, region=region):
                    bpy.ops.object.mode_set(mode="TEXTURE_PAINT")
                image_paint = getattr(bpy.context.tool_settings, "image_paint", None)
                if image_paint is not None:
                    image_paint.brush = brush
                with bpy.context.temp_override(window=win, screen=scr, area=area, region=region):
                    bpy.ops.paintcurve.new()
            finally:
                try:
                    with bpy.context.temp_override(window=win, screen=scr, area=area, region=region):
                        bpy.ops.object.mode_set(mode="OBJECT")
                except Exception:
                    pass
                try:
                    bpy.data.objects.remove(ob, do_unlink=True)
                    bpy.data.meshes.remove(mesh)
                except Exception:
                    pass
            return bpy.data.paint_curves[-1] if len(bpy.data.paint_curves) else None
        if attr == "objects":
            return bpy.data.objects.new("DSH_ASSET_PROBE_OBJECT", None)
        if attr == "meshes":
            return bpy.data.meshes.new("DSH_ASSET_PROBE_MESH")
        if attr == "curves":
            return bpy.data.curves.new("DSH_ASSET_PROBE_CURVE", "CURVE")
        if attr == "materials":
            return bpy.data.materials.new("DSH_ASSET_PROBE_MATERIAL")
        if attr == "collections":
            return bpy.data.collections.new("DSH_ASSET_PROBE_COLLECTION")
        if attr == "worlds":
            return bpy.data.worlds.new("DSH_ASSET_PROBE_WORLD")
        if attr == "scenes":
            return bpy.data.scenes.new("DSH_ASSET_PROBE_SCENE")
        if attr == "images":
            return bpy.data.images.new("DSH_ASSET_PROBE_IMAGE", 4, 4)
        if attr == "node_groups":
            return bpy.data.node_groups.new("DSH_ASSET_PROBE_NODETREE", "GeometryNodeTree")
        if attr == "texts":
            return bpy.data.texts.new("DSH_ASSET_PROBE_TEXT")
        if attr == "actions":
            return bpy.data.actions.new("DSH_ASSET_PROBE_ACTION")
        if attr == "armatures":
            return bpy.data.armatures.new("DSH_ASSET_PROBE_ARMATURE")
        if attr == "cameras":
            return bpy.data.cameras.new("DSH_ASSET_PROBE_CAMERA")
        if attr == "lights":
            return bpy.data.lights.new("DSH_ASSET_PROBE_LIGHT", "POINT")
        if attr == "lattices":
            return bpy.data.lattices.new("DSH_ASSET_PROBE_LATTICE")
        if attr == "metaballs":
            return bpy.data.metaballs.new("DSH_ASSET_PROBE_META")
        if attr == "speakers":
            return bpy.data.speakers.new("DSH_ASSET_PROBE_SPEAKER")
        if attr == "textures":
            return bpy.data.textures.new("DSH_ASSET_PROBE_TEXTURE", "IMAGE")
        if attr == "brushes":
            return bpy.data.brushes.new("DSH_ASSET_PROBE_BRUSH")
        if attr == "palettes":
            return bpy.data.palettes.new("DSH_ASSET_PROBE_PALETTE")
        if attr == "linestyles":
            return bpy.data.linestyles.new("DSH_ASSET_PROBE_LINESTYLE")
        if attr == "masks":
            return bpy.data.masks.new("DSH_ASSET_PROBE_MASK")
        if attr == "particles":
            return bpy.data.particles.new("DSH_ASSET_PROBE_PARTICLE")
        if attr == "pointclouds":
            return bpy.data.pointclouds.new("DSH_ASSET_PROBE_POINTCLOUD")
        if attr == "hair_curves":
            return bpy.data.hair_curves.new("DSH_ASSET_PROBE_CURVES")
        if attr == "grease_pencils":
            return bpy.data.grease_pencils.new("DSH_ASSET_PROBE_GREASEPENCIL")
        if attr == "paint_curves":
            return bpy.data.paint_curves.new("DSH_ASSET_PROBE_PAINTCURVE")
        if attr == "volumes":
            return bpy.data.volumes.new("DSH_ASSET_PROBE_VOLUME")
        if attr == "shape_keys":
            return bpy.data.shape_keys.new("DSH_ASSET_PROBE_KEY")
        if attr == "screens":
            return bpy.data.screens.new("DSH_ASSET_PROBE_SCREEN")
        if attr == "workspaces":
            return bpy.data.workspaces.new("DSH_ASSET_PROBE_WORKSPACE")
        if attr == "window_managers":
            return bpy.data.window_managers.new("DSH_ASSET_PROBE_WINDOWMANAGER")
        if attr == "lightprobes":
            return bpy.data.lightprobes.new("DSH_ASSET_PROBE_LIGHT_PROBE", "PLANE")
        if attr == "cache_files":
            return bpy.data.cache_files.new("DSH_ASSET_PROBE_CACHEFILE")
    except Exception:
        pass
    coll = getattr(bpy.data, attr, None)
    try:
        for item in coll:
            return item
    except Exception:
        pass
    return None


def test_asset_id_type_collections_full_probe(ctx):
    asset, _root = _prepare_env(ctx, register_provider=False)
    ctx.require("asset.id_type.api", asset is not None, "workflow.asset unavailable")
    ref_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.ref")
    table = getattr(ref_mod, "ID_TYPE_COLLECTIONS", None)
    ctx.require("asset.id_type.table", isinstance(table, dict) and len(table) > 0, "missing ID_TYPE_COLLECTIONS")
    ctx.check("asset.id_type.nonempty_names",
              all(isinstance(k, str) and k and isinstance(v, str) and v for k, v in table.items()), table)
    unsupported = []
    for id_type, coll_name in sorted(table.items()):
        exists = hasattr(bpy.data, coll_name)
        ctx.check("asset.id_type.%s.collection" % id_type, exists, coll_name)
        if not exists:
            continue
        sample = _sample_for_collection(coll_name)
        if sample is None:
            unsupported.append({"id_type": id_type, "collection": coll_name, "reason": "no_sample"})
            continue
        try:
            sample.asset_mark()
            marked = getattr(sample, "asset_data", None) is not None
            reason = "" if marked else "asset_mark did not set asset_data"
        except Exception as exc:
            marked = False
            reason = "%s: %s" % (type(exc).__name__, exc)
        try:
            sample.asset_clear()
        except Exception:
            pass
        if not marked:
            unsupported.append({"id_type": id_type, "collection": coll_name, "reason": reason})
    ctx.check("asset.id_type.probe_summary", not unsupported, {"count": len(table), "unsupported": unsupported})


def test_asset_import_mapping_collection_and_rollback(ctx):
    asset, root = _prepare_env(ctx)
    chair = _make_object("Chair")
    chair_saved = _save(ctx, asset, {"object": chair.name})
    ctx.require("asset.import.chair_saved", chair_saved.get("ok") is True, chair_saved)
    parent = _make_collection("ImportSet")
    child = _make_object("SetChild")
    bpy.context.scene.collection.objects.unlink(child)
    parent.objects.link(child)
    set_saved = _save(ctx, asset, {"collection": parent.name})
    ctx.require("asset.import.set_saved", set_saved.get("ok") is True, set_saved)
    temp_ob = _make_object("TempImport")
    temp_saved = _save(ctx, asset, {"object": temp_ob.name})
    ctx.require("asset.import.temp_saved", temp_saved.get("ok") is True, temp_saved)
    temp_ref = temp_saved["ref"]
    bpy.data.objects.remove(temp_ob, do_unlink=True)

    dup = _dispatch(ctx, asset, "import", {"ref": chair_saved["ref"]})
    ctx.require("asset.import.object.ok", dup.get("ok") is True, dup)
    imported = dup.get("imported") or []
    ctx.check("asset.import.object.mapping_shape", len(imported) == 1 and imported[0].get("requestedName") == "Chair",
              imported)
    if imported:
        names = imported[0].get("actualNames") or []
        ctx.check("asset.import.object.renamed", any(str(n).startswith("Chair") and n != "Chair" for n in names)
                  and bool(imported[0].get("renamed")) and imported[0].get("linked") is False, imported[0])
        ctx.check("asset.import.object.actual_exists", any(bpy.data.objects.get(str(n)) is not None for n in names), names)

    set_res = _dispatch(ctx, asset, "import", {"ref": set_saved["ref"]})
    ctx.require("asset.import.collection.ok", set_res.get("ok") is True, set_res)
    set_entries = set_res.get("imported") or []
    ctx.check("asset.import.collection.entries", len(set_entries) == 1, set_entries)
    if set_entries:
        set_names = set_entries[0].get("actualNames") or []
        ctx.check("asset.import.collection.actual_names", len(set_names) >= 2
                  and any(str(n).startswith("SetChild") and n != "SetChild" for n in set_names)
                  and any(str(n).startswith("ImportSet") and n != "ImportSet" for n in set_names), set_names)
        ctx.check("asset.import.collection.child_exists",
                  any(bpy.data.objects.get(str(n)) is not None for n in set_names if str(n).startswith("SetChild")),
                  [o.name for o in bpy.data.objects])

    before_objects = sorted(o.name for o in bpy.data.objects)
    before_collections = sorted(c.name for c in bpy.data.collections)
    before_materials = sorted(m.name for m in bpy.data.materials)
    missing_ref = {"source": "dsh", "library": chair_saved["ref"]["library"], "id_type": "OBJECT", "name": "DoesNotExist"}
    failed = _dispatch(ctx, asset, "import", {"refs": [temp_ref, missing_ref]})
    ctx.check("asset.import.rollback.failure", failed.get("ok") is False
              and failed.get("error") in ("asset_import_failed", "asset_not_found"), failed)
    ctx.check("asset.import.rollback.no_objects",
              sorted(o.name for o in bpy.data.objects) == before_objects
              and bpy.data.objects.get("TempImport") is None, sorted(o.name for o in bpy.data.objects))
    ctx.check("asset.import.rollback.no_collections", sorted(c.name for c in bpy.data.collections) == before_collections,
              sorted(c.name for c in bpy.data.collections))
    ctx.check("asset.import.rollback.no_materials", sorted(m.name for m in bpy.data.materials) == before_materials,
              sorted(m.name for m in bpy.data.materials))


def test_asset_essentials_local_import(ctx):
    asset, _root = _prepare_env(ctx, register_provider=False)
    listed = _list(ctx, asset, {"source": "essentials", "limit": 100})
    ctx.require("asset.essentials.list.ok", listed.get("ok") is True, json.dumps(listed, ensure_ascii=False)[:600])
    rows = _items(listed)
    ctx.check("asset.essentials.nonempty", len(rows) > 0, len(rows))
    target = None
    for row in rows:
        ref = row.get("ref") if isinstance(row, dict) else None
        if isinstance(ref, dict) and ref.get("source") == "essentials" and ref.get("name") == "Smooth by Angle":
            target = row
            break
    ctx.require("asset.essentials.smooth_by_angle_present", target is not None,
                [r.get("ref") for r in rows[:10]])
    ref = target["ref"]
    ctx.check("asset.essentials.library_local_file", isinstance(ref.get("library"), str)
              and Path(ref["library"]).is_file(), ref)
    res = _dispatch(ctx, asset, "import", {"ref": ref})
    ctx.require("asset.essentials.import.ok", res.get("ok") is True and res.get("error") != "asset_not_local", res)
    entries = res.get("imported") or []
    ctx.check("asset.essentials.import.entry", len(entries) == 1 and entries[0].get("linked") is False, entries)
    if entries:
        actual = entries[0].get("actualNames") or []
        ctx.check("asset.essentials.import.actual_name", any(str(n).startswith("Smooth by Angle") for n in actual), actual)
        ctx.check("asset.essentials.import.local_node_group",
                  any(bpy.data.node_groups.get(str(n)) is not None for n in actual), [g.name for g in bpy.data.node_groups])


def test_asset_current_file_list_and_import_no_copy(ctx):
    asset, _root = _prepare_env(ctx, register_provider=False)
    ob = _make_object("LiveThing")
    ob.asset_mark()
    ctx.require("asset.current_file.marked", getattr(ob, "asset_data", None) is not None, "asset_mark failed")
    listed = _list(ctx, asset, {"source": "current_file", "query": "LiveThing"})
    ctx.require("asset.current_file.list.ok", listed.get("ok") is True, listed)
    rows = _items(listed)
    row = _find_row(rows, source="current_file", id_type="OBJECT", name="LiveThing")
    ctx.require("asset.current_file.listed", row is not None, [r.get("ref") for r in rows])
    before = sorted(o.name for o in bpy.data.objects)
    res = _dispatch(ctx, asset, "import", {"ref": row["ref"]})
    ctx.require("asset.current_file.import.ok", res.get("ok") is True, res)
    ctx.check("asset.current_file.already_status", res.get("status") == "asset_already_in_scene"
              and res.get("name") == "LiveThing" and res.get("id_type") == "OBJECT", res)
    ctx.check("asset.current_file.no_copy", sorted(o.name for o in bpy.data.objects) == before
              and bpy.data.objects.get("LiveThing.001") is None, sorted(o.name for o in bpy.data.objects))


def test_asset_selftest_isolated_no_pollution(ctx):
    global _PROVIDER_CALLS
    asset, root = _prepare_env(ctx, register_provider=False)
    sentinel = Path(root) / "sentinel.txt"
    sentinel.write_text("keep", encoding="utf-8")
    before_objects = sorted(o.name for o in bpy.data.objects)
    before_materials = sorted(m.name for m in bpy.data.materials)
    before_collections = sorted(c.name for c in bpy.data.collections)
    before_file = bpy.data.filepath
    before_calls = _PROVIDER_CALLS
    before_tmp = set(os.listdir(tempfile.gettempdir()))
    res = _dispatch(ctx, asset, "selftest", {})
    ctx.require("asset.selftest.ok", res.get("ok") is True, json.dumps(res, ensure_ascii=False)[:800])
    steps = res.get("steps")
    ctx.check("asset.selftest.steps", isinstance(steps, list) and len(steps) >= 1, res)
    ctx.check("asset.selftest.provider_untouched", _PROVIDER_CALLS == before_calls, [_PROVIDER_CALLS, before_calls])
    ctx.check("asset.selftest.no_real_library_write", sorted(p.name for p in Path(root).iterdir()) == ["sentinel.txt"],
              [p.name for p in Path(root).iterdir()])
    ctx.check("asset.selftest.scene_unchanged",
              sorted(o.name for o in bpy.data.objects) == before_objects
              and sorted(m.name for m in bpy.data.materials) == before_materials
              and sorted(c.name for c in bpy.data.collections) == before_collections,
              {"objects": [o.name for o in bpy.data.objects], "materials": [m.name for m in bpy.data.materials]})
    ctx.check("asset.selftest.filepath_unchanged", bpy.data.filepath == before_file, bpy.data.filepath)
    new_tmp = sorted(name for name in set(os.listdir(tempfile.gettempdir())) - before_tmp
                     if name.startswith("dsh-asset"))
    ctx.check("asset.selftest.temp_cleaned", new_tmp == [], new_tmp)


def _path_key(value):
    text = str(value or "")
    if not text:
        return ""
    return os.path.normcase(os.path.realpath(os.path.abspath(text)))


def _has_version_hint(receipt):
    hint = receipt.get("hint") if isinstance(receipt, dict) else None
    if not isinstance(hint, str) or not hint.strip():
        return False
    lowered = hint.lower()
    return "not a blend" not in lowered and "failed to read blend file" not in lowered


def _cross_receipt_fields_ok(ctx, prefix, receipt, path, source_version, current_version):
    ctx.check(prefix + ".path", _path_key(receipt.get("path")) == _path_key(path), receipt)
    ctx.check(prefix + ".sourceVersion", receipt.get("sourceVersion") == source_version, receipt)
    ctx.check(prefix + ".currentVersion", receipt.get("currentVersion") == current_version, receipt)
    ctx.check(prefix + ".hint", _has_version_hint(receipt), receipt)


def test_asset_version_header_and_invalid_file(ctx):
    asset, root = _prepare_env(ctx)
    ob = _make_object("VerObj")
    saved = _save(ctx, asset, {"object": ob.name})
    ctx.require("asset.version.save.ok", saved.get("ok") is True, saved)
    path = Path(saved["path"])
    major, minor = bpy.app.version[0], bpy.app.version[1]
    if major >= 5:
        expected_header = ("BLENDER17-01v%02d%02d" % (major, minor)).encode("ascii")
        header = path.read_bytes()[:17]
    else:
        expected_header = ("BLENDER-v%d%02d" % (major, minor)).encode("ascii")
        header = path.read_bytes()[:12]
    ctx.check("asset.version.header_magic", header == expected_header,
              {"got": header, "expected": expected_header})
    expected_version = "%d.%d" % (major, minor)
    ctx.check("asset.version.save_source_version", saved.get("sourceVersion") == expected_version,
              saved.get("sourceVersion"))
    rows = _items(_list(ctx, asset, {"source": "dsh", "library": root, "query": "VerObj"}))
    row = _find_row(rows, id_type="OBJECT", name="VerObj")
    ctx.require("asset.version.listed", row is not None, rows)
    ctx.check("asset.version.list_source_version", row.get("sourceVersion") == expected_version, row)

    broken_path = Path(root) / "broken.blend"
    broken_path.write_bytes(b"NOT-A-BLEND-FILE")
    all_rows = _items(_list(ctx, asset, {"source": "dsh", "library": root, "limit": 200}))
    broken_row = None
    for r in all_rows:
        if not isinstance(r, dict):
            continue
        if str(r.get("path", "")).endswith("broken.blend") or (
            isinstance(r.get("ref"), dict) and r["ref"].get("name") == "broken"
        ):
            broken_row = r
            break
    ctx.require("asset.version.broken_row_present", broken_row is not None, [r.get("path") or r.get("ref") for r in all_rows])
    ctx.check("asset.version.broken_readable_false", broken_row.get("readable") is False, broken_row)
    ctx.check("asset.version.broken_reason", broken_row.get("reason") == "asset_invalid_file", broken_row)

    cross = os.environ.get("DSH_ASSET_CROSS_VERSION_BLEND", "")
    if cross:
        cross_path = os.path.abspath(cross)
        cross_dir = os.path.dirname(cross_path)
        reader_version = "%d.%d" % (major, minor)
        facts = importlib.import_module("dsh_blender_runtime.kernel.facts")
        old_root = _TARGET_ROOT
        old_asset_env = os.environ.get("DSH_ASSET_ROOT")
        os.environ["DSH_ASSET_ROOT"] = cross_dir
        try:
            try:
                facts.apply_session(assets={"root": cross_dir}, env=dict(os.environ))
            except TypeError:
                facts.apply_session(assets={"root": cross_dir})
            res = _list(ctx, asset, {"source": "dsh", "limit": 200})
            ctx.require("asset.version.cross_list.ok", res.get("ok") is True, res)
            cross_rows = _items(res)
            cross_row = None
            for r in cross_rows:
                if not isinstance(r, dict):
                    continue
                if _path_key(r.get("path")) == _path_key(cross_path):
                    cross_row = r
                    break
                ref = r.get("ref")
                if isinstance(ref, dict) and _path_key(ref.get("library")) == _path_key(cross_path):
                    cross_row = r
                    break
            ctx.require("asset.version.cross_row_present", cross_row is not None,
                        {"target": cross_path, "paths": [r.get("path") for r in cross_rows if isinstance(r, dict)]})
            print("  INFO asset.version.cross_row " + json.dumps({
                "path": cross_row.get("path"),
                "ref": cross_row.get("ref"),
                "readable": cross_row.get("readable"),
                "reason": cross_row.get("reason"),
                "sourceVersion": cross_row.get("sourceVersion"),
                "currentVersion": cross_row.get("currentVersion"),
                "hint": cross_row.get("hint"),
            }, ensure_ascii=False))
            ctx.check("asset.version.cross_row_target_path",
                      _path_key(cross_row.get("path")) == _path_key(cross_path), cross_row)

            cross_ref = {
                "source": "dsh",
                "library": cross_path,
                "id_type": "OBJECT",
                "name": "CrossObject",
            }
            supports_new = (major, minor) >= (4, 5)
            if supports_new:
                ctx.check("asset.version.cross_readable_true", cross_row.get("readable") is True, cross_row)
                ctx.check("asset.version.cross_list_source_version",
                          cross_row.get("sourceVersion") == "5.2", cross_row)
                got = _dispatch(ctx, asset, "get", {"ref": cross_ref})
                ctx.check("asset.version.cross_get_ok",
                          got.get("ok") is True and got.get("sourceVersion") == "5.2", got)
                before_objects = sorted(o.name for o in bpy.data.objects)
                before_meshes = sorted(m.name for m in bpy.data.meshes)
                imported = _dispatch(ctx, asset, "import", {"ref": cross_ref})
                ctx.check("asset.version.cross_import_ok", imported.get("ok") is True, imported)
                ctx.check("asset.version.cross_import_object",
                          "CrossObject" in [o.name for o in bpy.data.objects],
                          [o.name for o in bpy.data.objects])
                for obj in list(bpy.data.objects):
                    if obj.name not in before_objects:
                        try:
                            bpy.data.objects.remove(obj, do_unlink=True)
                        except Exception:
                            pass
                for mesh in list(bpy.data.meshes):
                    if mesh.name not in before_meshes and getattr(mesh, "users", 0) == 0:
                        try:
                            bpy.data.meshes.remove(mesh)
                        except Exception:
                            pass
                ctx.check("asset.version.cross_import_cleanup",
                          sorted(o.name for o in bpy.data.objects) == before_objects,
                          [o.name for o in bpy.data.objects])
            else:
                ctx.check("asset.version.cross_readable_false", cross_row.get("readable") is False, cross_row)
                ctx.check("asset.version.cross_reason",
                          cross_row.get("reason") == "asset_version_unsupported", cross_row)
                ctx.check("asset.version.cross_list_source_version",
                          cross_row.get("sourceVersion") == "5.2", cross_row)
                ctx.check("asset.version.cross_list_current_version",
                          cross_row.get("currentVersion") == reader_version, cross_row)
                ctx.check("asset.version.cross_list_hint", _has_version_hint(cross_row), cross_row)
                ctx.check("asset.version.cross_list_no_ref", cross_row.get("ref") is None, cross_row)

                failed_get = _dispatch(ctx, asset, "get", {"ref": cross_ref})
                ctx.check("asset.version.cross_get_failure",
                          failed_get.get("ok") is False
                          and failed_get.get("error") == "asset_version_unsupported"
                          and failed_get.get("stage") == "get", failed_get)
                _cross_receipt_fields_ok(ctx, "asset.version.cross_get", failed_get,
                                         cross_path, "5.2", reader_version)
                ctx.check("asset.version.cross_get_no_success_fields",
                          "ref" not in failed_get and "images" not in failed_get
                          and "thumbnail" not in failed_get, failed_get)

                before_objects = sorted(o.name for o in bpy.data.objects)
                before_meshes = sorted(m.name for m in bpy.data.meshes)
                failed_import = _dispatch(ctx, asset, "import", {"ref": cross_ref})
                ctx.check("asset.version.cross_import_failure",
                          failed_import.get("ok") is False
                          and failed_import.get("error") == "asset_version_unsupported"
                          and failed_import.get("stage") == "import", failed_import)
                _cross_receipt_fields_ok(ctx, "asset.version.cross_import", failed_import,
                                         cross_path, "5.2", reader_version)
                ctx.check("asset.version.cross_import_unchanged",
                          sorted(o.name for o in bpy.data.objects) == before_objects
                          and sorted(m.name for m in bpy.data.meshes) == before_meshes,
                          {"objects": [o.name for o in bpy.data.objects],
                           "meshes": [m.name for m in bpy.data.meshes]})
        finally:
            if old_asset_env is None:
                os.environ.pop("DSH_ASSET_ROOT", None)
            else:
                os.environ["DSH_ASSET_ROOT"] = old_asset_env
            try:
                facts.apply_session(assets={"root": old_root}, env=dict(os.environ))
            except TypeError:
                facts.apply_session(assets={"root": old_root})
