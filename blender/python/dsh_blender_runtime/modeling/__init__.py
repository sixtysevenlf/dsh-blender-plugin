# -*- coding: utf-8 -*-
"""dsh_blender_runtime.modeling — 内部建模域（非公开可寻址域）。

导入本包不加载 bpy、bmesh、numpy 或任何子模块；能力查询只在调用时读取
generated/registry.py 的 MODELING_ACTIONS。
"""
PRIVATE_DOMAIN = "modeling"
__all__ = ["PRIVATE_DOMAIN", "declared_capabilities", "declared_capability_names"]


def _modeling_actions():
    from ..generated import registry

    actions = getattr(registry, "MODELING_ACTIONS", None)
    if not isinstance(actions, dict):
        return {}
    return {
        op: row
        for op, row in actions.items()
        if isinstance(row, dict)
        and row.get("owner") == "P"
        and row.get("tier") == "blender-session"
    }


def declared_capability_names():
    """返回生成的 MODELING_ACTIONS 中已声明的私有 P 动作名（排序元组）。"""
    return tuple(sorted(_modeling_actions()))


def declared_capabilities():
    """返回生成的 MODELING_ACTIONS 中已声明的私有 P 动作副本。"""
    import copy

    return copy.deepcopy(_modeling_actions())
