# -*- coding: utf-8 -*-
"""Local asset library public module (workflow.asset)."""
from __future__ import annotations

from dsh_blender_runtime.kernel.kit import api as _api_factory
from .api import dispatch, get, import_asset, list, save, selftest

__version__ = "0.1.19"

# The implementation submodule shares the ``api`` name with the declaration
# factory; bind the factory last so the literal ``API = api({...})`` below is
# the kernel factory call while relative ``from .api import ...`` still works.
api = _api_factory

API = api({
    "version": __version__,
    "dispatch": dispatch,
    "save": save,
    "list": list,
    "get": get,
    "import": import_asset,
    "selftest": selftest,
})
