# -*- coding: utf-8 -*-
"""离线逃生口—— 后端挂了也能用插件能力（官方化，替代手搓 15 行）。

现场：后端一挂，headless/job/do 全废；用户只能在 blender.exe -b 里手搓 dsh_rt_kernel 模块、
再用 dsh_runtime.assembly.vehicle + dsh_runtime.core.audit 才恢复能力。这个文件就是那 15 行的官方版。

两种用法（都不需要后端、不需要 KERNEL_BOOTSTRAP）：

    # ① 直接在 Blender 里跑（GUI 或 -b 都行）
    blender -b --factory-startup --python py/dsh_runtime/core/offline_bootstrap.py -- vehicle audit qc

    # ② 在自己的脚本里
    import offline_bootstrap as ob
    ns = ob.boot(["vehicle", "audit", "qc"])      # 建内核 + 注入 kit + 按名加载模块
    veh = ns["kapi"]("vehicle")                    # → 模块 API（dict，可直接调用）
    print(veh("spec", {"type": "sports"}))

约定：模块地址（<domain>.<module>，如 "assembly.vehicle"）与在线 preload 同一套语义；
      boot 先把包根（<插件>/py）插进 sys.path，再按 modules.json 正常 import ——
      模块级 `API` 由 `K.api(addr)` 取，与在线路径**同一个契约**（3.1 起没有 K.dsh_<name>_api）。
"""

#: 模块版本（改代码必须 bump；config/py-versions.json 由 scripts/gen-py-versions.mjs 维护）
__version__ = "1.0.0"

import importlib
import json
import os
import sys
import types

# 领域包布局（与 py/dsh_runtime/<domain>/ 一致）
_DOMAINS = ("core", "geometry", "assembly", "render", "export", "animation")


def _find_rt():
    """定位包内 core 目录：脚本所在目录优先，其次 DSH_BLENDER_RUNTIME。

    返回值是**含 kit.py 的目录**：常规是 <插件>/py/dsh_runtime/core。
    env 与 runtime_dir= 都可以传包根（<插件>/py），两种情况 _kit_file 都认。
    """
    here = os.path.dirname(os.path.abspath(__file__))
    env = os.environ.get("DSH_BLENDER_RUNTIME")
    pkg = os.path.dirname(os.path.dirname(here))       # <插件>/py
    cands = [here,
             os.path.join(pkg, "dsh_runtime", "core"),
             env]
    for c in cands:
        if c and _kit_file(c):
            return c
    raise RuntimeError("定位不到 dsh_runtime（kit.py 不在：%s）—— 设 DSH_BLENDER_RUNTIME=<插件>/py 或传 runtime_dir=" % cands)


def _kit_file(rt):
    """rt 下的 kit.py：rt 可以是包根（<插件>/py）或 core 目录本身。"""
    for p in (os.path.join(rt, "kit.py"), os.path.join(rt, "dsh_runtime", "core", "kit.py")):
        if os.path.isfile(p):
            return p
    return None


def _package_root(rt):
    """含 dsh_runtime/ 的目录（用于 K.runtime_dir，让 kit.find_runtime_file 找到领域包）。"""
    if os.path.basename(rt) == "core" and os.path.basename(os.path.dirname(rt)) == "dsh_runtime":
        return os.path.dirname(os.path.dirname(rt))
    return rt


def _manifest_file(rt):
    """py/dsh_runtime/modules.json 是模块名→真实文件的唯一清单。"""
    root = _package_root(rt)
    for p in (os.path.join(root, "dsh_runtime", "modules.json"), os.path.join(root, "modules.json")):
        if os.path.isfile(p):
            return p
    return None


def _load_packages(rt):
    """modules.json 的 packages：以包形态落盘的模块名；缺失时按单文件处理。"""
    path = _manifest_file(rt)
    if path is None:
        return []
    try:
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
    except (OSError, ValueError):
        return []
    names = raw.get("packages") if isinstance(raw, dict) else None
    return [str(n) for n in names] if isinstance(names, list) else []


