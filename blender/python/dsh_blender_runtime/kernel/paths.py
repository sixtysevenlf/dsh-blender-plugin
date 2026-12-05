# -*- coding: utf-8 -*-
"""Host/Blender path facts, now owned by ``K.paths``.

`K.win_path` / `K.wsl_path` / `K.blend_path` / `K.run` / `K.stage` / `K.progress`
都是这里的函数：旧版把这段 Python 拼进 `KERNEL_BOOTSTRAP`（`runtime/paths.ts`
里的 `PATH_HELPERS`，135 行字符串），现在它是真实模块，宿主只下发事实。

事实来源按优先级：
1. 会话记录 —— add-on 在握手时应用的 `settings.env`（`settings_apply.LAST_ENV`）；
2. 启动方写入 —— 无头 / worker / 作业脚本的头部带上同一份 `{os, distro, home}`；
3. 默认值 —— `windows` + `Ubuntu`（旧版行为）。

`os` 是宿主侧 OS：`windows` / `wsl` / `macos` / `linux`。`wsl` 之外的非 Windows
（`macos` / `linux`）视为原生 POSIX：路径原样返回，不做跨 OS 改写。
"""

from __future__ import annotations

import ntpath
import os
import sys

DEFAULT_ENV = {"os": "windows", "distro": "Ubuntu", "home": ""}
OS_CHOICES = ("windows", "wsl", "macos", "linux")

_ENV = dict(DEFAULT_ENV)
_K = None


class PathsNotInstalled(RuntimeError):
    """调用方在 `install()` 之前用了路径辅助。"""


def env_from_session():
    """add-on 应用过的 `settings.env`；没有会话时返回 None。

    Blender 里 add-on 以 `dsh_blender_bridge` 导入，测试里是
    `blender.addon.dsh_blender_bridge` —— 两种键都认。
    """
    for name, mod in list(sys.modules.items()):
        if name in ("dsh_blender_bridge.settings_apply", "dsh_blender_bridge.session.settings") or name.endswith((".settings_apply", ".session.settings")):
            env = getattr(mod, "LAST_ENV", None)
            if isinstance(env, dict) and env:
                return dict(env)
    return None


def normalize_env(env):
    """把外部事实收敛成可用的 `{os, distro, home}`（未知 OS 按 windows 处理）。"""
    data = dict(DEFAULT_ENV)
    if isinstance(env, dict):
        for key in ("os", "distro", "home"):
            if env.get(key):
                data[key] = str(env[key])
    if data["os"] not in OS_CHOICES:
        data["os"] = "windows"
    return data


def configure(env):
    """测试/调试用：直接设置事实，不依赖 K。"""
    global _ENV
    _ENV = normalize_env(env)
    return dict(_ENV)


def native_posix(env=None):
    return bool((env or _ENV).get("os") in ("macos", "linux"))


def _blender_paths():
    """Path module for Blender-side strings: POSIX host -> os.path, else ntpath."""
    return os.path if native_posix() else ntpath


def _kernel():
    if _K is None:
        raise PathsNotInstalled("路径辅助尚未安装：先调用 _paths_live.install(K)")
    return _K


def slashes(p):
    """macOS / Linux 用正斜杠；只有 Windows 才需要反转。"""
    if native_posix():
        return str(p)
    return str(p).replace("/", chr(92))


def blend_path(p):
    """相对路径 → 相对当前 .blend 的绝对路径（Windows 形式）。"""
    import bpy

    s = str(p).strip()
    fp = bpy.data.filepath
    pathmod = _blender_paths()
    base = pathmod.dirname(slashes(fp)) if fp else ""
    if s.startswith("//"):
        s = s[2:]
    if s.startswith("./"):
        s = s[2:]
    if not s or s == ".":
        return base
    if pathmod.isabs(s) or (len(s) > 1 and s[1] == ":"):
        return slashes(s)
    return slashes(pathmod.join(base, s)) if base else s


