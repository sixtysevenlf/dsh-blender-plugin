import fs from 'node:fs'
import path from 'node:path'
import { blenderPath } from '../config/platform.js'
import { moduleNameOf, readPyManifest } from '../paths/manifest.js'

export interface PySource {
  pyImportExpr(addr: unknown): string
  pyPreloadExpr(addrs: readonly unknown[]): string
}

/** Build the two preload expressions once the runtime paths are known. */
export function createPySource(input: {
  pyRoot: string
  blenderExe: string | null
  isWsl: boolean
}): PySource {
  const manifest = readPyManifest(
    JSON.parse(
      fs.readFileSync(path.join(input.pyRoot, 'dsh_blender_runtime', 'modules.json'), 'utf8'),
    ),
  )
  const preload = (addrs: readonly unknown[]): string => {
    const names = addrs.map((a) => moduleNameOf(manifest, a))
    if (!names.length) throw new Error('preload 列表为空')
    return (
      'import sys;sys.path.insert(0,' +
      JSON.stringify(blenderPath(input.pyRoot, input.blenderExe, input.isWsl)) +
      ');import ' +
      names.join(', ')
    )
  }
  return { pyImportExpr: (addr) => preload([addr]), pyPreloadExpr: preload }
}

/**
 * Python source builders: the persistent kernel bootstrap, the GPU prelude and
 * the act wrapper. The bootstrap receives its paths from the caller.
 */
import type { EnvSettings } from '../paths/create.js'

export type { EnvSettings }

export const GPU_PRELUDE = [
  'def _dsh_engine_setup():',
  '    import bpy, json',
  '    mode = __DSH_ENGINE__',
  '    manual = __DSH_GPU_MANUAL__',
  '    info = {"mode": mode, "manual": manual}',
  '    try:',
  '        import gpu',
  '        info["backend"] = gpu.platform.backend_type_get()',
  '        info["renderer"] = gpu.platform.renderer_get()',
  '    except Exception as e:',
  '        info["backend"] = "n/a: %s" % str(e)[:60]',
  '    sc = bpy.context.scene',
  '    info["before"] = {"engine": sc.render.engine}',
  '    if mode == "keep":',
  '        info["ok"] = True',
  '        info["skipped"] = True',
  '        info["after"] = {"engine": sc.render.engine}',
  '        print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '        return',
  '    if mode == "cycles":',
  '        try:',
  '            prefs = bpy.context.preferences.addons["cycles"].preferences',
  '        except Exception as e:',
  '            info.update({"ok": False, "error": "no cycles prefs: %s" % e})',
  '            print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '            return',
  '        def snap():',
  '            try:',
  '                devs = [d.name for d in prefs.devices if d.use and d.type != "CPU"]',
  '            except Exception:',
  '                devs = []',
  '            return {"device_type": prefs.compute_device_type, "scene_device": getattr(sc.cycles, "device", None), "gpu_enabled": devs}',
  '        info["cycles_before"] = snap()',
  '        if info["cycles_before"]["device_type"] == "NONE" or not info["cycles_before"]["gpu_enabled"]:',
  '            chosen = None',
  '            errs = []',
  '            for t in ["OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"]:',
  '                try:',
  '                    prefs.compute_device_type = t',
  '                    prefs.get_devices()',
  '                    if [d for d in prefs.devices if d.type != "CPU"]:',
  '                        for d in prefs.devices:',
  '                            d.use = (d.type != "CPU")',
  '                        chosen = t',
  '                        break',
  '                except Exception as e:',
  '                    errs.append("%s: %s" % (t, e))',
  '            info["tried"] = errs',
  '            info["configured"] = chosen',
  '            if not chosen:',
  '                info["error"] = "no GPU backend available (tried OPTIX/CUDA/HIP/ONEAPI/METAL)"',
  '        try:',
  '            sc.render.engine = "CYCLES"',
  '            if info.get("configured"):',
  '                sc.cycles.device = "GPU"',
  '        except Exception as e:',
  '            info["engine_set_err"] = str(e)[:80]',
  '        info["cycles_after"] = snap()',
  '        a = info["cycles_after"]',
  '        info["fell_back_to_cpu"] = bool(a["device_type"] == "NONE" or not a["gpu_enabled"])',
  '        info["ok"] = (not info["fell_back_to_cpu"]) or (not manual)',
  '        info["after"] = {"engine": sc.render.engine}',
  '        print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '        return',
  '    ee = getattr(sc, "eevee", None)',
  '    info["before"]["rt"] = getattr(ee, "use_raytracing", None)',
  '    info["before"]["samples"] = getattr(ee, "taa_render_samples", None)',
  '    try:',
  '        # 4.2–4.9 → BLENDER_EEVEE_NEXT，5.0+ → BLENDER_EEVEE；名字不对抛 TypeError，',
  '        # 旧代码在 except 里吞掉，光追/采样静默丢失。版本门在前，失败换另一个名字。',
  '        order = ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE") if (4, 2, 0) <= bpy.app.version < (5, 0, 0) \\',
  '            else ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")',
  '        tried, eng_err, eng_ok = [], None, False',
  '        for name in order:',
  '            tried.append(name)',
  '            try:',
  '                sc.render.engine = name',
  '                eng_ok = True',
  '                break',
  '            except (TypeError, ValueError) as exc:',
  '                eng_err = exc',
  '        if not eng_ok:',
  '            info["ok"] = False',
  '            info["error"] = "EEVEE 标识都不被接受（%s）：%s" % (" / ".join(tried), eng_err)',
  '            info["engine_tried"] = tried',
  '            info["after"] = {"engine": sc.render.engine}',
  '            print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '            return',
  '        info["engine"] = sc.render.engine',
  '        if ee is not None:',
  '            if hasattr(ee, "use_raytracing"):',
  '                ee.use_raytracing = True',
  '            if hasattr(ee, "ray_tracing_method"):',
  '                try:',
  '                    ee.ray_tracing_method = "SCREEN"',
  '                except Exception:',
  '                    pass',
  '            if hasattr(ee, "use_shadows"):',
  '                ee.use_shadows = True',
  '            for attr, val in (("shadow_ray_count", 2), ("shadow_step_count", 8)):',
  '                if hasattr(ee, attr):',
  '                    try:',
  '                        setattr(ee, attr, val)',
  '                    except Exception:',
  '                        pass',
  '            cur = getattr(ee, "taa_render_samples", 64) or 64',
  '            if hasattr(ee, "taa_render_samples") and cur < 64:',
  '                ee.taa_render_samples = 64',
  '        info["configured"] = "eevee-rt" if (ee is not None and getattr(ee, "use_raytracing", False)) else "eevee"',
  '    except Exception as e:',
  '        info["ok"] = False',
  '        info["error"] = "%s: %s" % (type(e).__name__, str(e)[:120])',
  '    info["after"] = {"engine": sc.render.engine, "rt": getattr(ee, "use_raytracing", None),',
  '                     "ray_method": str(getattr(ee, "ray_tracing_method", "")), "samples": getattr(ee, "taa_render_samples", None)}',
  '    info["fell_back_to_cpu"] = False',
  '    info.setdefault("ok", True)',
  '    print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '_dsh_engine_setup()',
  'del _dsh_engine_setup',
].join('\n')

