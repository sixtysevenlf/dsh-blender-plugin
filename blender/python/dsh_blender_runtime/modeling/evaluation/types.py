# -*- coding: utf-8 -*-
"""建模评估的跨模块纯类型：资源修订向量、版本、观察事实与证据引用。

事实（Observation）只描述看到的内容、所用提取器版本、覆盖与资源修订，不携带
pass/fail；判定在 verdict.py。所有类型都是不可变值对象，提供闭合的
to_dict/from_dict 校验与稳定 UTF-8 JSON 摘要，供 4.6 观察、6.2 拓扑、6.9 账本
证据复用。本模块不依赖 bpy，也不定义任何预算阈值或高风险批准。
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import uuid
from dataclasses import dataclass
from enum import Enum
from types import MappingProxyType
from typing import Any, Iterable, Mapping

from .coverage import (
    Coverage,
    CoverageGap,
    CoverageStatus,
    EvaluationValidationError,
    fail,
    opaque_id,
    require_object,
    require_sequence,
)

__all__ = [
    "Coverage",
    "CoverageGap",
    "CoverageStatus",
    "EvaluationValidationError",
    "EvidenceKind",
    "EvidenceRef",
    "ExtractorVersion",
    "MAX_SAFE_INTEGER",
    "Observation",
    "ObservationView",
    "ResourceKind",
    "ResourceRef",
    "RevisionVector",
    "RulePackVersion",
    "canonical_json",
    "freeze_json",
    "merge_revision_vectors",
    "parse_json_strict",
    "require_enum",
    "require_int",
    "require_sha256",
    "require_str",
    "require_uuid",
    "sha256_json",
    "thaw_json",
]

MAX_SAFE_INTEGER = 9007199254740991

_OPAQUE_ID_RE = re.compile(r"^[A-Za-z0-9._:-]+$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def require_str(value: Any, path: str, *, non_empty: bool = False) -> str:
    if not isinstance(value, str):
        fail("invalid-type", path, "expected string")
    if non_empty and not value.strip():
        fail("invalid-value", path, "expected non-empty string")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        fail("invalid-value", path, "string is not valid UTF-8")
    return value


def require_int(value: Any, path: str, minimum: int = 0, maximum: int = MAX_SAFE_INTEGER) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        fail("invalid-type", path, "expected integer")
    if value < minimum or value > maximum:
        fail("invalid-value", path, "integer out of range [%d, %d]" % (minimum, maximum))
    return value


def require_sha256(value: Any, path: str) -> str:
    if not isinstance(value, str):
        fail("invalid-type", path, "expected sha256 string")
    if not _SHA256_RE.fullmatch(value):
        fail("invalid-value", path, "expected 64 lowercase hex characters")
    return value


def require_uuid(value: Any, path: str) -> str:
    if not isinstance(value, str):
        fail("invalid-type", path, "expected canonical UUID string")
    if not _UUID_RE.fullmatch(value):
        fail("invalid-value", path, "expected canonical lowercase UUID")
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        fail("invalid-value", path, "invalid UUID")
    if str(parsed) != value:
        fail("invalid-value", path, "expected canonical lowercase UUID")
    return value


def require_enum(value: Any, enum_cls: type[Enum], path: str) -> Any:
    if isinstance(value, enum_cls):
        return value
    if isinstance(value, str):
        try:
            return enum_cls(value)
        except ValueError:
            pass
    fail("invalid-value", path, "unknown %s" % enum_cls.__name__)


def freeze_json(value: Any, path: str = "json") -> Any:
    """校验并深度冻结 JSON 值：只允许有限数、安全整数、字符串键与可编码 UTF-8。"""
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        return require_str(value, path)
    if isinstance(value, int):
        if value < -MAX_SAFE_INTEGER or value > MAX_SAFE_INTEGER:
            fail("invalid-value", path, "integer outside safe JSON range")
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            fail("invalid-value", path, "non-finite number is not allowed")
        if value == 0.0 and math.copysign(1.0, value) < 0:
            fail("invalid-value", path, "negative zero is not allowed")
        return value
    if isinstance(value, (list, tuple)):
        return tuple(freeze_json(item, "%s[%d]" % (path, index)) for index, item in enumerate(value))
    if isinstance(value, Mapping):
        frozen: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                fail("invalid-type", path, "object keys must be strings")
            frozen[key] = freeze_json(item, "%s.%s" % (path, key))
        return MappingProxyType(dict(sorted(frozen.items())))
    fail("invalid-type", path, "unsupported JSON value: %s" % type(value).__name__)


def thaw_json(value: Any) -> Any:
    """把冻结的 JSON 值还原为普通 dict/list，供稳定序列化使用。"""
    if isinstance(value, Mapping):
        return {key: thaw_json(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return [thaw_json(item) for item in value]
    return value


def canonical_json(value: Any) -> str:
    """稳定 JSON：按键排序、紧凑分隔、无 BOM、UTF-8 原字符。"""
    normalized = thaw_json(freeze_json(value, "json"))
    return json.dumps(normalized, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def sha256_json(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def parse_json_strict(text: Any) -> Any:
    """解析严格 JSON：拒绝重复键、NaN/Infinity、BOM 与非安全数字。"""
    if not isinstance(text, str):
        fail("invalid-type", "json", "expected JSON text")
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        fail("invalid-value", "json", "text is not valid UTF-8")

    def reject_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        obj: dict[str, Any] = {}
        for key, value in pairs:
            if key in obj:
                fail("duplicate-key", "json", "duplicate key " + key)
            obj[key] = value
        return obj

    def reject_constant(token: str) -> Any:
        fail("invalid-value", "json", "non-finite constant " + token)

    try:
        parsed = json.loads(text, object_pairs_hook=reject_duplicates, parse_constant=reject_constant)
    except EvaluationValidationError:
        raise
    except (ValueError, TypeError) as exc:
        fail("invalid-json", "json", str(exc))
    return thaw_json(freeze_json(parsed, "json"))


class ResourceKind(str, Enum):
    OBJECT = "object"
    MESH = "mesh"
    MATERIAL = "material"
    MODIFIER = "modifier"
    NODE_TREE = "node_tree"
    SCENE_SETTING = "scene_setting"


class ObservationView(str, Enum):
    BASE = "base"
    EVALUATED = "evaluated"


class EvidenceKind(str, Enum):
    OBSERVATION = "observation"
    ARTIFACT = "artifact"
    RECEIPT = "receipt"
    IMAGE = "image"


@dataclass(frozen=True, slots=True)
class ResourceRef:
    """稳定资源引用：UUID、类别、已提交修订与代次。修订从 1 开始。"""

    id: str
    kind: ResourceKind
    revision: int
    generation: int

    def __post_init__(self) -> None:
        object.__setattr__(self, "id", require_uuid(self.id, "resource.id"))
        object.__setattr__(self, "kind", require_enum(self.kind, ResourceKind, "resource.kind"))
        object.__setattr__(self, "revision", require_int(self.revision, "resource.revision", 1))
        object.__setattr__(self, "generation", require_int(self.generation, "resource.generation", 0))

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind.value,
            "revision": self.revision,
            "generation": self.generation,
        }

    @classmethod
    def from_dict(cls, value: Any) -> "ResourceRef":
        obj = require_object(value, "resource", ("id", "kind", "revision", "generation"))
        return cls(obj["id"], obj["kind"], obj["revision"], obj["generation"])

    def to_ledger_stamp(self) -> dict[str, Any]:
        return {
            "resourceId": self.id,
            "kind": self.kind.value,
            "revision": self.revision,
            "generation": self.generation,
        }


@dataclass(frozen=True, slots=True)
class RevisionVector:
    """根资源与全部求值依赖的修订向量；按资源 UUID 排序且不允许重复。"""

    entries: tuple[ResourceRef, ...]

    def __post_init__(self) -> None:
        items = require_sequence(self.entries, "revisions.entries")
        if not items:
            fail("invalid-value", "revisions.entries", "at least one resource revision is required")
        seen: set[str] = set()
        for index, item in enumerate(items):
            if not isinstance(item, ResourceRef):
                fail("invalid-type", "revisions.entries[%d]" % index, "expected ResourceRef")
            if item.id in seen:
                fail("duplicate-item", "revisions.entries", "duplicate resource id " + item.id)
            seen.add(item.id)
        object.__setattr__(self, "entries", tuple(sorted(items, key=lambda entry: entry.id)))

    def get(self, resource_id: str) -> ResourceRef | None:
        for entry in self.entries:
            if entry.id == resource_id:
                return entry
        return None

    def revision_map(self) -> dict[str, int]:
        return {entry.id: entry.revision for entry in self.entries}

    def stale_resources(self, current: "RevisionVector") -> tuple[str, ...]:
        """返回与当前向量不一致（缺失、多出或戳不同）的资源 UUID。"""
        if not isinstance(current, RevisionVector):
            fail("invalid-type", "current", "expected RevisionVector")
        own = {entry.id: entry for entry in self.entries}
        live = {entry.id: entry for entry in current.entries}
        return tuple(sorted(rid for rid in set(own) | set(live) if own.get(rid) != live.get(rid)))

    def is_current(self, current: "RevisionVector") -> bool:
        return not self.stale_resources(current)

    def to_dict(self) -> dict[str, Any]:
        return {"entries": [entry.to_dict() for entry in self.entries]}

    @classmethod
    def from_dict(cls, value: Any) -> "RevisionVector":
        obj = require_object(value, "revisions", ("entries",))
        raw_entries = require_sequence(obj["entries"], "revisions.entries")
        return cls(tuple(ResourceRef.from_dict(entry) for entry in raw_entries))


def merge_revision_vectors(vectors: Iterable[RevisionVector]) -> RevisionVector:
    """合并观察的修订向量；同一资源出现不同戳时拒绝而不是任选其一。"""
    items = require_sequence(vectors, "revisions")
    if not items:
        fail("invalid-value", "revisions", "at least one revision vector is required")
    merged: dict[str, ResourceRef] = {}
    for index, vector in enumerate(items):
        if not isinstance(vector, RevisionVector):
            fail("invalid-type", "revisions[%d]" % index, "expected RevisionVector")
        for entry in vector.entries:
            existing = merged.get(entry.id)
            if existing is not None and existing != entry:
                fail("revision-conflict", "revisions[%d]" % index, "conflicting revision for " + entry.id)
            merged[entry.id] = entry
    return RevisionVector(tuple(merged.values()))


@dataclass(frozen=True, slots=True)
class RulePackVersion:
    """规则包版本与内容摘要；token 可直接作为账本 ruleVersion 不透明标识。"""

    pack_id: str
    version: str
    digest: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "pack_id", opaque_id(self.pack_id, "rule_pack.pack_id"))
        object.__setattr__(self, "version", opaque_id(self.version, "rule_pack.version"))
        object.__setattr__(self, "digest", require_sha256(self.digest, "rule_pack.digest"))

    @property
    def token(self) -> str:
        return "%s:%s:%s" % (self.pack_id, self.version, self.digest)

    def to_dict(self) -> dict[str, Any]:
        return {"pack_id": self.pack_id, "version": self.version, "digest": self.digest}

    @classmethod
    def from_dict(cls, value: Any) -> "RulePackVersion":
        obj = require_object(value, "rule_pack", ("pack_id", "version", "digest"))
        return cls(obj["pack_id"], obj["version"], obj["digest"])


@dataclass(frozen=True, slots=True)
class ExtractorVersion:
    """观察／提取器版本；参与判定与证据绑定，提取器升级后旧证据不自动等价。"""

    extractor_id: str
    version: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "extractor_id", opaque_id(self.extractor_id, "extractor.extractor_id"))
        object.__setattr__(self, "version", opaque_id(self.version, "extractor.version"))

    @property
    def token(self) -> str:
        return "%s:%s" % (self.extractor_id, self.version)

    def to_dict(self) -> dict[str, Any]:
        return {"extractor_id": self.extractor_id, "version": self.version}

    @classmethod
    def from_dict(cls, value: Any) -> "ExtractorVersion":
        obj = require_object(value, "extractor", ("extractor_id", "version"))
        return cls(obj["extractor_id"], obj["version"])


@dataclass(frozen=True, slots=True)
class EvidenceRef:
    """判定引用的证据：内容摘要、资源修订、规则版本、提取器版本与覆盖状态。"""

    evidence_id: str
    kind: EvidenceKind
    ref: str
    digest: str
    revisions: RevisionVector
    rule_version: RulePackVersion
    extractor_versions: tuple[ExtractorVersion, ...]
    coverage: CoverageStatus

    def __post_init__(self) -> None:
        object.__setattr__(self, "evidence_id", opaque_id(self.evidence_id, "evidence.evidence_id"))
        object.__setattr__(self, "kind", require_enum(self.kind, EvidenceKind, "evidence.kind"))
        object.__setattr__(self, "ref", opaque_id(self.ref, "evidence.ref"))
        object.__setattr__(self, "digest", require_sha256(self.digest, "evidence.digest"))
        if not isinstance(self.revisions, RevisionVector):
            fail("invalid-type", "evidence.revisions", "expected RevisionVector")
        if not isinstance(self.rule_version, RulePackVersion):
            fail("invalid-type", "evidence.rule_version", "expected RulePackVersion")
        raw_extractors = require_sequence(self.extractor_versions, "evidence.extractor_versions")
        if not raw_extractors:
            fail("invalid-value", "evidence.extractor_versions", "at least one extractor version is required")
        extractors: dict[tuple[str, str], ExtractorVersion] = {}
        for index, item in enumerate(raw_extractors):
            if not isinstance(item, ExtractorVersion):
                fail("invalid-type", "evidence.extractor_versions[%d]" % index, "expected ExtractorVersion")
            key = (item.extractor_id, item.version)
            if key in extractors:
                fail("duplicate-item", "evidence.extractor_versions", "duplicate extractor version")
            extractors[key] = item
        object.__setattr__(
            self,
            "extractor_versions",
            tuple(extractors[key] for key in sorted(extractors)),
        )
        object.__setattr__(self, "coverage", require_enum(self.coverage, CoverageStatus, "evidence.coverage"))

    @classmethod
    def from_observation(
        cls,
        evidence_id: str,
        observation: "Observation",
        rule_version: RulePackVersion,
    ) -> "EvidenceRef":
        if not isinstance(observation, Observation):
            fail("invalid-type", "observation", "expected Observation")
        if not isinstance(rule_version, RulePackVersion):
            fail("invalid-type", "rule_version", "expected RulePackVersion")
        return cls(
            evidence_id=evidence_id,
            kind=EvidenceKind.OBSERVATION,
            ref=observation.observation_id,
            digest=observation.content_digest(),
            revisions=observation.revisions,
            rule_version=rule_version,
            extractor_versions=(observation.extractor,),
            coverage=observation.coverage.status,
        )

    def to_ledger_dict(self, acceptance_version: int) -> dict[str, Any]:
        """转换为账本 EvidenceRecord 形状（camelCase）；acceptanceVersion 由账本调用方提供。"""
        version = require_int(acceptance_version, "acceptance_version", 1)
        return {
            "id": self.evidence_id,
            "kind": self.kind.value,
            "ref": self.ref,
            "digest": self.digest,
            "resources": [entry.to_ledger_stamp() for entry in self.revisions.entries],
            "ruleVersion": self.rule_version.token,
            "acceptanceVersion": version,
            "coverage": self.coverage.value,
        }

    def staleness(self, *, current_revisions: RevisionVector, current_rule_version: RulePackVersion) -> tuple[str, ...]:
        """纯核对当前修订与规则版本；返回与账本一致的过期原因标识。"""
        if not isinstance(current_revisions, RevisionVector):
            fail("invalid-type", "current_revisions", "expected RevisionVector")
        if not isinstance(current_rule_version, RulePackVersion):
            fail("invalid-type", "current_rule_version", "expected RulePackVersion")
        reasons: list[str] = []
        if not self.revisions.is_current(current_revisions):
            reasons.append("resource-revision")
        if self.rule_version != current_rule_version:
            reasons.append("rule-version")
        if self.coverage is not CoverageStatus.COMPLETE:
            reasons.append("coverage-incomplete")
        return tuple(reasons)

    def to_dict(self) -> dict[str, Any]:
        return {
            "evidence_id": self.evidence_id,
            "kind": self.kind.value,
            "ref": self.ref,
            "digest": self.digest,
            "revisions": self.revisions.to_dict(),
            "rule_version": self.rule_version.to_dict(),
            "extractor_versions": [item.to_dict() for item in self.extractor_versions],
            "coverage": self.coverage.value,
        }

    @classmethod
    def from_dict(cls, value: Any) -> "EvidenceRef":
        obj = require_object(
            value,
            "evidence",
            (
                "evidence_id",
                "kind",
                "ref",
                "digest",
                "revisions",
                "rule_version",
                "extractor_versions",
                "coverage",
            ),
        )
        extractors = tuple(
            ExtractorVersion.from_dict(item)
            for item in require_sequence(obj["extractor_versions"], "evidence.extractor_versions")
        )
        return cls(
            evidence_id=obj["evidence_id"],
            kind=obj["kind"],
            ref=obj["ref"],
            digest=obj["digest"],
            revisions=RevisionVector.from_dict(obj["revisions"]),
            rule_version=RulePackVersion.from_dict(obj["rule_version"]),
            extractor_versions=extractors,
            coverage=obj["coverage"],
        )


@dataclass(frozen=True, slots=True)
class Observation:
    """不可变观察事实；不包含 pass/fail，只记录看到了什么及版本／覆盖绑定。"""

    observation_id: str
    target: ResourceRef
    view: ObservationView
    revisions: RevisionVector
    digest: str
    extractor: ExtractorVersion
    coverage: Coverage
    data: Mapping[str, Any]

    def __post_init__(self) -> None:
        object.__setattr__(self, "observation_id", opaque_id(self.observation_id, "observation.observation_id"))
        if not isinstance(self.target, ResourceRef):
            fail("invalid-type", "observation.target", "expected ResourceRef")
        object.__setattr__(self, "view", require_enum(self.view, ObservationView, "observation.view"))
        if not isinstance(self.revisions, RevisionVector):
            fail("invalid-type", "observation.revisions", "expected RevisionVector")
        object.__setattr__(self, "digest", require_sha256(self.digest, "observation.digest"))
        if not isinstance(self.extractor, ExtractorVersion):
            fail("invalid-type", "observation.extractor", "expected ExtractorVersion")
        if not isinstance(self.coverage, Coverage):
            fail("invalid-type", "observation.coverage", "expected Coverage")
        if not isinstance(self.data, Mapping):
            fail("invalid-type", "observation.data", "expected JSON object")
        frozen = freeze_json(self.data, "observation.data")
        if not isinstance(frozen, Mapping):
            fail("invalid-type", "observation.data", "expected JSON object")
        object.__setattr__(self, "data", frozen)
        if self.revisions.get(self.target.id) != self.target:
            fail("invalid-value", "observation.revisions", "target must be present with matching kind, revision and generation")

    def content_digest(self) -> str:
        return sha256_json(self.to_dict())

    def evidence_ref(self, evidence_id: str, rule_version: RulePackVersion) -> EvidenceRef:
        return EvidenceRef.from_observation(evidence_id, self, rule_version)

    def to_dict(self) -> dict[str, Any]:
        return {
            "observation_id": self.observation_id,
            "target": self.target.to_dict(),
            "view": self.view.value,
            "revisions": self.revisions.to_dict(),
            "digest": self.digest,
            "extractor": self.extractor.to_dict(),
            "coverage": self.coverage.to_dict(),
            "data": thaw_json(self.data),
        }

    @classmethod
    def from_dict(cls, value: Any) -> "Observation":
        obj = require_object(
            value,
            "observation",
            ("observation_id", "target", "view", "revisions", "digest", "extractor", "coverage", "data"),
        )
        return cls(
            observation_id=obj["observation_id"],
            target=ResourceRef.from_dict(obj["target"]),
            view=obj["view"],
            revisions=RevisionVector.from_dict(obj["revisions"]),
            digest=obj["digest"],
            extractor=ExtractorVersion.from_dict(obj["extractor"]),
            coverage=Coverage.from_dict(obj["coverage"]),
            data=obj["data"],
        )