def win_path(p):
    """任何路径 → Blender 进程侧可用形式（/mnt/d/x → D:/x；WSL 内部 → UNC；原生 POSIX → 原样）。"""
    if native_posix():
        return blend_path(p)
    s = str(p).strip()
    b = chr(92)
    if len(s) > 1 and s[1] == ":":
        return slashes(s)
    if s.startswith("/mnt/") and len(s) > 6:
        return s[5].upper() + ":" + b + s[7:].replace("/", b)
    if s.startswith(b + b + "wsl"):
        return slashes(s)
    # v0.8.4：正斜杠 UNC（//wsl.localhost/…）在 Blender 里会被当成「相对 .blend」而读不到 → 归一化
    if s.startswith("//wsl") or s.startswith("//WSL"):
        return b + slashes(s[1:])
    if s.startswith("//") or s.startswith("./") or (s and not s.startswith("/")):
        return blend_path(s)
    if s.startswith("/"):
        return b + b + "wsl.localhost" + b + _ENV["distro"] + s.replace("/", b)
    return s


def wsl_path(p):
    """Windows / UNC 路径 → WSL 侧可用形式（D:/x → /mnt/d/x；UNC → /...）；原生 POSIX 原样返回。"""
    if native_posix():
        return blend_path(p)
    s = str(p).strip()
    b = chr(92)
    if len(s) > 1 and s[1] == ":":
        return "/mnt/" + s[0].lower() + "/" + s[2:].replace(b, "/").lstrip("/")
    if s.startswith(b + b + "wsl.localhost" + b):
        parts = s.split(b, 4)
        return "/" + (parts[4].replace(b, "/") if len(parts) > 4 else "")
    if s.startswith("/mnt/"):
        return s
    if s.startswith("//") or s.startswith("./") or (s and not s.startswith("/")):
        return win_path(s)
    return s


def run(path, reload_modules=True):
    """跑一个 .py 文件（WSL / Windows / 相对 .blend 三种路径都收）；可选重载同目录模块。"""
    _kernel()
    p = win_path(path)
    if not os.path.isfile(p):
        alt = wsl_path(p)
        if os.path.isfile(alt):
            p = alt
        else:
            raise FileNotFoundError("找不到脚本: %s（也试过 %s）" % (path, alt))
    if reload_modules:
        import importlib

        d = os.path.dirname(os.path.abspath(p))
        importlib.invalidate_caches()
        if d not in sys.path:
            sys.path.insert(0, d)
        for name, mod in list(sys.modules.items()):
            f = getattr(mod, "__file__", None)
            if f and os.path.dirname(os.path.abspath(f)) == d:
                try:
                    importlib.reload(mod)
                except Exception:
                    pass
    # 与旧版一致：脚本跑在内核命名空间里（K.x 可读写，下一次 execute_code 仍可见）。
    k = _kernel()
    g = vars(k)
    g["K"] = k
    g["__file__"] = p
    with open(p, encoding="utf-8") as fh:
        src = fh.read()
    exec(compile(src, p, "exec"), g)
    return p


def stage(path, sub="stage"):
    """把文件复制到 Blender 一定读得到的本地路径（UNC/中文路径兜底）。"""
    import shutil

    _kernel()

    src = win_path(path)
    info = {"src": src, "staged": src}
    if not os.path.isfile(src):
        info["ok"] = False
        info["reason"] = "源文件不存在"
        return info
    try:
        if src.startswith(chr(92) * 2):
            base = str(getattr(_kernel(), "out_dir", "") or "")
            d = os.path.join(base, str(sub))
            os.makedirs(d, exist_ok=True)
            dst = os.path.join(d, os.path.basename(src))
            shutil.copyfile(src, dst)
            info["staged"] = dst
            info["bytes"] = os.path.getsize(dst)
            info["was_unc"] = True
    except Exception as exc:
        info["ok"] = False
        info["reason"] = str(exc)[:120]
        return info
    info["ok"] = True
    return info


def reload_modules(prefixes=None, root=None):
    """热重载：清掉指定前缀/目录下的用户模块（热会话里普通 import 会命中 sys.modules 旧代码）。"""
    import importlib

    importlib.invalidate_caches()
    pre = [str(p) for p in (prefixes or []) if str(p)]
    root_abs = os.path.abspath(root) if root else None
    purged = []
    for name, mod in list(sys.modules.items()):
        f = getattr(mod, "__file__", None)
        hit = bool(pre) and any(name == p or name.startswith(p + ".") for p in pre)
        if not hit and root_abs and f:
            try:
                hit = os.path.abspath(f).startswith(root_abs)
            except Exception:
                hit = False
        if hit and not name.startswith("bpy"):
            sys.modules.pop(name, None)
            purged.append(name)
    return {"purged": purged, "count": len(purged), "prefixes": pre, "root": root_abs}


