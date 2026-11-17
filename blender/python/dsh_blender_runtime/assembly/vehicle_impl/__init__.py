# -*- coding: utf-8 -*-
"""Implementation package for ``assembly/vehicle``.

The public surface is re-exported by ``assembly/vehicle/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("assembly.vehicle")``
returns the table from ``vehicle_impl.api``, and ``K.api("assembly.vehicle_impl")`` is rejected.
"""
