# -*- coding: utf-8 -*-
"""可信用户决定的 Python 纯消费端：只验证，不签发。

消费 3.14 Host 经受保护上下文注入的 ProtectedDecisionSidecar 与 1.5 冻结的
DecisionGrant v1 契约：标准库 hashlib + 内置模幂完成 RSASSA-PKCS1-v1_5/SHA-256
编码验签，不加载私钥、不持对称密钥、不提供任何签发或签名入口。仅接受受信
sidecar 中的已知 kid 公开材料，严格核对头／载荷规范化编码、所有绑定字段、
请求摘要、有效期与 sidecar 元数据；任何不可用或无效都拒绝并写入审计。
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import re
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Mapping

from .coverage import EvaluationValidationError, fail, require_object
from .types import (
    MAX_SAFE_INTEGER,
    canonical_json,
    parse_json_strict,
    require_int,
    require_sha256,
    require_str,
    sha256_json,
)

__all__ = [
    "DECISION_GRANT_ALG",
    "DECISION_GRANT_AUDIENCE",
    "DECISION_GRANT_INVALID",
    "DECISION_GRANT_ISSUER",
    "DECISION_GRANT_TYP",
    "DECISION_GRANT_UNAVAILABLE",
    "DECISION_GRANT_VERSION",
    "DecisionAuditEntry",
    "DecisionAuditLog",
    "DecisionEvaluationRequest",
    "DecisionGrantClaims",
    "DecisionGrantHeader",
    "DecisionGrantResult",
    "DecisionPublicJwk",
    "DecisionPublicKey",
    "EvaluationValidationError",
    "HumanDecisionReference",
    "MIN_RSA_MODULUS_BITS",
    "ProtectedDecisionSidecar",
    "decision_request_digest",
    "parse_protected_sidecar",
    "verify_decision_grant",
]

DECISION_GRANT_VERSION = 1
DECISION_GRANT_ALG = "RS256"
DECISION_GRANT_TYP = "DecisionGrant"
DECISION_GRANT_ISSUER = "dsh.modeling.host"
DECISION_GRANT_AUDIENCE = "dsh.modeling.evaluation"
DECISION_GRANT_UNAVAILABLE = "modeling_decision_unavailable"
DECISION_GRANT_INVALID = "modeling_decision_invalid"
MIN_RSA_MODULUS_BITS = 2048

_HEADER_FIELDS = ("alg", "kid", "typ")
_CLAIM_FIELDS = (
    "v",
    "iss",
    "aud",
    "decision_id",
    "request_sha256",
    "user_id",
    "session_id",
    "task_id",
    "finding_id",
    "geometry_sha256",
    "rule_version",
    "scope",
    "iat",
    "exp",
)
_REQUEST_FIELDS = (
    "v",
    "op",
    "decision_id",
    "user_id",
    "session_id",
    "task_id",
    "finding_id",
    "geometry_sha256",
    "rule_version",
    "scope",
    "input_sha256",
)
_REFERENCE_FIELDS = (
    "decision_id",
    "origin_event",
    "user_id",
    "session_id",
    "task_id",
    "finding_id",
    "geometry_sha256",
    "rule_version",
    "scope",
    "expires_at",
)
_BINDING_FIELDS = (
    "user_id",
    "session_id",
    "task_id",
    "finding_id",
    "geometry_sha256",
    "rule_version",
    "scope",
)
_BASE64URL_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_DANGEROUS_KEYS = frozenset({"__proto__", "constructor", "prototype"})
_SHA256_DIGEST_INFO_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def _printable_ascii(value: Any, path: str) -> str:
    if not isinstance(value, str):
        fail("invalid-type", path, "expected printable ASCII string")
    if not value:
        fail("invalid-value", path, "expected non-empty printable ASCII string")
    for char in value:
        code = ord(char)
        if code < 0x20 or code > 0x7E or char in ('"', "\\"):
            fail("invalid-value", path, "expected printable ASCII without quote or backslash")
    return value


def _safe_seconds(value: Any, path: str) -> int:
    return require_int(value, path, 0, MAX_SAFE_INTEGER)


def _is_safe_seconds(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_SAFE_INTEGER


def _b64url_decode(value: Any, path: str) -> bytes:
    if not isinstance(value, str):
        fail("invalid-type", path, "expected base64url string")
    if not _BASE64URL_RE.fullmatch(value):
        fail("invalid-value", path, "expected unpadded base64url")
    padded = value + "=" * (-len(value) % 4)
    try:
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
    except (ValueError, binascii.Error):
        fail("invalid-value", path, "invalid base64url bytes")
    if base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") != value:
        fail("invalid-value", path, "non-canonical base64url encoding")
    return raw


@dataclass(frozen=True, slots=True)
class DecisionPublicJwk:
    kty: str
    n: str
    e: str

    def __post_init__(self) -> None:
        if self.kty != "RSA":
            fail("invalid-value", "jwk.kty", "expected RSA")
        _b64url_decode(self.n, "jwk.n")
        _b64url_decode(self.e, "jwk.e")

    def to_dict(self) -> dict[str, str]:
        return {"kty": self.kty, "n": self.n, "e": self.e}

    @classmethod
    def from_dict(cls, value: Any) -> "DecisionPublicJwk":
        obj = require_object(value, "jwk", ("kty", "n", "e"))
        return cls(obj["kty"], obj["n"], obj["e"])


@dataclass(frozen=True, slots=True)
class ProtectedDecisionSidecar:
    """3.14 Host 受保护注入的 sidecar 形状；只含令牌与公开验证材料。"""

    version: int
    grant: str | None
    public_keys: Mapping[str, DecisionPublicJwk]
    decision_id: str | None
    request_sha256: str | None
    kid: str | None

    def __post_init__(self) -> None:
        if isinstance(self.version, bool) or self.version != DECISION_GRANT_VERSION:
            fail("invalid-value", "sidecar.version", "expected version 1")
        if self.grant is not None:
            require_str(self.grant, "sidecar.grant", non_empty=True)
        if not isinstance(self.public_keys, Mapping):
            fail("invalid-type", "sidecar.public_keys", "expected object")
        keys: dict[str, DecisionPublicJwk] = {}
        for key, jwk in self.public_keys.items():
            kid = _printable_ascii(key, "sidecar.public_keys key")
            if kid in _DANGEROUS_KEYS:
                fail("invalid-value", "sidecar.public_keys", "dangerous key name")
            if not isinstance(jwk, DecisionPublicJwk):
                fail("invalid-type", "sidecar.public_keys." + kid, "expected DecisionPublicJwk")
            keys[kid] = jwk
        object.__setattr__(self, "public_keys", MappingProxyType(dict(sorted(keys.items()))))
        if self.grant is None:
            if self.decision_id is not None or self.request_sha256 is not None or self.kid is not None:
                fail("invalid-value", "sidecar", "missing grant cannot carry decision metadata")
        else:
            _printable_ascii(self.decision_id, "sidecar.decision_id")
            require_sha256(self.request_sha256, "sidecar.request_sha256")
            _printable_ascii(self.kid, "sidecar.kid")

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "grant": self.grant,
            "public_keys": {kid: jwk.to_dict() for kid, jwk in self.public_keys.items()},
            "decision_id": self.decision_id,
            "request_sha256": self.request_sha256,
            "kid": self.kid,
        }

    @classmethod
    def from_dict(cls, value: Any) -> "ProtectedDecisionSidecar":
        obj = require_object(
            value,
            "sidecar",
            ("version", "grant", "public_keys", "decision_id", "request_sha256", "kid"),
        )
        raw_keys = obj["public_keys"]
        if not isinstance(raw_keys, Mapping):
            fail("invalid-type", "sidecar.public_keys", "expected object")
        keys = {kid: DecisionPublicJwk.from_dict(jwk) for kid, jwk in raw_keys.items()}
        return cls(
            version=obj["version"],
            grant=obj["grant"],
            public_keys=keys,
            decision_id=obj["decision_id"],
            request_sha256=obj["request_sha256"],
            kid=obj["kid"],
        )


def parse_protected_sidecar(value: Any) -> ProtectedDecisionSidecar:
    """在受信边界解析 3.14 sidecar；模型参数不得直接作为此输入。"""
    if isinstance(value, ProtectedDecisionSidecar):
        return value
    return ProtectedDecisionSidecar.from_dict(value)


@dataclass(frozen=True, slots=True)
class DecisionEvaluationRequest:
    v: int
    op: str
    decision_id: str
    user_id: str
    session_id: str
    task_id: str
    finding_id: str
    geometry_sha256: str
    rule_version: str
    scope: str
    input_sha256: str

    def __post_init__(self) -> None:
        if isinstance(self.v, bool) or self.v != DECISION_GRANT_VERSION:
            fail("invalid-value", "request.v", "expected 1")
        _printable_ascii(self.op, "request.op")
        _printable_ascii(self.decision_id, "request.decision_id")
        for field_name in ("user_id", "session_id", "task_id", "finding_id", "rule_version", "scope"):
            _printable_ascii(getattr(self, field_name), "request." + field_name)
        require_sha256(self.geometry_sha256, "request.geometry_sha256")
        require_sha256(self.input_sha256, "request.input_sha256")

    def to_dict(self) -> dict[str, Any]:
        return {
            "v": self.v,
            "op": self.op,
            "decision_id": self.decision_id,
            "user_id": self.user_id,
            "session_id": self.session_id,
            "task_id": self.task_id,
            "finding_id": self.finding_id,
            "geometry_sha256": self.geometry_sha256,
            "rule_version": self.rule_version,
            "scope": self.scope,
            "input_sha256": self.input_sha256,
        }

    @classmethod
    def from_dict(cls, value: Any) -> "DecisionEvaluationRequest":
        obj = require_object(value, "request", _REQUEST_FIELDS)
        return cls(**{field: obj[field] for field in _REQUEST_FIELDS})


@dataclass(frozen=True, slots=True)
class HumanDecisionReference:
    decision_id: str
    origin_event: str
    user_id: str
    session_id: str
    task_id: str
    finding_id: str
    geometry_sha256: str
    rule_version: str
    scope: str
    expires_at: int

    def __post_init__(self) -> None:
        _printable_ascii(self.decision_id, "reference.decision_id")
        _printable_ascii(self.origin_event, "reference.origin_event")
        for field_name in ("user_id", "session_id", "task_id", "finding_id", "rule_version", "scope"):
            _printable_ascii(getattr(self, field_name), "reference." + field_name)
        require_sha256(self.geometry_sha256, "reference.geometry_sha256")
        _safe_seconds(self.expires_at, "reference.expires_at")

    def to_dict(self) -> dict[str, Any]:
        return {
            "decision_id": self.decision_id,
            "origin_event": self.origin_event,
            "user_id": self.user_id,
            "session_id": self.session_id,
            "task_id": self.task_id,
            "finding_id": self.finding_id,
            "geometry_sha256": self.geometry_sha256,
            "rule_version": self.rule_version,
            "scope": self.scope,
            "expires_at": self.expires_at,
        }

    @classmethod
    def from_dict(cls, value: Any) -> "HumanDecisionReference":
        obj = require_object(value, "reference", _REFERENCE_FIELDS)
        return cls(**{field: obj[field] for field in _REFERENCE_FIELDS})


@dataclass(frozen=True, slots=True)
class DecisionGrantHeader:
    alg: str
    kid: str
    typ: str

    def __post_init__(self) -> None:
        if self.alg != DECISION_GRANT_ALG:
            fail("invalid-value", "header.alg", "only RS256 is accepted")
        if self.typ != DECISION_GRANT_TYP:
            fail("invalid-value", "header.typ", "expected DecisionGrant")
        _printable_ascii(self.kid, "header.kid")

    def to_dict(self) -> dict[str, str]:
        return {"alg": self.alg, "kid": self.kid, "typ": self.typ}

    @classmethod
    def from_dict(cls, value: Any) -> "DecisionGrantHeader":
        obj = require_object(value, "header", _HEADER_FIELDS)
        return cls(obj["alg"], obj["kid"], obj["typ"])


@dataclass(frozen=True, slots=True)
class DecisionGrantClaims:
    v: int
    iss: str
    aud: str
    decision_id: str
    request_sha256: str
    user_id: str
    session_id: str
    task_id: str
    finding_id: str
    geometry_sha256: str
    rule_version: str
    scope: str
    iat: int
    exp: int

    def __post_init__(self) -> None:
        if isinstance(self.v, bool) or self.v != DECISION_GRANT_VERSION:
            fail("invalid-value", "claims.v", "expected 1")
        if self.iss != DECISION_GRANT_ISSUER:
            fail("invalid-value", "claims.iss", "unexpected issuer")
        if self.aud != DECISION_GRANT_AUDIENCE:
            fail("invalid-value", "claims.aud", "unexpected audience")
        _printable_ascii(self.decision_id, "claims.decision_id")
        require_sha256(self.request_sha256, "claims.request_sha256")
        for field_name in ("user_id", "session_id", "task_id", "finding_id", "rule_version", "scope"):
            _printable_ascii(getattr(self, field_name), "claims." + field_name)
        require_sha256(self.geometry_sha256, "claims.geometry_sha256")
        _safe_seconds(self.iat, "claims.iat")
        _safe_seconds(self.exp, "claims.exp")

    def to_dict(self) -> dict[str, Any]:
        return {
            "v": self.v,
            "iss": self.iss,
            "aud": self.aud,
            "decision_id": self.decision_id,
            "request_sha256": self.request_sha256,
            "user_id": self.user_id,
            "session_id": self.session_id,
            "task_id": self.task_id,
            "finding_id": self.finding_id,
            "geometry_sha256": self.geometry_sha256,
            "rule_version": self.rule_version,
            "scope": self.scope,
            "iat": self.iat,
            "exp": self.exp,
        }

    @classmethod
    def from_dict(cls, value: Any) -> "DecisionGrantClaims":
        obj = require_object(value, "claims", _CLAIM_FIELDS)
        return cls(**{field: obj[field] for field in _CLAIM_FIELDS})


@dataclass(frozen=True, slots=True)
class DecisionPublicKey:
    kid: str
    public_jwk: DecisionPublicJwk

    def __post_init__(self) -> None:
        _printable_ascii(self.kid, "public_key.kid")
        if not isinstance(self.public_jwk, DecisionPublicJwk):
            fail("invalid-type", "public_key.public_jwk", "expected DecisionPublicJwk")


@dataclass(frozen=True, slots=True)
class DecisionGrantResult:
    ok: bool
    code: str | None
    reason: str
    header: DecisionGrantHeader | None
    claims: DecisionGrantClaims | None
    public_key: DecisionPublicKey | None

    def __post_init__(self) -> None:
        if not isinstance(self.ok, bool):
            fail("invalid-type", "result.ok", "expected boolean")
        if not isinstance(self.reason, str) or not self.reason:
            fail("invalid-value", "result.reason", "expected non-empty reason")
        if self.ok:
            if self.code is not None:
                fail("invalid-value", "result.code", "accepted result cannot carry a failure code")
            if not isinstance(self.header, DecisionGrantHeader):
                fail("invalid-type", "result.header", "accepted result requires header")
            if not isinstance(self.claims, DecisionGrantClaims):
                fail("invalid-type", "result.claims", "accepted result requires claims")
            if not isinstance(self.public_key, DecisionPublicKey):
                fail("invalid-type", "result.public_key", "accepted result requires public key")
        else:
            if self.code not in (DECISION_GRANT_UNAVAILABLE, DECISION_GRANT_INVALID):
                fail("invalid-value", "result.code", "unknown failure code")
            if self.header is not None or self.claims is not None or self.public_key is not None:
                fail("invalid-value", "result", "rejected result cannot expose verified material")

    @classmethod
    def accepted(
        cls,
        header: DecisionGrantHeader,
        claims: DecisionGrantClaims,
        public_key: DecisionPublicKey,
    ) -> "DecisionGrantResult":
        return cls(True, None, "verified", header, claims, public_key)

    @classmethod
    def failure(cls, code: str, reason: str) -> "DecisionGrantResult":
        return cls(False, code, reason, None, None, None)


@dataclass(frozen=True, slots=True)
class DecisionAuditEntry:
    at: int
    action: str
    outcome: str
    reason: str
    decision_id: str | None
    task_id: str | None

    def __post_init__(self) -> None:
        _safe_seconds(self.at, "audit.at")
        if self.action != "verify":
            fail("invalid-value", "audit.action", "expected verify")
        if self.outcome not in ("accepted", "rejected"):
            fail("invalid-value", "audit.outcome", "expected accepted or rejected")
        if not isinstance(self.reason, str) or not self.reason:
            fail("invalid-value", "audit.reason", "expected non-empty reason")
        if self.decision_id is not None:
            _printable_ascii(self.decision_id, "audit.decision_id")
        if self.task_id is not None:
            _printable_ascii(self.task_id, "audit.task_id")


class DecisionAuditLog:
    """纯内存审计记录；调用方负责持久化或转交账本。"""

    def __init__(self) -> None:
        self._entries: list[DecisionAuditEntry] = []

    @property
    def entries(self) -> tuple[DecisionAuditEntry, ...]:
        return tuple(self._entries)

    def record(
        self,
        *,
        at: int,
        action: str,
        outcome: str,
        reason: str,
        decision_id: str | None = None,
        task_id: str | None = None,
    ) -> None:
        self._entries.append(
            DecisionAuditEntry(
                at=at,
                action=action,
                outcome=outcome,
                reason=reason,
                decision_id=decision_id,
                task_id=task_id,
            )
        )

    def __len__(self) -> int:
        return len(self._entries)


def decision_request_digest(request: Any) -> str:
    if not isinstance(request, DecisionEvaluationRequest):
        fail("invalid-type", "request", "expected DecisionEvaluationRequest")
    return sha256_json(request.to_dict())


def _decode_canonical_segment(segment: str, parser: Any) -> tuple[Any, str]:
    raw = _b64url_decode(segment, "segment")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        fail("invalid-value", "segment", "segment is not valid UTF-8")
    if not text or text.startswith("\ufeff"):
        fail("invalid-value", "segment", "segment must not be empty or carry a BOM")
    parsed = parse_json_strict(text)
    if not isinstance(parsed, Mapping):
        fail("invalid-value", "segment", "segment must be a JSON object")
    if canonical_json(parsed) != text:
        fail("invalid-value", "segment", "segment JSON is not canonical")
    return parser(parsed), text


def _verify_rs256(header_seg: str, payload_seg: str, signature_seg: str, jwk: DecisionPublicJwk) -> bool:
    try:
        signature = _b64url_decode(signature_seg, "signature")
        modulus_bytes = _b64url_decode(jwk.n, "jwk.n")
        exponent_bytes = _b64url_decode(jwk.e, "jwk.e")
    except EvaluationValidationError:
        return False
    modulus = int.from_bytes(modulus_bytes, "big")
    exponent = int.from_bytes(exponent_bytes, "big")
    if modulus <= 0 or exponent < 3 or exponent % 2 == 0:
        return False
    bits = modulus.bit_length()
    if bits < MIN_RSA_MODULUS_BITS:
        return False
    key_bytes = (bits + 7) // 8
    if len(signature) != key_bytes:
        return False
    encoded_int = int.from_bytes(signature, "big")
    if encoded_int >= modulus:
        return False
    encoded = pow(encoded_int, exponent, modulus).to_bytes(key_bytes, "big")
    digest = hashlib.sha256((header_seg + "." + payload_seg).encode("ascii")).digest()
    digest_info = _SHA256_DIGEST_INFO_PREFIX + digest
    padding_length = key_bytes - len(digest_info) - 3
    if padding_length < 8:
        return False
    expected = b"\x00\x01" + b"\xff" * padding_length + b"\x00" + digest_info
    return encoded == expected


def _same_binding(claims: DecisionGrantClaims, other: Any) -> bool:
    return all(getattr(claims, field) == getattr(other, field) for field in _BINDING_FIELDS)


def _reject_decision_grant(
    code: str,
    reason: str,
    *,
    at: int,
    audit: DecisionAuditLog | None,
    audit_decision: str | None,
    audit_task: str | None,
    claims: DecisionGrantClaims | None = None,
) -> DecisionGrantResult:
    result = DecisionGrantResult.failure(code, reason)
    if audit is not None:
        audit.record(
            at=at,
            action="verify",
            outcome="rejected",
            reason=reason,
            decision_id=claims.decision_id if claims is not None else audit_decision,
            task_id=claims.task_id if claims is not None else audit_task,
        )
    return result


def _validate_grant_expectations(
    expected_finding_id: str | None,
    expected_rule_version: str | None,
    expected_scope: str | None,
    expected_geometry_sha256: str | None,
) -> bool:
    try:
        if expected_finding_id is not None:
            _printable_ascii(expected_finding_id, "expected_finding_id")
        if expected_rule_version is not None:
            _printable_ascii(expected_rule_version, "expected_rule_version")
        if expected_scope is not None:
            _printable_ascii(expected_scope, "expected_scope")
        if expected_geometry_sha256 is not None:
            require_sha256(expected_geometry_sha256, "expected_geometry_sha256")
    except EvaluationValidationError:
        return False
    return True


def _verify_grant_token(
    token: str,
    sidecar: ProtectedDecisionSidecar,
    request: DecisionEvaluationRequest,
    reference: HumanDecisionReference,
    *,
    expected_finding_id: str | None,
    expected_rule_version: str | None,
    expected_scope: str | None,
    expected_geometry_sha256: str | None,
    now: int,
    reject: Any,
) -> DecisionGrantResult | tuple[DecisionGrantHeader, DecisionGrantClaims, DecisionPublicJwk]:
    parts = token.split(".")
    if len(parts) != 3:
        return reject(DECISION_GRANT_INVALID, "malformed_token")
    head_seg, payload_seg, signature_seg = parts
    try:
        header, _header_text = _decode_canonical_segment(head_seg, DecisionGrantHeader.from_dict)
        claims, _payload_text = _decode_canonical_segment(payload_seg, DecisionGrantClaims.from_dict)
    except EvaluationValidationError:
        return reject(DECISION_GRANT_INVALID, "invalid_segment")
    jwk = sidecar.public_keys.get(header.kid)
    if jwk is None:
        return reject(DECISION_GRANT_INVALID, "unknown_key", claims=claims)
    if not _verify_rs256(head_seg, payload_seg, signature_seg, jwk):
        return reject(DECISION_GRANT_INVALID, "bad_signature", claims=claims)
    if sidecar.decision_id != claims.decision_id or sidecar.request_sha256 != claims.request_sha256 or sidecar.kid != header.kid:
        return reject(DECISION_GRANT_INVALID, "sidecar_mismatch", claims=claims)
    if not (
        request.decision_id == reference.decision_id == claims.decision_id
        and _same_binding(claims, request)
        and _same_binding(claims, reference)
    ):
        return reject(DECISION_GRANT_INVALID, "binding_mismatch", claims=claims)
    if claims.request_sha256 != decision_request_digest(request):
        return reject(DECISION_GRANT_INVALID, "request_digest_mismatch", claims=claims)
    if (
        (expected_finding_id is not None and claims.finding_id != expected_finding_id)
        or (expected_rule_version is not None and claims.rule_version != expected_rule_version)
        or (expected_scope is not None and claims.scope != expected_scope)
        or (expected_geometry_sha256 is not None and claims.geometry_sha256 != expected_geometry_sha256)
    ):
        return reject(DECISION_GRANT_INVALID, "expectation_mismatch", claims=claims)
    if not (claims.iat <= now < claims.exp):
        return reject(DECISION_GRANT_INVALID, "outside_validity", claims=claims)
    if claims.exp > reference.expires_at:
        return reject(DECISION_GRANT_INVALID, "expiry_exceeds_decision", claims=claims)
    return header, claims, jwk


def verify_decision_grant(
    *,
    sidecar: ProtectedDecisionSidecar | None,
    request: DecisionEvaluationRequest,
    reference: HumanDecisionReference,
    now: int,
    expected_finding_id: str | None = None,
    expected_rule_version: str | None = None,
    expected_scope: str | None = None,
    expected_geometry_sha256: str | None = None,
    audit: DecisionAuditLog | None = None,
) -> DecisionGrantResult:
    """验证受信 sidecar 中的 DecisionGrant；只做数学验签与绑定核对，不签发。"""
    at = now if _is_safe_seconds(now) else 0
    audit_decision = request.decision_id if isinstance(request, DecisionEvaluationRequest) else None
    audit_task = request.task_id if isinstance(request, DecisionEvaluationRequest) else None

    def reject(code: str, reason: str, *, claims: DecisionGrantClaims | None = None) -> DecisionGrantResult:
        return _reject_decision_grant(
            code,
            reason,
            at=at,
            audit=audit,
            audit_decision=audit_decision,
            audit_task=audit_task,
            claims=claims,
        )

    if not isinstance(sidecar, ProtectedDecisionSidecar):
        if sidecar is None:
            return reject(DECISION_GRANT_UNAVAILABLE, "sidecar_unavailable")
        return reject(DECISION_GRANT_INVALID, "untrusted_sidecar")
    if not isinstance(request, DecisionEvaluationRequest) or not isinstance(reference, HumanDecisionReference):
        return reject(DECISION_GRANT_INVALID, "invalid_input")
    if not _is_safe_seconds(now):
        return reject(DECISION_GRANT_INVALID, "invalid_input")
    if not _validate_grant_expectations(
        expected_finding_id, expected_rule_version, expected_scope, expected_geometry_sha256
    ):
        return reject(DECISION_GRANT_INVALID, "invalid_input")
    if sidecar.grant is None:
        return reject(DECISION_GRANT_UNAVAILABLE, "grant_missing")
    verified = _verify_grant_token(
        sidecar.grant,
        sidecar,
        request,
        reference,
        expected_finding_id=expected_finding_id,
        expected_rule_version=expected_rule_version,
        expected_scope=expected_scope,
        expected_geometry_sha256=expected_geometry_sha256,
        now=now,
        reject=reject,
    )
    if isinstance(verified, DecisionGrantResult):
        return verified
    header, claims, jwk = verified
    result = DecisionGrantResult.accepted(header, claims, DecisionPublicKey(header.kid, jwk))
    if audit is not None:
        audit.record(
            at=at,
            action="verify",
            outcome="accepted",
            reason=result.reason,
            decision_id=claims.decision_id,
            task_id=claims.task_id,
        )
    return result
