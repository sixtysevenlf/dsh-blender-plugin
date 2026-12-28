# -*- coding: utf-8 -*-
"""Approved assessment policy loader: always load the pinned rule pack, no overrides."""

from __future__ import annotations

from .delivery_policy import DeliveryPolicy, load_policy_pack
from .rulepacks import RulePack

__all__ = ["load_assessment_policy"]


def load_assessment_policy() -> tuple[RulePack, DeliveryPolicy]:
    """Load the approved pack through the existing pinned loader; never accept a caller path."""
    pack = load_policy_pack()
    return pack, DeliveryPolicy.from_rulepack(pack)
