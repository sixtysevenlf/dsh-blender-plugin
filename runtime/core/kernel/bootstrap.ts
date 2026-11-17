// Blender 持久内核启动脚本
import { ENV_SETTINGS, PY_ROOT, WIN_TMP } from '../../paths.js'
import { blenderPath } from '../../config.js'

/**
 * 内核注入脚本。
 *
 * 3.1 起 Python 侧只有一种装载方式：包根（`<plugin>/py`）在 `sys.path` 上，
 * `K.api("<domain>.<module>")` 按 `blender/python/dsh_blender_runtime/modules.json` 的地址 import 模块并取
 * 模块级 `API`。不再有 `K.dsh_<name>_api`、`preloadChunk`、按需 exec 源码那一套。
 */
export const KERNEL_BOOTSTRAP = [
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
  // ---- 包根入 sys.path：K.api(...) / import dsh_blender_runtime.* 的前提 ----
  // 路径辅助已是真实模块（blender/python/dsh_blender_runtime/_paths_live.py），不再拼 135 行宿主源码。
  // Blender 进程看到的形态（Windows 盘符 / UNC）就是 sys.path 上要放的那一条。
  'if ' + JSON.stringify(blenderPath(PY_ROOT)) + ' not in _sys.path:',
  '    _sys.path.insert(0, ' + JSON.stringify(blenderPath(PY_ROOT)) + ')',
  'from dsh_blender_runtime import _paths_live',
  // 无会话（无头 / worker）时用启动方写入的同一份事实；有会话时 install() 优先会话记录。
  '_paths_live.install(K, env=' + JSON.stringify(ENV_SETTINGS) + ',',
  '                    out_dir=' +
    JSON.stringify(WIN_TMP) +
    ', runtime_dir=' +
    JSON.stringify(blenderPath(PY_ROOT)) +
    ')',
  'DSH_OUT = K.out_dir',
  'DSH_WIN = K.win_path',
  'DSH_WSL = K.wsl_path',
  // ---- 共享内核 kit：普通 import（sys.modules 命中，重复执行不再是成本）----
  'if getattr(K, "dsh_kit", None) is None:',
  '    import importlib as _dsh_il',
  '    _dsh_il.import_module("dsh_blender_runtime.core.kit")',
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
].join('\n')
