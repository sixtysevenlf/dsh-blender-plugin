# -*- coding: utf-8 -*-
"""Persistent kernel bootstrap and GPU engine prelude.

The host sends one JSON payload; :func:`invoke` installs the kernel into the
caller's namespace (the headless wrapper passes ``globals()``).  No Python
source is embedded in TypeScript: ``shared/protocol/boot.generated.ts`` carries
this file's path and sha256, and the fixed prefix imports this module.
"""

from __future__ import annotations

import json as _json
import os as _os
import sys as _sys
import types as _types


def _kernel():
    K = _sys.modules.get("dsh_rt_kernel")
    if K is None:
        K = _types.ModuleType("dsh_rt_kernel")
        _sys.modules["dsh_rt_kernel"] = K
    # 3.1 迁移提示：旧属性已删除。裸 AttributeError 不会告诉 agent 新写法。
    from dsh_blender_runtime import _migration

    _migration.install(K)
    return K


def _light_hygiene(apply=False, max_shadow=4):
    import bpy as _b

    lights = [o for o in _b.data.objects if o.type == "LIGHT"]
    rows = [
        {
            "name": o.name,
            "type": o.data.type,
            "energy": round(float(o.data.energy), 3),
            "shadow": bool(o.data.use_shadow),
        }
        for o in lights
    ]
    res = {
        "lights": len(rows),
        "shadow_casters_before": sum(1 for r in rows if r["shadow"]),
        "by_type": {},
        "max_shadow": int(max_shadow),
    }
    for r in rows:
        res["by_type"][r["type"]] = res["by_type"].get(r["type"], 0) + 1
    pool = None
    try:
        pool = str(_b.context.scene.eevee.shadow_pool_size)
    except Exception:
        pass
    res["shadow_pool_size"] = pool
    if apply:
        keep = 0
        for o in sorted(lights, key=lambda x: -float(x.data.energy)):
            if o.data.type in {"POINT", "SPOT"}:
                if keep < int(max_shadow):
                    keep += 1
                else:
                    o.data.use_shadow = False
        try:
            _b.context.scene.eevee.shadow_pool_size = "2048"
        except Exception:
            pass
        res["shadow_casters_after"] = sum(1 for o in lights if o.data.use_shadow)
        res["shadow_pool_size"] = getattr(_b.context.scene.eevee, "shadow_pool_size", pool)
    res["hint"] = (
        "EEVEE 阴影池上限 2048 MB（枚举，写 4096 无效）。亮灯多的场景请 apply=True："
        "只保留能量最高的 max_shadow 盏点/聚光灯投影，其余 use_shadow=False。"
    )
    print("LIGHT_HYGIENE " + _json.dumps(res, ensure_ascii=False))
    return res


def _route_collections(rules=None, apply=True):
    import bpy as _b

    DEFAULT = [
        ("LGT-", "COL_Lights"),
        ("LIGHT-", "COL_Lights"),
        ("CAM-", "COL_Camera"),
        ("GEO-VFX-", "COL_VFX"),
        ("GEO-CITY-", "COL_City"),
        ("GEO-GZ-", "COL_Godzilla"),
    ]
    rules = rules or DEFAULT
    moved = []
    for ob in list(_b.data.objects):
        for pref, cname in rules:
            if ob.name.startswith(pref):
                coll = _b.data.collections.get(cname) or _b.data.collections.new(cname)
                if coll.name not in [c.name for c in ob.users_collection]:
                    for c in list(ob.users_collection):
                        c.objects.unlink(ob)
                    coll.objects.link(ob)
                    moved.append({"object": ob.name, "collection": coll.name})
                break
    res = {"moved": moved, "count": len(moved), "rules": [list(r) for r in rules]}
    print("ROUTE_COLLECTIONS " + _json.dumps(res, ensure_ascii=False))
    return res


