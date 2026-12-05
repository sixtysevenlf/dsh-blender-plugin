# -*- coding: utf-8 -*-
"""冷导入时替代 ``K.dsh_kit`` 的占位对象（3.1 的「导入不依赖 host」）。

模块的 API 表是模块级常量，`import` 不该要求先有内核；但历史上每个模块都在
导入时 `if _KIT is None: raise RuntimeError(…)`，于是只有 `render.view` 能冷导入。
这里把「没有内核」变成延迟失败：

* 构造期调用（``Api`` / ``register`` / ``wrap_dispatch`` / ``j``）给出与真 kit 同形
  的结果，模块照常定义 ``API``；
* 运行期调用（``dispatch`` / ``api`` / ``units`` / ``iou`` …）才抛
  :class:`KitMissing`，消息指出地址和缺的能力。

这样裸导入一个模块只会拿到「地址 + API 表」，不会执行 bpy 逻辑，也不会把
「没装 host」误报成模块损坏。
"""
from __future__ import annotations

import json as _json
from typing import Any


class KitMissing(RuntimeError):
    """A runtime helper was called without the shared kernel."""


def _message(addr, what):
    return (
        "%s 需要共享内核 K.dsh_kit 才能执行 %s："
        "裸导入只提供 API 表；请在 Blender 会话（KERNEL_BOOTSTRAP）或 "
        "offline_bootstrap.boot([\"<domain>.<module>\"]) 里运行。"
        % (addr, what)
    )


class _MissingCallable(object):
    """Stands in for any kit helper: raising on call or on attribute use."""

    def __init__(self, addr, name):
        object.__setattr__(self, "_addr", addr)
        object.__setattr__(self, "_name", name)

    def __call__(self, *args, **kwargs):
        raise KitMissing(_message(self._addr, self._name + "()"))

    def __getattr__(self, attr):
        raise KitMissing(_message(self._addr, "%s.%s" % (self._name, attr)))

    def __bool__(self):
        return False


def _dump(obj, **kwargs):
    return _json.dumps(obj, ensure_ascii=False, default=str, **kwargs)


class _ColdApi(dict):
    """A dict with the real Api's ``default_op`` attribute (cold import)."""

    def __init__(self, *args, default_op="help", **kwargs):
        super().__init__(*args, **kwargs)
        self.default_op = str(default_op or "help")


def _api(table=None, *args, **kwargs):
    """Cold stand-in for ``kit.api({...})``: build the same API table without a kernel."""
    if isinstance(table, dict):
        spec = dict(table)
        if "ops" in spec and "dispatch" not in spec and "version" in spec:
            version = spec.pop("version")
            ops = spec.pop("ops", {})
            extra = spec.pop("extra", None)
            default_op = kwargs.pop("default_op", spec.pop("default_op", "help"))
            spec.pop("name", None)
            if spec:
                raise TypeError("api({...}): unknown keys %s" % sorted(spec))
            merged = {"version": version, "dispatch": spec.get("dispatch") or (lambda op, args: None)}
            merged.update(ops or {})
            merged.update(extra or {})
            return _ColdApi(merged, default_op=default_op)
        merged = dict(spec)
        default = kwargs.get("default_op", merged.pop("default_op", "help"))
        return _ColdApi(merged, default_op=default)
    return table if table is not None else {}


def _register(name, version, ops, dispatch=None, extra=None, **_kwargs):
    """``register`` → a plain API table (same keys the real kit produces)."""
    table = {"version": version, "dispatch": dispatch or (lambda op, args: None)}
    table.update(ops or {})
    table.update(extra or {})
    return table


class MissingKit(object):
    """Attribute-compatible stand-in for ``K.dsh_kit``."""

    def __init__(self, addr):
        self._addr = str(addr)

    def __repr__(self) -> str:
        return "<missing kit for %s>" % self._addr

    def __getattr__(self, name: str) -> Any:
        if name == "j":
            return _dump
        if name == "Api":
            return _api
        if name == "register":
            return _register
        if name == "api":
            return _api
        if name == "wrap_dispatch":
            return lambda dispatch, extra=None: dispatch
        return _MissingCallable(self._addr, name)


def or_placeholder(kit: Any, addr: str) -> Any:
    """Real kit when present, else a placeholder (never raises at import)."""
    return kit if kit is not None else MissingKit(addr)