export function kernelBootstrap(input: {
  winTmp: string
  pyRoot: string
  envSettings: EnvSettings
  blenderExe?: string | null
  isWsl?: boolean
}): string {
  const runtimeDir = blenderPath(input.pyRoot, input.blenderExe, input.isWsl)
  return [...kernelCore(), ...kernelRuntime(runtimeDir, input.envSettings, input.winTmp)].join('\n')
}

function kernelCore(): string[] {
  return [
    'import sys as _sys, types as _types',
    'K = _sys.modules.get("dsh_rt_kernel")',
    'if K is None:',
    '    K = _types.ModuleType("dsh_rt_kernel")',
    '    _sys.modules["dsh_rt_kernel"] = K',
    // 3.1 迁移提示：旧属性已删除。裸 AttributeError 不会告诉 agent 新写法（实测 4 个 agent
    // 在 preload 那一步卡过一轮），所以把"属性没了"变成"给出新写法和地址表"。
    // 提示文本在 blender/python/dsh_blender_runtime/_migration.py（Python 侧可单测），这里只 import 并安装。
    'from dsh_blender_runtime import _migration',
    '_migration.install(K)',
    'import bpy, math, mathutils',
    // ---- v2.6（本轮反馈 #3/#7）：多灯卫生 + 对象归属路由（任何通道都在）----
    'def _dsh_light_hygiene(apply=False, max_shadow=4):',
    '    import json as _j, bpy as _b',
    '    lights = [o for o in _b.data.objects if o.type == "LIGHT"]',
    '    rows = [{"name": o.name, "type": o.data.type, "energy": round(float(o.data.energy), 3), "shadow": bool(o.data.use_shadow)} for o in lights]',
    '    res = {"lights": len(rows), "shadow_casters_before": sum(1 for r in rows if r["shadow"]), "by_type": {}, "max_shadow": int(max_shadow)}',
    '    for r in rows:',
    '        res["by_type"][r["type"]] = res["by_type"].get(r["type"], 0) + 1',
    '    pool = None',
    '    try:',
    '        pool = str(_b.context.scene.eevee.shadow_pool_size)',
    '    except Exception:',
    '        pass',
    '    res["shadow_pool_size"] = pool',
    '    if apply:',
    '        keep = 0',
    '        for o in sorted(lights, key=lambda x: -float(x.data.energy)):',
    '            if o.data.type in {"POINT", "SPOT"}:',
    '                if keep < int(max_shadow):',
    '                    keep += 1',
    '                else:',
    '                    o.data.use_shadow = False',
    '        try:',
    '            _b.context.scene.eevee.shadow_pool_size = "2048"',
    '        except Exception:',
    '            pass',
    '        res["shadow_casters_after"] = sum(1 for o in lights if o.data.use_shadow)',
    '        res["shadow_pool_size"] = getattr(_b.context.scene.eevee, "shadow_pool_size", pool)',
    '    res["hint"] = "EEVEE 阴影池上限 2048 MB（枚举，写 4096 无效）。亮灯多的场景请 apply=True：只保留能量最高的 max_shadow 盏点/聚光灯投影，其余 use_shadow=False。"',
    '    print("LIGHT_HYGIENE " + _j.dumps(res, ensure_ascii=False))',
    '    return res',
    'K.light_hygiene = _dsh_light_hygiene',
    'def _dsh_route_collections(rules=None, apply=True):',
    '    import json as _j, bpy as _b',
    '    DEFAULT = [("LGT-", "COL_Lights"), ("LIGHT-", "COL_Lights"), ("CAM-", "COL_Camera"),',
    '               ("GEO-VFX-", "COL_VFX"), ("GEO-CITY-", "COL_City"), ("GEO-GZ-", "COL_Godzilla")]',
    '    rules = rules or DEFAULT',
    '    moved = []',
    '    for ob in list(_b.data.objects):',
    '        for pref, cname in rules:',
    '            if ob.name.startswith(pref):',
    '                coll = _b.data.collections.get(cname) or _b.data.collections.new(cname)',
    '                if coll.name not in [c.name for c in ob.users_collection]:',
    '                    for c in list(ob.users_collection):',
    '                        c.objects.unlink(ob)',
    '                    coll.objects.link(ob)',
    '                    moved.append({"object": ob.name, "collection": coll.name})',
    '                break',
    '    res = {"moved": moved, "count": len(moved), "rules": [list(r) for r in rules]}',
    '    print("ROUTE_COLLECTIONS " + _j.dumps(res, ensure_ascii=False))',
    '    return res',
    'K.route_collections = _dsh_route_collections',
    'Vector = mathutils.Vector',
  ]
}

