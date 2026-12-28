# -*- coding: utf-8 -*-
"""独立安装态已批准评估策略的固定位置加载器。

只读取包根 lib/modeling/evaluation-policy-v1.json，不读取 cwd、源仓库或网络。
打包策略同时绑定脱敏批准锚、规则包摘要与高风险分类摘要；任一字段、摘要、版本
或批准锚被改写／缺失都失败关闭，且不接受调用方传入的路径、信任开关或授权布尔值。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .coverage import EvaluationValidationError, fail, require_object
from .rulepacks import RulePack, _parse_rulepack
from .types import RulePackVersion, parse_json_strict, require_int, require_sha256, require_str, sha256_json

__all__ = [
    "EvaluationValidationError",
    "PACKAGED_POLICY_RELATIVE_PATH",
    "load_packaged_policy",
]

PACKAGED_POLICY_RELATIVE_PATH = "lib/modeling/evaluation-policy-v1.json"
_APPROVAL_CONFIG_RELATIVE_PATH = "config/modeling-policy-approval-v1.json"
_POLICY_KIND = "dsh-modeling-evaluation-policy"
_APPROVAL_DATE = "2026-12-28"
_SOURCE_TYPE = "developer-explicit-content-acceptance"
_USER_MESSAGE_SHA256 = "4770548093d62b812473ae71e2ed6174f7e844d80bb4d472508ac6a926a2c330"
_PACK_ID = "evaluation-rules"
_PACK_VERSION = "v1"
_PACK_DIGEST = "fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a"
_HIGH_RISK_RULE_VERSION = "high-risk-v1"
_HIGH_RISK_DIGEST = "3c99e22f55777c8f3f2586f157f8ac9ac3f532635eeffd374cdf74caa1223cce"
_CLASSIFICATION_DIGEST = "76790be809adbff35b438dbb488c6a0bbba1586f8c7ec0350117f18c790215d4"
_APPROVAL_ANCHOR_DIGEST = "b74c6d5111587a760c5af279eab40fc570d7b6d4d82ad6390fed4a561f44e8f2"


def _packaged_policy_path() -> Path:
    package_root = Path(__file__).resolve().parents[5]
    candidate = package_root / PACKAGED_POLICY_RELATIVE_PATH
    try:
        resolved = candidate.resolve()
    except OSError:
        fail("invalid-value", "packaged_policy.path", "packaged policy path cannot be resolved")
    if not resolved.is_relative_to(package_root):
        fail("invalid-value", "packaged_policy.path", "packaged policy escapes package root")
    return candidate


def _exact_str(value: Any, path: str, expected: str) -> str:
    text = require_str(value, path, non_empty=True)
    if text != expected:
        fail("approval-missing", path, "packaged approval differs from approved anchor")
    return text


def _validate_approval(approval: Any) -> None:
    obj = require_object(
        approval,
        "packaged_policy.approval",
        ("version", "approval_date", "source_type", "user_message_sha256", "scope"),
    )
    require_int(obj["version"], "packaged_policy.approval.version", 1, 1)
    _exact_str(obj["approval_date"], "packaged_policy.approval.approval_date", _APPROVAL_DATE)
    _exact_str(obj["source_type"], "packaged_policy.approval.source_type", _SOURCE_TYPE)
    _exact_str(
        obj["user_message_sha256"],
        "packaged_policy.approval.user_message_sha256",
        _USER_MESSAGE_SHA256,
    )
    scope = require_object(obj["scope"], "packaged_policy.approval.scope", ("rulepack", "high_risk"))
    rulepack = require_object(
        scope["rulepack"],
        "packaged_policy.approval.scope.rulepack",
        ("id", "version", "sha256"),
    )
    _exact_str(rulepack["id"], "packaged_policy.approval.scope.rulepack.id", _PACK_ID)
    _exact_str(rulepack["version"], "packaged_policy.approval.scope.rulepack.version", _PACK_VERSION)
    require_sha256(rulepack["sha256"], "packaged_policy.approval.scope.rulepack.sha256")
    _exact_str(rulepack["sha256"], "packaged_policy.approval.scope.rulepack.sha256", _PACK_DIGEST)
    high_risk = require_object(
        scope["high_risk"],
        "packaged_policy.approval.scope.high_risk",
        ("rule_version", "content_sha256", "classification_sha256"),
    )
    _exact_str(
        high_risk["rule_version"],
        "packaged_policy.approval.scope.high_risk.rule_version",
        _HIGH_RISK_RULE_VERSION,
    )
    require_sha256(high_risk["content_sha256"], "packaged_policy.approval.scope.high_risk.content_sha256")
    _exact_str(
        high_risk["content_sha256"],
        "packaged_policy.approval.scope.high_risk.content_sha256",
        _HIGH_RISK_DIGEST,
    )
    require_sha256(
        high_risk["classification_sha256"],
        "packaged_policy.approval.scope.high_risk.classification_sha256",
    )
    _exact_str(
        high_risk["classification_sha256"],
        "packaged_policy.approval.scope.high_risk.classification_sha256",
        _CLASSIFICATION_DIGEST,
    )
    if sha256_json(approval) != _APPROVAL_ANCHOR_DIGEST:
        fail("approval-missing", "packaged_policy.approval", "packaged approval anchor digest mismatch")


def _load_approval_config(root: Path) -> Any:
    path = root / _APPROVAL_CONFIG_RELATIVE_PATH
    if not path.is_file():
        fail("approval-missing", "approval_config", "developer approval config is required")
    raw = parse_json_strict(path.read_text(encoding="utf-8"))
    _validate_approval(raw)
    return raw


def _require_approved_rulepack(pack: RulePack) -> None:
    if pack.version != RulePackVersion(_PACK_ID, _PACK_VERSION, _PACK_DIGEST):
        fail("digest-mismatch", "rulepack.pack", "approved rule pack content changed")
    high_risk = pack.high_risk
    if high_risk.rule_version != _HIGH_RISK_RULE_VERSION:
        fail("approval-missing", "high_risk.rule_version", "high-risk rule version differs from approved version")
    if high_risk.content_sha256 != _HIGH_RISK_DIGEST:
        fail("digest-mismatch", "high_risk.fixture", "approved fixture content changed")
    if high_risk.classification_sha256 != _CLASSIFICATION_DIGEST:
        fail("digest-mismatch", "high_risk.fixture", "approved classification changed")


def load_packaged_policy() -> RulePack:
    """从包内固定位置加载已批准评估策略；缺失或改写一律失败关闭。"""
    path = _packaged_policy_path()
    if not path.is_file():
        fail("missing-packaged-policy", "packaged_policy", "missing packaged approved policy")
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        fail("missing-packaged-policy", "packaged_policy", "missing packaged approved policy")
    raw = parse_json_strict(text)
    obj = require_object(
        raw,
        "packaged_policy",
        ("version", "kind", "approval", "rulepack", "high_risk_categories"),
    )
    require_int(obj["version"], "packaged_policy.version", 1, 1)
    _exact_str(obj["kind"], "packaged_policy.kind", _POLICY_KIND)
    _validate_approval(obj["approval"])
    rulepack_data = obj["rulepack"]
    if sha256_json(rulepack_data) != _PACK_DIGEST:
        fail("digest-mismatch", "packaged_policy.rulepack", "approved rule pack digest mismatch")
    categories = obj["high_risk_categories"]
    if sha256_json(categories) != _CLASSIFICATION_DIGEST:
        fail("digest-mismatch", "packaged_policy.high_risk_categories", "approved classification digest mismatch")
    pack = _parse_rulepack(
        rulepack_data,
        expected_pack_version=_PACK_VERSION,
        embedded_high_risk_categories=categories,
    )
    _require_approved_rulepack(pack)
    return pack
