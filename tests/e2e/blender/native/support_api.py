# -*- coding: utf-8 -*-
"""Kernel API access for native E2E scripts (3.1: K.api("<domain>.<module>")).

Native scripts used to read ``K.dsh_<name>_api``; that attribute family is gone and
reading it raises a migration AttributeError. These helpers keep the scripts honest:
``api_of`` returns None when the module is not loaded (the old ``getattr(..., None)``
shape), ``require`` fails loudly with the address to add to preload.
"""


def api_of(kernel, addr):
    """Module API for ``addr``, or None when the kernel/module is unavailable."""
    if kernel is None:
        return None
    try:
        return kernel.api(addr)
    except Exception:
        return None


def ensure_kernel(addrs):
    """Kernel that can serve every address in ``addrs``; boots the package root standalone."""
    import importlib
    import os
    import sys

    if isinstance(addrs, str):
        addrs = [addrs]
    wanted = list(addrs)
    kernel = sys.modules.get("dsh_rt_kernel")
    if kernel is not None and all(api_of(kernel, addr) is not None for addr in wanted):
        return kernel
    root = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "..", "blender", "python"))
    if root not in sys.path:
        sys.path.insert(0, root)
    boot = importlib.import_module("dsh_blender_runtime.kernel.offline_bootstrap")
    return boot.boot(wanted, runtime_dir=root)["K"]


def require(kernel, addr):
    """Module API for ``addr``; AssertionError naming the address when missing."""
    api = api_of(kernel, addr)
    if api is None:
        raise AssertionError('K.api("%s") 不可用；preload 里要带这个地址' % (addr,))
    return api