function kernelRuntime(runtimeDir: string, envSettings: EnvSettings, winTmp: string): string[] {
  return [
    // ---- 包根入 sys.path：K.api(...) / import dsh_blender_runtime.* 的前提 ----
    // 路径辅助已是真实模块（blender/python/dsh_blender_runtime/_paths_live.py），不再拼 135 行宿主源码。
    // Blender 进程看到的形态（Windows 盘符 / UNC）就是 sys.path 上要放的那一条。
    'if ' + JSON.stringify(runtimeDir) + ' not in _sys.path:',
    '    _sys.path.insert(0, ' + JSON.stringify(runtimeDir) + ')',
    'from dsh_blender_runtime import _paths_live',
    // 无会话（无头 / worker）时用启动方写入的同一份事实；有会话时 install() 优先会话记录。
    '_paths_live.install(K, env=' + JSON.stringify(envSettings) + ',',
    '                    out_dir=' +
      JSON.stringify(winTmp) +
      ', runtime_dir=' +
      JSON.stringify(runtimeDir) +
      ')',
    'DSH_OUT = K.out_dir',
    'DSH_WIN = K.win_path',
    'DSH_WSL = K.wsl_path',
    // ---- 共享内核 kit：普通 import（sys.modules 命中，重复执行不再是成本）----
    'if getattr(K, "dsh_kit", None) is None:',
    '    import importlib as _dsh_il',
    '    _dsh_il.import_module("dsh_blender_runtime.kernel.kit")',
    // ---- 模块地址访问器 ----
    'def _dsh_api_index(_K=K):',
    '    """读 blender/python/dsh_blender_runtime/modules.json（地址表 + nonAddresses），只读一次并缓存在 K 上。"""',
    '    idx = getattr(_K, "_dsh_api_index", None)',
    '    if idx is not None:',
    '        return idx',
    '    import json as _j, os as _os',
    '    root = getattr(_K, "runtime_dir", None)',
    '    if not root:',
    '        raise RuntimeError("K.runtime_dir 未注入：无法定位 blender/python/dsh_blender_runtime/modules.json；重连或重启 Blender 后再试")',
    '    path = _os.path.join(root, "dsh_blender_runtime", "modules.json")',
    '    try:',
    '        with open(path, "r", encoding="utf-8") as f:',
    '            man = _j.load(f)',
    '    except OSError as e:',
    '        raise RuntimeError("读不到模块地址表 %s：%s（确认 <plugin>/blender/python/dsh_blender_runtime 完整）" % (path, e))',
    '    mods = dict(man.get("modules") or {})',
    '    idx = (mods, tuple(man.get("nonAddresses") or ()), path)',
    '    _K._dsh_api_index = idx',
    '    return idx',
    'def _dsh_kernel_api(addr, _K=K):',
    '    """K.api("<domain>.<module>") → 该模块的模块级 API（import dsh_blender_runtime.<d>.<m> 后取 API）。"""',
    '    import importlib as _il',
    '    s = str(addr or "").strip()',
    '    if s.count(".") != 1 or not s.split(".")[0] or not s.split(".")[1]:',
    '        raise ValueError("模块地址要写成 \\"<domain>.<module>\\"（例：\\"render.qc\\"），收到 %r" % (addr,))',
    '    domain, name = s.split(".")',
    '    mods, non, path = _dsh_api_index()',
    '    if name.endswith("_impl"):',
    '        raise AttributeError("%r 是实现包，不是模块地址：用它的公开名 %r（%s）" % (s, domain + "." + name[:-5], path))',
    '    if mods.get(name) != domain:',
    '        raise AttributeError("未知模块地址 %r；可用地址：%s（%s）" % (s, ", ".join(sorted("%s.%s" % (d, n) for n, d in mods.items())), path))',
    '    if name in non:',
    '        raise AttributeError("%r 在 nonAddresses 里：它是装载器/守护模块，没有模块级 API（%s）" % (s, path))',
    '    mod = _il.import_module("dsh_blender_runtime.%s.%s" % (domain, name))',
    '    api = getattr(mod, "API", None)',
    '    if api is None:',
    '        raise AttributeError("模块 dsh_blender_runtime.%s.%s 没有导出 API（应有一行模块级 API = ...；%s）" % (domain, name, path))',
    '    return api',
    'K.api = _dsh_kernel_api',
  ]
}

