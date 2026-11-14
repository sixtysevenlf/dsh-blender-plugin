# -*- coding: utf-8 -*-
"""Implementation package for ``core/audit``.

The public surface is re-exported by ``core/audit/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("core.audit")``
returns the table from ``audit_impl.api``, and ``K.api("core.audit_impl")`` is rejected.
"""
