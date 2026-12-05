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
from dataclasses import dataclass
from typing import Mapping, Optional


@dataclass(frozen=True)
class SessionFacts:
    dsh_env: Mapping[str, str]
    dsh_distro: str
    env: Mapping[str, str]
    run_id: Optional[str]
    session: Optional[str]
    outdir_env: Optional[str]


def from_environment(env: Optional[Mapping[str, str]] = None) -> SessionFacts:
    source = os.environ if env is None else env
    return SessionFacts(
        dsh_env={str(k): str(v) for k, v in source.items() if str(k).startswith("DSH_")},
        dsh_distro=str(source.get("DSH_DISTRO") or "Ubuntu"),
        env=source,
        run_id=source.get("DSH_RUN_ID"),
        session=source.get("DSH_SESSION"),
        outdir_env=source.get("DSH_OUTDIR"),
    )


def install(K, env=None):
    """Attach the immutable facts and the unchanged ``K.args`` list."""
    source = os.environ if env is None else env
    K.facts = from_environment(source)
    try:
        K.args = json.loads(source.get("DSH_ARGS") or "[]")
    except Exception:
        K.args = []
    return K.facts
