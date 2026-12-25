# -*- coding: utf-8 -*-
"""Controlled task-adapter package: base contracts, registry and built-ins.

Concrete task adapters are added by their own modules and register code-constant
Adapters into the default registry. A manifest only references id/version.
"""
from __future__ import annotations

from .base import (
    ADAPTER_ID_RE,
    EXECUTION_KEYS,
    AdapterSpec,
    ParamSpec,
    execution_block,
    input_invalid,
    output_too_large,
    resolve_params,
    unconfigured,
    unsupported,
)
from .registry import (
    AdapterRegistry,
    default_registry,
    get_adapter,
    register_adapter,
    register_builtin_adapters,
    resolve_manifest,
    resolve_request,
)

register_builtin_adapters()

__all__ = (
    "ADAPTER_ID_RE",
    "EXECUTION_KEYS",
    "AdapterRegistry",
    "AdapterSpec",
    "ParamSpec",
    "default_registry",
    "execution_block",
    "get_adapter",
    "input_invalid",
    "output_too_large",
    "register_adapter",
    "register_builtin_adapters",
    "resolve_manifest",
    "resolve_params",
    "resolve_request",
    "unconfigured",
    "unsupported",
)
