# -*- coding: utf-8 -*-
"""Implementation package for ``export/deliver``.

The public surface is re-exported by ``export/deliver/__init__.py``; this package keeps only
the submodule layout. There is no ``API`` here on purpose — ``K.api("export.deliver")``
returns the table from ``deliver_impl.api``, and ``K.api("export.deliver_impl")`` is rejected.
"""
