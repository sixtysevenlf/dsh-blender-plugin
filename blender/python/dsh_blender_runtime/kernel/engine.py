# -*- coding: utf-8 -*-
"""渲染引擎标识的唯一解析点（4.x/5.x 的 EEVEE 改名只在这里处理）。

四个调用点（`render/perf.py`、`kernel/worker.py`、`render/view/matrices.py` 与
宿主 `runtime/services/jobs/executors/args.ts` 的 `EEVEE_ENGINE_EXPR`）读同一份规则：
4.2–4.9 的标识是 ``BLENDER_EEVEE_NEXT``，5.0 起改回 ``BLENDER_EEVEE``；写错名字
时 Blender 抛 TypeError，旧代码在 `except` 里吞掉，光追/采样静默丢失。

会话偏好（``settings.engine.default``）只决定「没写 ``engine=`` 时用哪个引擎」，
标识仍由运行中的 Blender 版本解析 —— 偏好是 ``eevee`` 不代表可以写死某个标识。
"""
from __future__ import annotations

__version__ = "1.0.1"

#: 可接受的偏好值；``""`` = 保留场景引擎（不写 ``scene.render.engine``）。
ENGINE_CHOICES = ("", "eevee", "cycles", "workbench")

#: 别名归一到偏好值。
ENGINE_ALIASES = {
    "blender_eevee": "eevee",
    "blender_eevee_next": "eevee",
    "blender_workbench": "workbench",
}


def normalize(value):
    """参数/偏好 → 偏好值；未知值返回 None（调用方负责报错）。"""
    text = str(value or "").strip().lower()
    text = ENGINE_ALIASES.get(text, text)
    return text if text in ENGINE_CHOICES else None


def parse_version(text):
    """``"4.2.23"`` → ``(4, 2, 23)``；解析失败按 ``(0, 0, 0)``，让 canonical 名回退。"""
    parts = []
    for chunk in str(text or "").split("."):
        try:
            parts.append(int(chunk))
        except (TypeError, ValueError):
            break
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts[:3])


def eevee_order(version):
    """``bpy.app.version``（或同形的三元组）→ 先试哪个 EEVEE 标识。"""
    v = tuple(version) if isinstance(version, (tuple, list)) else parse_version(version)
    if (4, 2, 0) <= v < (5, 0, 0):
        return ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE")
    return ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")


def preferred(default=None, session=None):
    """会话偏好（``settings.engine.default``）→ 偏好值，未知/缺省返回 ``""``。

    ``session`` 是 add-on 会话记录（含 ``engine.default``）；``default`` 是宿主
    配置文件的值。优先级：会话 > 配置 > 内置默认（``""`` = 保留场景引擎）。
    """
    for source in (session, default):
        value = source
        if isinstance(source, dict):
            value = source.get("default")
        resolved = normalize(value)
        if resolved:
            return resolved
    return ""


def resolve(value=None, default=None, session=None):
    """``engine=`` 参数（可空）→ 最终偏好值；空参数落到会话/配置默认。"""
    explicit = normalize(value)
    if explicit:
        return explicit
    return preferred(default, session)
