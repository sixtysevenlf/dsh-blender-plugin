# -*- coding: utf-8 -*-
"""Implementation package for ``core/motion``.

The public surface is re-exported by ``core/motion/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("animation.motion")``
returns the table from ``motion_impl.api``, and ``K.api("animation.motion_impl")`` is rejected.
"""
