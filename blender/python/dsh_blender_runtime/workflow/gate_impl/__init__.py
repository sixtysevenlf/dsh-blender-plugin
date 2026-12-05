# -*- coding: utf-8 -*-
"""Implementation package for ``core/gate``.

The public surface is re-exported by ``core/gate/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("workflow.gate")``
returns the table from ``gate_impl.api``, and ``K.api("workflow.gate_impl")`` is rejected.
"""
