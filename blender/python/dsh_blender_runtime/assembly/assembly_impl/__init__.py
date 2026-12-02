# -*- coding: utf-8 -*-
"""Implementation package for ``assembly/assembly``.

The public surface is re-exported by ``assembly/assembly/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("assembly.assembly")``
returns the table from ``assembly_impl.dispatch``, and ``K.api("assembly.assembly_impl")`` is rejected.
"""
