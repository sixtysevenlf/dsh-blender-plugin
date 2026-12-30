# -*- coding: utf-8 -*-
"""Session facts owned by the kernel.

The add-on is the only writer of session settings.  Runtime code reads the
recorded facts through one immutable object instead of a bag of ``K.dsh_*``
attributes.  ``K.args`` stays separate: it is the launch argument list, not a
session fact.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, replace
from typing import Mapping, Optional



@dataclass(frozen=True)
class SessionFacts:
    dsh_env: Mapping[str, str]
    dsh_distro: str
    env: Mapping[str, str]
    run_id: Optional[str]
    session: Optional[str]
    outdir_env: Optional[str]
    os: str
    distro: str
    home: str
    assets_root: str
    engine: Mapping[str, object]
    capture: Mapping[str, object]
    diagnostics: Mapping[str, object]
    features: frozenset[str]
    runtime: Mapping[str, object]


def _blank() -> SessionFacts:
    return SessionFacts(
        dsh_env={}, dsh_distro="", env={}, run_id=None, session=None,
        outdir_env=None, os="windows", distro="Ubuntu", home="",
        assets_root="", engine={}, capture={}, diagnostics={}, features=frozenset(), runtime={},
    )


_RECORDS = {key: {} for key in ("env", "assets", "engine", "capture", "diagnostics", "features", "runtime")}
_CURRENT = _blank()


def current() -> SessionFacts:
    """The process facts applied by the add-on handshake, or headless defaults."""
    return _CURRENT


def reset() -> SessionFacts:
    """Test hook: forget handshake facts without scanning the environment."""
    global _CURRENT, _RECORDS
    _RECORDS = {key: {} for key in _RECORDS}
    _CURRENT = _blank()
    return _CURRENT


def apply_session(**blocks) -> SessionFacts:
    """Apply one handshake/update block; None means "not supplied, keep the old value"."""
    global _CURRENT
    for key, value in blocks.items():
        if value is not None:
            _RECORDS[key] = value
    source = dict(os.environ)
    source.update(_RECORDS.get("env") or {})
    _CURRENT = from_environment(source)
    return _CURRENT


def from_environment(env: Optional[Mapping[str, str]] = None) -> SessionFacts:
    source = os.environ if env is None else env
    env_record = dict(_RECORDS.get("env") or {})
    os_name = str(source.get("DSH_HOST_OS") or env_record.get("os") or "windows")
    distro = str(source.get("DSH_DISTRO") or env_record.get("distro") or "Ubuntu")
    home = str(source.get("DSH_HOME") or env_record.get("home") or "")
    assets_record = _RECORDS.get("assets") or {}
    if isinstance(assets_record, dict) and "root" in assets_record:
        assets_root = str(assets_record.get("root") or "")
    else:
        assets_root = str(source.get("DSH_ASSET_ROOT") or "")
    return SessionFacts(
        dsh_env={str(k): str(v) for k, v in source.items() if str(k).startswith("DSH_")},
        dsh_distro=distro,
        env=source,
        run_id=source.get("DSH_RUN_ID"),
        session=source.get("DSH_SESSION"),
        outdir_env=source.get("DSH_OUTDIR"),
        os=os_name,
        distro=distro,
        home=home,
        assets_root=assets_root,
        engine=dict(_RECORDS.get("engine") or {}),
        capture=dict(_RECORDS.get("capture") or {}),
        diagnostics=dict(_RECORDS.get("diagnostics") or {}),
        features=frozenset(_RECORDS.get("features") or ()),
        runtime=dict(_RECORDS.get("runtime") or {}),
    )


def _install_source(env):
    if env is None:
        return os.environ
    source = dict(env)
    if not str(source.get("DSH_ASSET_ROOT") or ""):
        process_root = str(os.environ.get("DSH_ASSET_ROOT") or "")
        if process_root:
            source["DSH_ASSET_ROOT"] = process_root
    return source


def install(K, env=None):
    """Attach the immutable facts and the unchanged ``K.args`` list."""
    global _CURRENT
    source = _install_source(env)
    _CURRENT = from_environment(source)
    K.facts = _CURRENT
    try:
        K.args = json.loads(source.get("DSH_ARGS") or "[]")
    except Exception:
        K.args = []
    return K.facts


def apply(K, **changes):
    """Apply a partial facts block without deleting unrelated keys."""
    global _CURRENT
    if getattr(K, "facts", None) is None:
        install(K)
    K.facts = replace(K.facts, **changes)
    _CURRENT = K.facts
    return K.facts
