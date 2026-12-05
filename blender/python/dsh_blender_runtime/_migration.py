# -*- coding: utf-8 -*-
"""3.1 迁移提示：旧属性不再存在，抛出的错误要能教 agent 新写法。

内核启动只做一次 ``install(K)``：给 ``dsh_rt_kernel`` 装上 ``__getattr__``，让
``K.dsh_qc_api`` / ``K.dsh_render_guard`` / ``K.dsh_measure`` / ``K.dsh_kit`` 之类
旧属性抛一个**继承 AttributeError** 的迁移错误（``hasattr`` 仍然返回 False，
``not hasattr(...)`` 才能当断言用），消息里给 ``K.api("<domain>.<module>")``、
地址表和 ``MIGRATIONS.md``。

为什么不用裸 ``AttributeError``：实测有 agent 在 preload 那一步卡过一轮，只看到
"module has no attribute" 时不知道新写法。为什么继承 ``AttributeError``：PEP 562
的 ``__getattr__`` 若抛别的类型，``getattr(obj, name, default)`` 就不再回退到默认值，
所有 ``getattr(K, "dsh_x_api", None)`` 会直接炸——3.1 之前那段兼容读取到处都是。
"""

#: 3.1 删掉的属性（``dsh_*_api`` 由前缀规则覆盖）。
REMOVED_ATTRS = ("dsh_render_guard", "dsh_measure", "dsh_kit")


class DshMigratedApi(AttributeError):
    """旧属性已退役。继承 AttributeError，保持 getattr/hasattr 语义。"""


def message(name):
    return (
        "K.%s 已在 3.1 移除：模块 API 改成模块级 API + 访问器。"
        '改用 K.api("<domain>.<module>")，地址见 blender/python/dsh_blender_runtime/generated/registry.py；'
        '例如 K.api("render.qc")["dispatch"](op, args_json)。旧脚本迁移见 MIGRATIONS.md。' % name
    )


def is_removed(name):
    return (name.startswith("dsh_") and name.endswith("_api")) or name in REMOVED_ATTRS


def make_getattr(K):
    def _dsh_kernel_getattr(_name, _K=K):
        if is_removed(_name):
            raise DshMigratedApi(message(_name))
        raise AttributeError(_name)

    return _dsh_kernel_getattr


def install(K):
    """装到内核模块上；重复调用幂等（后装覆盖先装）。"""
    if K is None:
        raise TypeError("install(K) 需要 dsh_rt_kernel 模块对象")
    K.__getattr__ = make_getattr(K)
    return K
