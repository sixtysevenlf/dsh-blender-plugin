# -*- coding: utf-8 -*-
"""Path helpers exposed as ``K.paths``.

This module is the 4.1 seam: the implementation still delegates to the live
module until 4.2 migrates call sites, but every attribute is reachable from one
object instead of being copied onto ``K``.
"""
from __future__ import annotations

import os

from dsh_blender_runtime import _paths_live as _live


class Paths:
    def __init__(self, env=None, out_dir=None, runtime_dir=None):
        self.env = _live.normalize_env(env)
        self.out_dir = out_dir if out_dir is not None else ""
        self.runtime_dir = runtime_dir if runtime_dir is not None else ""
        self.workdir = self.out_dir

    def _call(self, fn, *args, **kwargs):
        previous = dict(_live._ENV)
        _live.configure(self.env)
        try:
            return fn(*args, **kwargs)
        finally:
            _live.configure(previous)

    def win_path(self, p):
        return self._call(_live.win_path, p)

    def wsl_path(self, p):
        return self._call(_live.wsl_path, p)

    def blend_path(self, p):
        return self._call(_live.blend_path, p)

    def slashes(self, p):
        return self._call(_live.slashes, p)

    def run(self, path, reload_modules=True):
        return _live.run(path, reload_modules=reload_modules)

    def stage(self, path, sub="stage"):
        return _live.stage(path, sub=sub)

    def progress(self, name, **extra):
        return _live.stage_emit(name, **extra)

    def reload_modules(self, prefixes=None, root=None):
        return _live.reload_modules(prefixes=prefixes, root=root)

    def reload(self, addr):
        return _live.reload_address(addr)


def install(K, env=None, out_dir=None, runtime_dir=None):
    from dsh_blender_runtime.kernel import facts

    facts.install(K, os.environ)
    K.paths = Paths(env or {}, out_dir=out_dir, runtime_dir=runtime_dir)
    return K.paths