def _load_manifest(rt):
    """读模块清单；没有清单或清单损坏时返回 None（现在不再回退扁平目录扫描）。"""
    path = _manifest_file(rt)
    if path is None:
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
    except (OSError, ValueError):
        return None
    modules = raw.get("modules") if isinstance(raw, dict) else None
    if not isinstance(modules, dict) or not modules:
        return None
    return {str(k): str(v) for k, v in modules.items()}


def _module_dirs(rt):
    """领域包目录列表（现在只用于错误信息；模块解析以 modules.json 为准）。"""
    root = _package_root(rt)
    return [os.path.join(root, "dsh_runtime", d) for d in _DOMAINS]


def _find_module(name, rt):
    """按模块名找入口：单文件 `<name>.py` 或包 `<name>/__init__.py`，只查 modules.json。

    清单把模块名映射到领域名（core/geometry/...）；未登记、领域非法或文件缺失都返回
    None，由调用方报出带模块目录的可读错误。
    """
    n = str(name or "").strip()
    if not n or any(ch not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_" for ch in n):
        return None
    manifest = _load_manifest(rt)
    if manifest is None or n not in manifest:
        return None
    domain = manifest[n]
    if domain not in _DOMAINS:
        return None
    base = os.path.join(_package_root(rt), "dsh_runtime", domain)
    if n in _load_packages(rt):
        packaged = os.path.join(base, n, "__init__.py")
        return packaged if os.path.isfile(packaged) else None
    declared = os.path.join(base, n + ".py")
    return declared if os.path.isfile(declared) else None


RT = _find_rt()


def _exec(path, ns, label):
    if not os.path.exists(path):
        raise RuntimeError("找不到模块文件：%s（%s）" % (path, label))
    src = open(path, encoding="utf-8").read()
    exec(compile(src, path, "exec"), ns)


def _load_modules(rt):
    """modules.json 的 {模块名: 领域}；缺失/损坏返回 None（调用方报可读错误）。"""
    return _load_manifest(rt)


def _non_addresses(rt):
    path = _manifest_file(rt)
    if path is None:
        return set()
    try:
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
    except (OSError, ValueError):
        return set()
    names = raw.get("nonAddresses") if isinstance(raw, dict) else None
    return {str(n) for n in names} if isinstance(names, list) else set()


def _resolve_address(name, rt):
    """短名（"vehicle"）或地址（"assembly.vehicle"）→ 地址；未登记返回 None。"""
    modules = _load_modules(rt) or {}
    non = _non_addresses(rt)
    raw = str(name or "").strip()
    if not raw:
        return None
    if "." in raw:
        domain, _, mod = raw.partition(".")
        return raw if modules.get(mod) == domain and mod not in non else None
    if raw in non:
        return None
    domain = modules.get(raw)
    return domain + "." + raw if domain else None


def _install_api(K):
    """给内核挂 K.api(addr)：按 modules.json 校验地址并返回模块级 API（与 TS bootstrap 同口径）。"""
    if getattr(K, "api", None) is not None:
        return K.api

    def _api(addr, _K=K):
        modules = _load_modules(rt_for_kernel(_K)) or {}
        non = _non_addresses(rt_for_kernel(_K))
        text = str(addr or "").strip()
        domain, _, mod = text.partition(".")
        if not domain or not mod or "." in mod:
            raise ValueError('模块地址要写成 "<domain>.<module>"（例："render.qc"），收到 %r' % (addr,))
        if mod.endswith("_impl"):
            raise AttributeError("%r 是实现包，不是模块地址；用 <domain>.<module> 的公开模块" % (text,))
        if modules.get(mod) != domain:
            available = sorted("%s.%s" % (modules[m], m) for m in modules)
            raise AttributeError("未知模块地址 %r；可用地址：%s"
                                 % (text, ", ".join(available) or "（清单为空）"))
        if mod in non:
            raise AttributeError("%r 在 nonAddresses 里：它是装载器/守护模块，没有模块级 API" % (text,))
        module = importlib.import_module("dsh_runtime." + text)
        api = getattr(module, "API", None)
        if api is None:
            raise AttributeError("模块 dsh_runtime.%s 没有导出 API" % (text,))
        return api

    K.api = _api
    return _api


def rt_for_kernel(K):
    """K.runtime_dir 存的是包根（<插件>/py）；_load_modules 认包根或 core 目录。"""
    return getattr(K, "runtime_dir", None) or RT


def _install_migration_getattr(K):
    """读旧属性（3.1 已删）时给可执行指引，而不是裸 AttributeError。

    只接管 `dsh_*_api` 与 `dsh_render_guard` / `dsh_measure`；其余属性保持 Python 原生行为。
    """
    if hasattr(K, "__getattr__"):
        return K

    def _kernel_getattr(name, _K=K):
        if name in ("dsh_render_guard", "dsh_measure") or (name.startswith("dsh_") and name.endswith("_api")):
            raise AttributeError(
                "内核里没有 %s —— 3.1 起模块 API 走 K.api(\"<domain>.<module>\")。"
                "地址表见 py/dsh_runtime/modules.json；迁移说明见 MIGRATIONS.md。" % (name,))
        raise AttributeError(name)

    K.__getattr__ = _kernel_getattr
    return K


def boot(modules=(), runtime_dir=None):
    """建内核 → 注入 kit → 把包根放上 sys.path → 按地址 import 模块。

    modules 里可以写地址（"assembly.vehicle"）或短名（"vehicle"），都会按
    modules.json 校验；runtime_dir 可传包根（<插件>/py）或 core 目录本身。
    返回命名空间（含 K、api 与每个模块的公开名）。
    """
    rt = runtime_dir or RT
    root = _package_root(rt)
    K = sys.modules.get("dsh_rt_kernel")
    if K is None:
        K = types.ModuleType("dsh_rt_kernel")
        sys.modules["dsh_rt_kernel"] = K
    _install_migration_getattr(K)
    setattr(K, "runtime_dir", root)
    if root not in sys.path:
        sys.path.insert(0, root)
    if getattr(K, "dsh_kit", None) is None:
        importlib.import_module("dsh_runtime.core.kit")
    _install_api(K)
    ns: dict[str, object] = {"K": K, "api": K.api}
    for name in modules:
        addr = _resolve_address(name, rt)
        if addr is None:
            raise RuntimeError("找不到模块 %r（可用地址：%s）—— 检查模块名或 runtime_dir=%r"
                               % (name, ", ".join(sorted((_load_modules(rt) or {}).values())) or "（清单为空）", rt))
        module = importlib.import_module("dsh_runtime." + addr)
        ns[addr] = module
        for key, value in vars(module).items():
            if not key.startswith("_"):
                ns.setdefault(key, value)
        ns["".join(part.title() for part in addr.split("."))] = getattr(module, "API", None)
    ns["K"] = K

    def kapi(name):
        addr = _resolve_address(name, rt)
        if addr is None:
            raise RuntimeError("模块 %r 不在 modules.json 里（用 boot([...]) 带上它）" % (name,))
        return K.api(addr)

    ns["kapi"] = kapi
    return ns


def _main(argv):
    # 只把"纯模块名/地址"当模块（runner 可能把脚本自身路径塞进 argv）
    names = [a for a in argv if not a.startswith("-") and "/" not in a and "\\" not in a and not a.endswith(".py")]
    ns = boot(names)
    loaded = sorted(k for k in ns if "." in k and not k.startswith("_"))
    print("OFFLINE_BOOTSTRAP ok · 已加载：" + (", ".join(loaded) or "（只有 kit）"))


if __name__ == "__main__":
    _main(sys.argv[1:])
