# -*- coding: utf-8 -*-
"""Implementation package for ``core/contract``.

The public surface is re-exported by ``core/contract/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("core.contract")``
returns the table from ``contract_impl.api``, and ``K.api("core.contract_impl")`` is rejected.
"""