def _api_index(K):
    idx = getattr(K, "_dsh_api_index", None)
    if idx is not None:
        return idx
    root = K.paths.runtime_dir
    if not root:
        raise RuntimeError(
            "K.paths.runtime_dir 未注入：无法定位 blender/python/dsh_blender_runtime/modules.json；"
            "重连或重启 Blender 后再试"
        )
    path = _os.path.join(root, "dsh_blender_runtime", "modules.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            man = _json.load(f)
    except OSError as e:
        raise RuntimeError(
            "读不到模块地址表 %s：%s（确认 <plugin>/blender/python/dsh_blender_runtime 完整）" % (path, e)
        )
    mods = dict(man.get("modules") or {})
    idx = (mods, tuple(man.get("nonAddresses") or ()), path)
    K._dsh_api_index = idx
    return idx


def _kernel_api(addr, K):
    import importlib as _il

    s = str(addr or "").strip()
    if s.count(".") != 1 or not s.split(".")[0] or not s.split(".")[1]:
        raise ValueError(
            '模块地址要写成 "<domain>.<module>"（例："render.qc"），收到 %r' % (addr,)
        )
    domain, name = s.split(".")
    mods, non, path = _api_index(K)
    if name.endswith("_impl"):
        raise AttributeError(
            "%r 是实现包，不是模块地址：用它的公开名 %r（%s）" % (s, domain + "." + name[:-5], path)
        )
    if mods.get(name) != domain:
        raise AttributeError(
            "未知模块地址 %r；可用地址：%s（%s）"
            % (s, ", ".join(sorted("%s.%s" % (d, n) for n, d in mods.items())), path)
        )
    if name in non:
        raise AttributeError(
            "%r 在 nonAddresses 里：它是装载器/守护模块，没有模块级 API（%s）" % (s, path)
        )
    mod = _il.import_module("dsh_blender_runtime.%s.%s" % (domain, name))
    api = getattr(mod, "API", None)
    if api is None:
        raise AttributeError(
            "模块 dsh_blender_runtime.%s.%s 没有导出 API（应有一行模块级 API = ...；%s）"
            % (domain, name, path)
        )
    return api


def engine_prelude(mode="eevee", manual=False):
    """Configure the GPU/engine and print exactly one DSH_GPU JSON line."""
    import bpy

    info = {"mode": mode, "manual": bool(manual)}
    try:
        import gpu

        info["backend"] = gpu.platform.backend_type_get()
        info["renderer"] = gpu.platform.renderer_get()
    except Exception as e:
        info["backend"] = "n/a: %s" % str(e)[:60]
    sc = bpy.context.scene
    info["before"] = {"engine": sc.render.engine}
    if mode == "keep":
        info["ok"] = True
        info["skipped"] = True
        info["after"] = {"engine": sc.render.engine}
        print("DSH_GPU " + _json.dumps(info, ensure_ascii=False))
        return info
    if mode == "cycles":
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
        except Exception as e:
            info.update({"ok": False, "error": "no cycles prefs: %s" % e})
            print("DSH_GPU " + _json.dumps(info, ensure_ascii=False))
            return info

        def snap():
            try:
                devs = [d.name for d in prefs.devices if d.use and d.type != "CPU"]
            except Exception:
                devs = []
            return {
                "device_type": prefs.compute_device_type,
                "scene_device": getattr(sc.cycles, "device", None),
                "gpu_enabled": devs,
            }

        info["cycles_before"] = snap()
        if info["cycles_before"]["device_type"] == "NONE" or not info["cycles_before"]["gpu_enabled"]:
            chosen = None
            errs = []
            for t in ["OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"]:
                try:
                    prefs.compute_device_type = t
                    prefs.get_devices()
                    if [d for d in prefs.devices if d.type != "CPU"]:
                        for d in prefs.devices:
                            d.use = d.type != "CPU"
                        chosen = t
                        break
                except Exception as e:
                    errs.append("%s: %s" % (t, e))
            info["tried"] = errs
            info["configured"] = chosen
            if not chosen:
                info["error"] = "no GPU backend available (tried OPTIX/CUDA/HIP/ONEAPI/METAL)"
        try:
            sc.render.engine = "CYCLES"
            if info.get("configured"):
                sc.cycles.device = "GPU"
        except Exception as e:
            info["engine_set_err"] = str(e)[:80]
        info["cycles_after"] = snap()
        a = info["cycles_after"]
        info["fell_back_to_cpu"] = bool(a["device_type"] == "NONE" or not a["gpu_enabled"])
        info["ok"] = (not info["fell_back_to_cpu"]) or (not manual)
        info["after"] = {"engine": sc.render.engine}
        print("DSH_GPU " + _json.dumps(info, ensure_ascii=False))
        return info
    ee = getattr(sc, "eevee", None)
    info["before"]["rt"] = getattr(ee, "use_raytracing", None)
    info["before"]["samples"] = getattr(ee, "taa_render_samples", None)
    try:
        # 4.2–4.9 → BLENDER_EEVEE_NEXT，5.0+ → BLENDER_EEVEE；名字不对抛 TypeError。
        order = (
            ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE")
            if (4, 2, 0) <= bpy.app.version < (5, 0, 0)
            else ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")
        )
        tried, eng_err, eng_ok = [], None, False
        for name in order:
            tried.append(name)
            try:
                sc.render.engine = name
                eng_ok = True
                break
            except (TypeError, ValueError) as exc:
                eng_err = exc
        if not eng_ok:
            info["ok"] = False
            info["error"] = "EEVEE 标识都不被接受（%s）：%s" % (" / ".join(tried), eng_err)
            info["engine_tried"] = tried
            info["after"] = {"engine": sc.render.engine}
            print("DSH_GPU " + _json.dumps(info, ensure_ascii=False))
            return info
        info["engine"] = sc.render.engine
        if ee is not None:
            if hasattr(ee, "use_raytracing"):
                ee.use_raytracing = True
            if hasattr(ee, "ray_tracing_method"):
                try:
                    ee.ray_tracing_method = "SCREEN"
                except Exception:
                    pass
            if hasattr(ee, "use_shadows"):
                ee.use_shadows = True
            for attr, val in (("shadow_ray_count", 2), ("shadow_step_count", 8)):
                if hasattr(ee, attr):
                    try:
                        setattr(ee, attr, val)
                    except Exception:
                        pass
            cur = getattr(ee, "taa_render_samples", 64) or 64
            if hasattr(ee, "taa_render_samples") and cur < 64:
                ee.taa_render_samples = 64
        info["configured"] = (
            "eevee-rt" if (ee is not None and getattr(ee, "use_raytracing", False)) else "eevee"
        )
    except Exception as e:
        info["ok"] = False
        info["error"] = "%s: %s" % (type(e).__name__, str(e)[:120])
    info["after"] = {
        "engine": sc.render.engine,
        "rt": getattr(ee, "use_raytracing", None),
        "ray_method": str(getattr(ee, "ray_tracing_method", "")),
        "samples": getattr(ee, "taa_render_samples", None),
    }
    info["fell_back_to_cpu"] = False
    info.setdefault("ok", True)
    print("DSH_GPU " + _json.dumps(info, ensure_ascii=False))
    return info


def invoke(payload, namespace=None):
    """Install the kernel into ``namespace`` (the headless script's globals)."""
    ns = namespace if namespace is not None else globals()
    runtime_dir = str(payload["runtime_dir"])
    win_tmp = str(payload["win_tmp"])
    env = payload.get("env") or {}
    if runtime_dir not in _sys.path:
        _sys.path.insert(0, runtime_dir)
    K = _kernel()
    import bpy
    import math
    import mathutils

    K.light_hygiene = _light_hygiene
    K.route_collections = _route_collections
    from dsh_blender_runtime.kernel import facts as _facts, paths as _paths

    _facts.install(K, env)
    _paths.install(K, env=env, out_dir=win_tmp, runtime_dir=runtime_dir)
    if getattr(K, "dsh_kit", None) is None:
        import importlib as _dsh_il

        _dsh_il.import_module("dsh_blender_runtime.kernel.kit")
    K.api = lambda addr: _kernel_api(addr, K)
    ns.update(
        {
            "K": K,
            "bpy": bpy,
            "math": math,
            "mathutils": mathutils,
            "Vector": mathutils.Vector,
            "DSH_OUT": K.paths.out_dir,
            "DSH_WIN": K.paths.win_path,
            "DSH_WSL": K.paths.wsl_path,
            "_dsh_boot": _sys.modules[__name__],
        }
    )
    return K
