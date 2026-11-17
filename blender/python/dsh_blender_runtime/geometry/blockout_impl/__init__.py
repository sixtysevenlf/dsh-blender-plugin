# -*- coding: utf-8 -*-
"""Implementation package for ``geometry/blockout``.

The public surface is re-exported by ``geometry/blockout/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("geometry.blockout")``
returns the table from ``blockout_impl.api``, and ``K.api("geometry.blockout_impl")`` is rejected.
"""
