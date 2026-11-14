# -*- coding: utf-8 -*-
"""Implementation package for ``geometry/surface``.

The public surface is re-exported by ``geometry/surface/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("geometry.surface")``
returns the table from ``surface_impl.api``, and ``K.api("geometry.surface_impl")`` is rejected.
"""