/** act 包装：异常也回传 partial stdout/stderr/traceback（v0.7.0） */
export const ACT_WRAPPER = (src: string): string =>
  [
    'import io as _dsh_io, contextlib as _dsh_ctx, traceback as _dsh_tb, json as _dsh_json',
    '_dsh_src = _dsh_json.loads(' + JSON.stringify(JSON.stringify(src)) + ')',
    '_dsh_o = _dsh_io.StringIO(); _dsh_e = _dsh_io.StringIO()',
    'def _dsh_epoch():',
    '    import bpy as _b',
    '    try:',
    '        h = 0',
    '        for _o in _b.data.objects:',
    '            for _c in _o.name:',
    '                h = (h * 131 + ord(_c)) & 4294967295',
    '            if _o.type == "MESH" and getattr(_o, "data", None) is not None:',
    '                h = (h * 131 + len(_o.data.vertices)) & 4294967295',
    '        return {"objects": len(_b.data.objects), "meshes": len(_b.data.meshes),',
    '                "materials": len(_b.data.materials), "nameHash": h}',
    '    except Exception as _e:',
    '        return {"error": str(_e)[:60]}',
    'def _dsh_epoch_json():',
    '    import json as _j',
    '    return _j.dumps(_dsh_epoch(), ensure_ascii=False)',
    'try:',
    '    with _dsh_ctx.redirect_stdout(_dsh_o), _dsh_ctx.redirect_stderr(_dsh_e):',
    '        exec(compile(_dsh_src, "<blender_py>", "exec"), globals())',
    'except BaseException as _dsh_exc:',
    '    print("DSH_ACT_ERR " + _dsh_json.dumps({"error": "%s: %s" % (type(_dsh_exc).__name__, _dsh_exc), "traceback": _dsh_tb.format_exc()[-6000:], "stdout": _dsh_o.getvalue()[-16000:], "stderr": _dsh_e.getvalue()[-8000:], "epoch": _dsh_epoch()}, ensure_ascii=False))',
    'else:',
    '    print("DSH_ACT_OK " + _dsh_json.dumps({"stdout": _dsh_o.getvalue()[-16000:], "stderr": _dsh_e.getvalue()[-8000:], "epoch": _dsh_epoch()}, ensure_ascii=False))',
  ].join('\n')
