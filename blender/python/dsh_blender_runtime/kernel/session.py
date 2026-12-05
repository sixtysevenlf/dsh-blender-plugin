# -*- coding: utf-8 -*-
"""会话设置的 Python 读取口：add-on 应用过什么，runtime 侧就只读什么。

设置通道只有一个方向（host → add-on → 会话记录），所以 runtime 模块不解析
payload、也不认识 schema：它读 ``dsh_blender_bridge.settings_apply`` 里的
``LAST_<KEY>`` 常量。没有 add-on（headless 任务）时返回空，调用方用内置默认——
这正是「偏好是会话事实，标识由运行中的 Blender 解析」的落点。

为什么按 ``sys.modules`` 扫而不是 import：runtime 包不能依赖扩展包（层级契约
只允许 add-on 依赖 runtime 的公开 API，反过来是运行时查找），而且 headless
进程里根本没有扩展包。
"""
import sys

#: 会话记录里的常量名（add-on 侧 ``settings_apply.LAST_ENV`` 等）。
_ATTR = {
    "env": "LAST_ENV",
    "engine": "LAST_ENGINE",
    "capture": "LAST_CAPTURE",
    "diagnostics": "LAST_DIAGNOSTICS",
    "features": "LAST_FEATURES",
    "runtime": "LAST_RUNTIME",
}


def _owners():
    for name, module in list(sys.modules.items()):
        if module is None:
            continue
        if (
            name in ("dsh_blender_bridge.settings_apply", "dsh_blender_bridge.session.settings")
            or name.endswith(".settings_apply")
            or name.endswith(".session.settings")
        ):
            yield module


def record(key):
    """会话记录（dict）；没有 add-on 或还没应用过返回 ``{}``。

    同一进程里可能同时存在真实扩展包与测试替身（``extension.…settings_apply``
    和 ``dsh_blender_bridge.settings_apply``），所以取「最后一个非空记录」而不是
    第一个命中的模块——空记录不代表会话状态。
    """
    attr = _ATTR.get(key)
    if not attr:
        return {}
    found = {}
    for module in _owners():
        value = getattr(module, attr, None)
        if isinstance(value, dict):
            found = value
    return found


def value(key, name, default=None):
    """``record(key).get(name, default)``，键不存在时给默认。"""
    got = record(key).get(name, default)
    return default if got is None else got


def features():
    """add-on 已协商的能力集合（``settings.features`` 的交集）。"""
    found = frozenset()
    for module in _owners():
        got = getattr(module, "LAST_FEATURES", None)
        if isinstance(got, (list, tuple, set)) and got:
            found = frozenset(str(item) for item in got)
    return found


def has_feature(name):
    return str(name) in features()