def _address_parts(addr):
    text = str(addr or "").strip()
    domain, _, name = text.partition(".")
    if not domain or not name or "." in name:
        raise ValueError('模块地址要写成 "<domain>.<module>"（例："render.qc"），收到 %r' % (addr,))
    if name.endswith("_impl") or domain.endswith("_impl"):
        raise ValueError("%s 是实现包，不是模块地址" % text)
    return domain, name


def _drop_bytecode(*paths):
    """删掉这些模块目录下的 ``__pycache__``。

    ``importlib.invalidate_caches()`` 只清目录列表，不清已写盘的 ``.pyc``；同一秒内
    改源文件再 reload 会命中 mtime+size 相同的旧字节码（开发里的常见路径）。
    """
    import shutil

    for path in paths:
        base = os.path.dirname(os.path.abspath(path))
        for root, dirs, _files in os.walk(base):
            if "__pycache__" in dirs:
                shutil.rmtree(os.path.join(root, "__pycache__"), ignore_errors=True)
                dirs.remove("__pycache__")


def reload_address(addr):
    """``K.reload("<domain>.<module>")``：丢包前缀后重新导入，返回新模块的版本。

    重新导入整条包前缀（``render.qc`` → ``dsh_blender_runtime.render.qc`` +
    ``dsh_blender_runtime.render.qc_impl``），因为包入口 ``from . import …``
    会把实现模块的名字绑进包命名空间；只清入口会拿到旧实现。
    """
    import importlib
    import json

    domain, name = _address_parts(addr)
    prefixes = ("dsh_blender_runtime.%s.%s" % (domain, name), "dsh_blender_runtime.%s.%s_impl" % (domain, name))
    purged = []
    files = []
    for module_name in list(sys.modules):
        if any(module_name == p or module_name.startswith(p + ".") for p in prefixes):
            files.append(getattr(sys.modules[module_name], "__file__", None))
            sys.modules.pop(module_name, None)
            purged.append(module_name)
    _drop_bytecode(*[f for f in files if f])
    importlib.invalidate_caches()
    module = importlib.import_module("dsh_blender_runtime.%s.%s" % (domain, name))
    version = getattr(module, "__version__", None)
    print("DSH_RELOAD " + json.dumps({"addr": str(addr), "purged": purged, "version": version}, ensure_ascii=False))
    return version


def stage_emit(name, **extra):
    """v0.9.3：阶段心跳 —— print("DSH_STAGE {单行 JSON}") 且 flush=True。"""
    import json
    import time

    d = {"name": str(name), "t": round(time.time(), 3), "run": os.environ.get("DSH_RUN_ID")}
    d.update({str(k): v for k, v in extra.items()})
    print("DSH_STAGE " + json.dumps(d, ensure_ascii=False), flush=True)


class Paths:
    """The single object behind ``K.paths``."""

    def __init__(self, K=None, env=None, out_dir=None, runtime_dir=None):
        self._K = K
        self.env = normalize_env(env)
        self.out_dir = out_dir if out_dir is not None else ""
        self.runtime_dir = runtime_dir if runtime_dir is not None else ""
        self.workdir = self.out_dir

    def _call(self, fn, *args, **kwargs):
        previous = dict(_ENV)
        configure(self.env)
        try:
            return fn(*args, **kwargs)
        finally:
            configure(previous)

    def win_path(self, p):
        return self._call(win_path, p)

    def wsl_path(self, p):
        return self._call(wsl_path, p)

    def blend_path(self, p):
        return self._call(blend_path, p)

    def slashes(self, p):
        return self._call(slashes, p)

    def run(self, path, reload_modules=True):
        return self._call(run, path, reload_modules=reload_modules)

    def stage(self, path, sub="stage"):
        return self._call(stage, path, sub=sub)

    def progress(self, name, **extra):
        return self._call(stage_emit, name, **extra)

    def reload_modules(self, prefixes=None, root=None):
        return self._call(reload_modules, prefixes=prefixes, root=root)

    def reload(self, addr):
        return self._call(reload_address, addr)


def install(K, env=None, out_dir=None, runtime_dir=None):
    """Install the path object; the session record wins over launcher facts."""
    global _ENV, _K
    _K = K
    _ENV = normalize_env(env_from_session() or env or {})
    K.paths = Paths(K, _ENV, out_dir=getattr(K, "out_dir", out_dir), runtime_dir=getattr(K, "runtime_dir", runtime_dir))
    return K.paths
