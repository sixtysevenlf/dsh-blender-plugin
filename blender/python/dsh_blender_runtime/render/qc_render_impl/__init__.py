# -*- coding: utf-8 -*-
"""Implementation package for ``render/qc_render``.

The public surface is re-exported by ``render/qc_render/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("render.qc_render")``
returns the table from ``qc_render_impl.dispatch``, and ``K.api("render.qc_render_impl")`` is rejected.
"""
