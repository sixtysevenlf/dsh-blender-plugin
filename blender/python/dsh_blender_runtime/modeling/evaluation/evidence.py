# -*- coding: utf-8 -*-
"""受信评估结果到任务账本证据的跨语言 adapter（6.9）。

把正式 6.1/6.4/4.6 评估输出（Observation、Verdict、ExceptionLayer）转换为账本
EvidenceRecord 形状，并用冻结类型版本、内容寻址 ref 与规范化 JSON 摘要绑定规则包、
完整资源修订、提取器版本与覆盖。只接受正式不可变对象；不读取 bpy、不签发决定、
不把模型文本当判定。Host 负责把先前真实执行产生的 bundle 存入受信 archive；模型
任务参数不能提供 archive、provider、revision 或 override。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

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
from .exceptions import ExceptionLayer
from .types import (
    ExtractorVersion,
    Observation,
    ResourceRef,
    RevisionVector,
    RulePackVersion,
    canonical_json,
    freeze_json,
    parse_json_strict,
    require_enum,
    require_int,
    require_sha256,
    sha256_json,
    thaw_json,
)
from .verdict import Verdict

__all__ = [
    "EVALUATION_EVIDENCE_ROLES",
    "EVALUATION_EVIDENCE_TYPE",
    "EVALUATION_EVIDENCE_VERSION",
    "EvaluationEvidenceBundle",
    "EvaluationValidationError",
    "evidence_ref",
    "exceptions_evidence",
    "observation_evidence",
    "observation_from_observe",
    "parse_evaluation_evidence",
    "verdict_evidence",
]

EVALUATION_EVIDENCE_TYPE = "dsh.modeling.evaluation.evidence"
EVALUATION_EVIDENCE_VERSION = 1
EVALUATION_EVIDENCE_ROLES = ("observation", "verdict", "exceptions")
_VERDICT_STATES = ("pass", "fail", "degraded")
_RECORD_FIELDS = (
    "id",
    "kind",
    "ref",
    "digest",
    "resources",
    "ruleVersion",
    "acceptanceVersion",
    "coverage",
)
_BINDING_FIELDS = (
    "rule_version",
    "revisions",
    "extractor_versions",
    "coverage",
    "geometry_sha256",
    "verdict_digest",
)
_BUNDLE_FIELDS = ("type", "version", "role", "digest", "payload_json", "record", "binding")


def evidence_ref(role: str, digest: str, version: int = EVALUATION_EVIDENCE_VERSION) -> str:
    """内容寻址的不透明证据引用：类型、角色、冻结版本与摘要不可分离。"""
    if role not in EVALUATION_EVIDENCE_ROLES:
        fail("invalid-value", "role", "unknown evaluation evidence role")
    return "evaluation:%s:v%d:%s" % (role, require_int(version, "version", 1), require_sha256(digest, "digest"))


def _record(
    role: str,
    evidence_id: str,
    acceptance_version: int,
    digest: str,
    revisions: RevisionVector,
    rule_version: RulePackVersion,
    coverage: CoverageStatus,
) -> dict[str, Any]:
    return {
        "id": opaque_id(evidence_id, "record.id"),
        "kind": "observation" if role == "observation" else "receipt",
        "ref": evidence_ref(role, digest),
        "digest": digest,
        "resources": [entry.to_ledger_stamp() for entry in revisions.entries],
        "ruleVersion": rule_version.token,
        "acceptanceVersion": require_int(acceptance_version, "record.acceptanceVersion", 1),
        "coverage": coverage.value,
    }


def _binding(
    rule_version: RulePackVersion,
    revisions: RevisionVector,
    extractors: Any,
    coverage: CoverageStatus,
    *,
    geometry_sha256: str | None = None,
    verdict_digest: str | None = None,
) -> dict[str, Any]:
    if not isinstance(rule_version, RulePackVersion):
        fail("invalid-type", "binding.rule_version", "expected RulePackVersion")
    if not isinstance(revisions, RevisionVector):
        fail("invalid-type", "binding.revisions", "expected RevisionVector")
    raw_extractors = require_sequence(extractors, "binding.extractor_versions")
    if not raw_extractors:
        fail("invalid-value", "binding.extractor_versions", "at least one extractor version is required")
    seen: set[tuple[str, str]] = set()
    items: list[ExtractorVersion] = []
    for index, item in enumerate(raw_extractors):
        if not isinstance(item, ExtractorVersion):
            fail("invalid-type", "binding.extractor_versions[%d]" % index, "expected ExtractorVersion")
        key = (item.extractor_id, item.version)
        if key in seen:
            fail("duplicate-item", "binding.extractor_versions", "duplicate extractor version")
        seen.add(key)
        items.append(item)
    ordered = tuple(sorted(items, key=lambda item: (item.extractor_id, item.version)))
    if not isinstance(coverage, CoverageStatus):
        coverage = require_enum(coverage, CoverageStatus, "binding.coverage")
    if geometry_sha256 is not None:
        geometry_sha256 = require_sha256(geometry_sha256, "binding.geometry_sha256")
    if verdict_digest is not None:
        verdict_digest = require_sha256(verdict_digest, "binding.verdict_digest")
    return {
        "rule_version": rule_version.to_dict(),
        "revisions": revisions.to_dict(),
        "extractor_versions": [item.to_dict() for item in ordered],
        "coverage": coverage.value,
        "geometry_sha256": geometry_sha256,
        "verdict_digest": verdict_digest,
    }


def _parse_payload(payload_json: str, digest: str) -> Mapping[str, Any]:
    if not isinstance(payload_json, str) or not payload_json:
        fail("invalid-type", "payload_json", "expected non-empty canonical JSON string")
    payload = parse_json_strict(payload_json)
    if canonical_json(payload) != payload_json:
        fail("non-canonical", "payload_json", "payload_json must be canonical JSON")
    if sha256_json(payload) != digest:
        fail("digest-mismatch", "digest", "digest does not match canonical payload")
    if not isinstance(payload, Mapping):
        fail("invalid-type", "payload_json", "expected JSON object")
    return payload


def _parse_binding(value: Any) -> dict[str, Any]:
    obj = require_object(value, "binding", _BINDING_FIELDS)
    rule_version = RulePackVersion.from_dict(obj["rule_version"])
    revisions = RevisionVector.from_dict(obj["revisions"])
    raw_extractors = require_sequence(obj["extractor_versions"], "binding.extractor_versions")
    if not raw_extractors:
        fail("invalid-value", "binding.extractor_versions", "at least one extractor version is required")
    extractors = tuple(ExtractorVersion.from_dict(item) for item in raw_extractors)
    keys = [(item.extractor_id, item.version) for item in extractors]
    if len(set(keys)) != len(keys):
        fail("duplicate-item", "binding.extractor_versions", "duplicate extractor version")
    ordered = tuple(sorted(extractors, key=lambda item: (item.extractor_id, item.version)))
    if [item.to_dict() for item in ordered] != [item.to_dict() for item in extractors]:
        fail("invalid-value", "binding.extractor_versions", "extractor versions must be sorted and unique")
    coverage = require_enum(obj["coverage"], CoverageStatus, "binding.coverage")
    geometry = obj["geometry_sha256"]
    if geometry is not None:
        geometry = require_sha256(geometry, "binding.geometry_sha256")
    verdict_digest = obj["verdict_digest"]
    if verdict_digest is not None:
        verdict_digest = require_sha256(verdict_digest, "binding.verdict_digest")
    return {
        "raw": obj,
        "rule_version": rule_version,
        "revisions": revisions,
        "extractors": ordered,
        "coverage": coverage,
        "geometry_sha256": geometry,
        "verdict_digest": verdict_digest,
    }


def _validate_record(role: str, digest: str, value: Any, binding: dict[str, Any]) -> Mapping[str, Any]:
    obj = require_object(value, "record", _RECORD_FIELDS)
    opaque_id(obj["id"], "record.id")
    expected_kind = "observation" if role == "observation" else "receipt"
    if obj["kind"] != expected_kind:
        fail("record-mismatch", "record.kind", "expected " + expected_kind)
    if obj["ref"] != evidence_ref(role, digest):
        fail("ref-mismatch", "record.ref", "ref must bind role, version and digest")
    if require_sha256(obj["digest"], "record.digest") != digest:
        fail("digest-mismatch", "record.digest", "record digest differs from bundle digest")
    expected_resources = [entry.to_ledger_stamp() for entry in binding["revisions"].entries]
    if list(require_sequence(obj["resources"], "record.resources")) != expected_resources:
        fail("record-mismatch", "record.resources", "resources must equal the complete revision vector")
    if obj["ruleVersion"] != binding["rule_version"].token:
        fail("record-mismatch", "record.ruleVersion", "ruleVersion must equal the rule pack token")
    require_int(obj["acceptanceVersion"], "record.acceptanceVersion", 1)
    if obj["coverage"] != binding["coverage"].value:
        fail("record-mismatch", "record.coverage", "coverage must match the bound coverage")
    return obj


def _validate_payload(role: str, payload: Mapping[str, Any], digest: str, binding: dict[str, Any]) -> None:
    raw = binding["raw"]
    if role == "observation":
        if payload.get("revisions") != raw["revisions"]:
            fail("payload-mismatch", "payload.revisions", "observation revisions differ from binding")
        coverage = payload.get("coverage")
        if not isinstance(coverage, Mapping) or coverage.get("status") != raw["coverage"]:
            fail("payload-mismatch", "payload.coverage", "observation coverage differs from binding")
        if len(binding["extractors"]) != 1 or payload.get("extractor") != binding["extractors"][0].to_dict():
            fail("payload-mismatch", "payload.extractor", "observation extractor differs from binding")
        if raw["geometry_sha256"] is not None or raw["verdict_digest"] is not None:
            fail("payload-mismatch", "binding", "observation binding cannot carry geometry or verdict digests")
        return
    if role == "verdict":
        if payload.get("rule_version") != raw["rule_version"]:
            fail("payload-mismatch", "payload.rule_version", "verdict rule version differs from binding")
        if payload.get("revisions") != raw["revisions"]:
            fail("payload-mismatch", "payload.revisions", "verdict revisions differ from binding")
        coverage = payload.get("coverage")
        if not isinstance(coverage, Mapping) or coverage.get("status") != raw["coverage"]:
            fail("payload-mismatch", "payload.coverage", "verdict coverage differs from binding")
        if payload.get("extractor_versions") != raw["extractor_versions"]:
            fail("payload-mismatch", "payload.extractor_versions", "verdict extractors differ from binding")
        if raw["geometry_sha256"] is not None or raw["verdict_digest"] != digest:
            fail("payload-mismatch", "binding.verdict_digest", "verdict digest must bind its content digest")
        if payload.get("state") not in _VERDICT_STATES:
            fail("invalid-value", "payload.state", "unknown verdict state")
        return
    geometry = raw["geometry_sha256"]
    verdict_digest = raw["verdict_digest"]
    if geometry is None or verdict_digest is None:
        fail("payload-mismatch", "binding", "exceptions binding requires geometry and verdict digests")
    if payload.get("geometry_sha256") != geometry or payload.get("verdict_digest") != verdict_digest:
        fail("payload-mismatch", "payload", "exception payload digests differ from binding")
    if payload.get("verdict_state") not in _VERDICT_STATES:
        fail("invalid-value", "payload.verdict_state", "unknown verdict state")
    for index, item in enumerate(require_sequence(payload.get("exceptions"), "payload.exceptions")):
        entry = require_object(item, "payload.exceptions[%d]" % index, ("declaration", "state", "reason", "finding"))
        require_object(
            entry["declaration"],
            "payload.exceptions[%d].declaration" % index,
            ("finding_id", "locator", "reason", "impact", "stage", "revisions", "rule_version", "geometry_sha256"),
        )


@dataclass(frozen=True, slots=True)
class EvaluationEvidenceBundle:
    """冻结类型版本的评估证据 bundle；record 可直接交给 3.4-3.7 账本服务。"""

    role: str
    digest: str
    payload_json: str
    record: Mapping[str, Any]
    binding: Mapping[str, Any]

    def __post_init__(self) -> None:
        if self.role not in EVALUATION_EVIDENCE_ROLES:
            fail("invalid-value", "role", "unknown evaluation evidence role")
        digest = require_sha256(self.digest, "digest")
        payload = _parse_payload(self.payload_json, digest)
        binding = _parse_binding(self.binding)
        record = _validate_record(self.role, digest, self.record, binding)
        _validate_payload(self.role, payload, digest, binding)
        object.__setattr__(self, "record", freeze_json(record, "record"))
        object.__setattr__(self, "binding", freeze_json(binding["raw"], "binding"))

    @property
    def evidence_id(self) -> str:
        return str(self.record["id"])

    @property
    def rule_version(self) -> RulePackVersion:
        return RulePackVersion.from_dict(self.binding["rule_version"])

    @property
    def revisions(self) -> RevisionVector:
        return RevisionVector.from_dict(self.binding["revisions"])

    @property
    def coverage(self) -> CoverageStatus:
        return CoverageStatus(self.binding["coverage"])

    @property
    def extractors(self) -> tuple[ExtractorVersion, ...]:
        return tuple(ExtractorVersion.from_dict(item) for item in self.binding["extractor_versions"])

    def staleness(self, *, current_revisions: RevisionVector, current_rule_version: RulePackVersion) -> tuple[str, ...]:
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
            "type": EVALUATION_EVIDENCE_TYPE,
            "version": EVALUATION_EVIDENCE_VERSION,
            "role": self.role,
            "digest": self.digest,
            "payload_json": self.payload_json,
            "record": thaw_json(self.record),
            "binding": thaw_json(self.binding),
        }

    @classmethod
    def from_dict(cls, value: Any) -> "EvaluationEvidenceBundle":
        obj = require_object(value, "evaluation_evidence", _BUNDLE_FIELDS)
        if obj["type"] != EVALUATION_EVIDENCE_TYPE:
            fail("invalid-value", "type", "unexpected evaluation evidence type")
        version = require_int(obj["version"], "version", 1)
        if version != EVALUATION_EVIDENCE_VERSION:
            fail("unsupported-version", "version", "unsupported evaluation evidence version")
        return cls(obj["role"], obj["digest"], obj["payload_json"], obj["record"], obj["binding"])


def observation_evidence(
    observation: Observation,
    rule_version: RulePackVersion,
    *,
    evidence_id: str,
    acceptance_version: int,
) -> EvaluationEvidenceBundle:
    if not isinstance(observation, Observation):
        fail("invalid-type", "observation", "expected Observation")
    if not isinstance(rule_version, RulePackVersion):
        fail("invalid-type", "rule_version", "expected RulePackVersion")
    payload = observation.to_dict()
    payload_json = canonical_json(payload)
    digest = sha256_json(payload)
    binding = _binding(
        rule_version,
        observation.revisions,
        (observation.extractor,),
        observation.coverage.status,
    )
    record = _record(
        "observation",
        evidence_id,
        acceptance_version,
        digest,
        observation.revisions,
        rule_version,
        observation.coverage.status,
    )
    return EvaluationEvidenceBundle("observation", digest, payload_json, record, binding)


def verdict_evidence(
    verdict: Verdict,
    *,
    evidence_id: str,
    acceptance_version: int,
) -> EvaluationEvidenceBundle:
    if not isinstance(verdict, Verdict):
        fail("invalid-type", "verdict", "expected Verdict")
    payload = verdict.to_dict()
    payload_json = canonical_json(payload)
    digest = verdict.content_digest()
    binding = _binding(
        verdict.rule_version,
        verdict.revisions,
        verdict.extractor_versions,
        verdict.coverage.status,
        verdict_digest=digest,
    )
    record = _record(
        "verdict",
        evidence_id,
        acceptance_version,
        digest,
        verdict.revisions,
        verdict.rule_version,
        verdict.coverage.status,
    )
    return EvaluationEvidenceBundle("verdict", digest, payload_json, record, binding)


def exceptions_evidence(
    layer: ExceptionLayer,
    verdict: Verdict,
    *,
    evidence_id: str,
    acceptance_version: int,
) -> EvaluationEvidenceBundle:
    if not isinstance(layer, ExceptionLayer):
        fail("invalid-type", "layer", "expected ExceptionLayer")
    if not isinstance(verdict, Verdict):
        fail("invalid-type", "verdict", "expected Verdict")
    if layer.verdict_state is not verdict.state:
        fail("invalid-value", "layer.verdict_state", "exception layer must preserve verdict state")
    if layer.verdict_digest != verdict.content_digest():
        fail("invalid-value", "layer.verdict_digest", "exception layer must bind the current verdict digest")
    if layer.findings != verdict.findings:
        fail("invalid-value", "layer.findings", "exception layer must preserve all original findings")
    payload = {
        "verdict_state": layer.verdict_state.value,
        "verdict_digest": layer.verdict_digest,
        "geometry_sha256": layer.geometry_sha256,
        "findings": [finding.to_dict() for finding in layer.findings],
        "exceptions": [bound.to_dict() for bound in layer.exceptions],
    }
    payload_json = canonical_json(payload)
    digest = sha256_json(payload)
    binding = _binding(
        verdict.rule_version,
        verdict.revisions,
        verdict.extractor_versions,
        verdict.coverage.status,
        geometry_sha256=layer.geometry_sha256,
        verdict_digest=layer.verdict_digest,
    )
    record = _record(
        "exceptions",
        evidence_id,
        acceptance_version,
        digest,
        verdict.revisions,
        verdict.rule_version,
        verdict.coverage.status,
    )
    return EvaluationEvidenceBundle("exceptions", digest, payload_json, record, binding)


def _revisions_from_observe(value: Any) -> RevisionVector:
    """Convert 4.6 observe revisions (UUID-keyed map or RevisionVector dict) into 6.1 form."""
    if not isinstance(value, Mapping) or not value:
        fail("invalid-type", "observe.revisions", "expected non-empty revisions mapping")
    if set(value) == {"entries"} and isinstance(value["entries"], (list, tuple)):
        return RevisionVector.from_dict(value)
    entries: list[ResourceRef] = []
    for key, item in value.items():
        if not isinstance(key, str) or not isinstance(item, Mapping):
            fail("invalid-type", "observe.revisions", "expected UUID-keyed resource revisions")
        entry = require_object(
            item,
            "observe.revisions." + key,
            ("kind", "generation", "revision", "status"),
            ("name",),
        )
        if entry["status"] != "live":
            fail("invalid-value", "observe.revisions", "only live resources can bind evaluation evidence")
        entries.append(ResourceRef(key, entry["kind"], entry["revision"], entry["generation"]))
    return RevisionVector(tuple(entries))


def observation_from_observe(
    result: Any,
    *,
    observation_id: str,
    extractor: ExtractorVersion,
) -> Observation:
    """Convert a formal 4.6 observe.observe('evaluated') result into a 6.1 Observation."""
    obj = require_object(result, "observe", ("target", "view", "revisions", "digest", "coverage", "data"))
    if not isinstance(extractor, ExtractorVersion):
        fail("invalid-type", "extractor", "expected ExtractorVersion")
    target = ResourceRef.from_dict(obj["target"])
    revisions = _revisions_from_observe(obj["revisions"])
    digest = require_sha256(obj["digest"], "observe.digest")
    raw_coverage = require_object(
        obj["coverage"],
        "observe.coverage",
        ("view", "evaluated", "complete", "modifiers", "modifiers_applied", "instances", "unknown"),
    )
    complete = raw_coverage["complete"]
    if not isinstance(complete, bool):
        fail("invalid-type", "observe.coverage.complete", "expected boolean")
    unknown = require_sequence(raw_coverage["unknown"], "observe.coverage.unknown")
    if complete:
        if unknown:
            fail("invalid-value", "observe.coverage.unknown", "complete coverage cannot list unknown domains")
        coverage = Coverage.complete(["geometry"])
    else:
        details = tuple(str(item) for item in unknown) or ("observe coverage incomplete",)
        coverage = Coverage.unavailable(
            tuple(CoverageGap("geometry", "observe_incomplete", detail) for detail in details)
        )
    data = obj["data"]
    if not isinstance(data, Mapping):
        fail("invalid-type", "observe.data", "expected JSON object")
    return Observation(
        observation_id=opaque_id(observation_id, "observation.observation_id"),
        target=target,
        view=obj["view"],
        revisions=revisions,
        digest=digest,
        extractor=extractor,
        coverage=coverage,
        data=data,
    )


def parse_evaluation_evidence(value: Any) -> EvaluationEvidenceBundle:
    return EvaluationEvidenceBundle.from_dict(value)
