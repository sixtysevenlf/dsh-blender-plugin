# -*- coding: utf-8 -*-
"""Read-only evaluated geometry evidence and independent verdict action.

execute_read(value, *, scene=None) accepts exactly target, task_id and
acceptance_version. It observes the live object with the formal evaluated
observer, converts that complete geometry observation into existing 6.9 evidence
bound to the currently approved rule pack, acceptance version and real
observe-evaluated extractor, then independently runs the existing read-only
assessor for quality verdict and delivery status. Both evidence bundles keep
their own original coverage: complete geometry sampling never implies a passing
verdict. The returned domain keeps the compact receipt observation; only the
target's geometry evidence bundle carries the full observation payload.
"""

from __future__ import annotations

import hashlib
import math
import re

from .. import observe, recovery, resources
from . import assess, assessment_policy, evidence as evidence_module, types as ev
from .delivery_policy import DeliveryRequirements

__all__ = ["GEOMETRY_EXTRACTOR", "execute_read"]

GEOMETRY_EXTRACTOR = ev.ExtractorVersion("observe-evaluated", "4.6")
_REQUIRED_KEYS = frozenset(("target", "task_id", "acceptance_version"))
_MAX_SAFE_INTEGER = 9007199254740991
_OPAQUE_ID_RE = re.compile(r"^[A-Za-z0-9._:-]+$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_COUNT_KEYS = (
    "vertices",
    "edges",
    "faces",
    "triangles",
    "boundary_edges",
    "loose_edges",
    "objects",
    "instances",
)
_ERROR_CODES = frozenset(
    (
        "invalid_params",
        "modeling_resource_missing",
        "modeling_revision_conflict",
        "modeling_recovery_required",
        "modeling_coverage_incomplete",
        "unsupported",
    )
)


def _failure(code, *, targets=None, detail=None):
    if code not in _ERROR_CODES:
        code = "unsupported"
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": [dict(item) for item in (targets or ())],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": code,
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
    }
    if detail:
        result["detail"] = str(detail)[:300]
    return result


def _error_code(error):
    code = getattr(error, "code", None)
    return code if isinstance(code, str) and code in _ERROR_CODES else "unsupported"


def _validate_input(value):
    if not isinstance(value, dict):
        raise resources.ModelingError("invalid_params", "evaluation input must be an object")
    if set(value) != _REQUIRED_KEYS:
        raise resources.ModelingError(
            "invalid_params", "evaluation input must contain exactly target, task_id and acceptance_version"
        )
    target = resources.validate_ref(value["target"])
    if target["kind"] != "object":
        raise resources.ModelingError("invalid_params", "target must be an object resource")
    task_id = value["task_id"]
    if not isinstance(task_id, str) or not _OPAQUE_ID_RE.fullmatch(task_id):
        raise resources.ModelingError("invalid_params", "task_id must be a non-empty opaque identifier")
    version = value["acceptance_version"]
    if isinstance(version, bool) or not isinstance(version, int) or not 1 <= version <= _MAX_SAFE_INTEGER:
        raise resources.ModelingError("invalid_params", "acceptance_version must be a positive safe integer")
    return target, task_id, version


def _finite_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _compact_bounds(bounds):
    if not isinstance(bounds, dict):
        return None
    out = {}
    for key in ("min", "max", "size"):
        raw = bounds.get(key)
        if not isinstance(raw, (list, tuple)) or len(raw) != 3:
            return None
        numbers = [_finite_number(item) for item in raw]
        if any(item is None for item in numbers):
            return None
        out[key] = numbers
    return out


def _compact_observation_data(data):
    if not isinstance(data, dict):
        return {"space": None, "counts": {}, "bounds": None, "empty": False}
    counts = {}
    raw_counts = data.get("counts")
    if isinstance(raw_counts, dict):
        for key in _COUNT_KEYS:
            value = raw_counts.get(key)
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                counts[key] = value
    space = data.get("space")
    return {
        "space": space if isinstance(space, str) and len(space) <= 32 else None,
        "counts": counts,
        "bounds": _compact_bounds(data.get("bounds")),
        "empty": data.get("empty") is True,
    }


def _require_complete_coverage(coverage):
    if not isinstance(coverage, dict):
        raise resources.ModelingError("modeling_coverage_incomplete", "evaluated geometry coverage is unavailable")
    if coverage.get("complete") is not True or coverage.get("unknown"):
        raise resources.ModelingError("modeling_coverage_incomplete", "evaluated geometry coverage is incomplete")


def _revision_map(raw_revisions, target):
    if not isinstance(raw_revisions, dict):
        raise resources.ModelingError("unsupported", "observation revisions are invalid")
    revisions = {}
    for resource_id, entry in raw_revisions.items():
        if not isinstance(resource_id, str) or not _UUID_RE.fullmatch(resource_id):
            continue
        if not isinstance(entry, dict) or entry.get("status", "live") != "live":
            continue
        revision = entry.get("revision")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            continue
        revisions[resource_id] = revision
    if target["id"] not in revisions:
        raise resources.ModelingError("modeling_revision_conflict", "observation revisions do not include the target")
    if revisions[target["id"]] != target["revision"]:
        raise resources.ModelingError("modeling_revision_conflict", "observation target revision differs from request")
    return revisions


def _build_compact_observation(raw, target):
    if not isinstance(raw, dict):
        raise resources.ModelingError("unsupported", "observation result is invalid")
    if raw.get("view") != "evaluated":
        raise resources.ModelingError("invalid_params", "observation view must be evaluated")
    digest = raw.get("digest")
    if not isinstance(digest, str) or not _SHA256_RE.fullmatch(digest):
        raise resources.ModelingError("unsupported", "observation digest is invalid")
    try:
        raw_target = resources.validate_ref(raw.get("target"))
    except resources.ModelingError as error:
        raise resources.ModelingError("unsupported", "observation target is invalid") from error
    if raw_target != target:
        raise resources.ModelingError("modeling_revision_conflict", "observation target does not match request")
    revisions = _revision_map(raw.get("revisions"), target)
    _require_complete_coverage(raw.get("coverage"))
    return {
        "target": target,
        "view": "evaluated",
        "revisions": revisions,
        "digest": digest,
        "coverage": "complete",
        "data": _compact_observation_data(raw.get("data")),
    }


def _content_tag(raw, digest):
    raw_revisions = raw.get("revisions")
    revisions = {}
    if isinstance(raw_revisions, dict):
        for resource_id, entry in raw_revisions.items():
            if not isinstance(resource_id, str) or not isinstance(entry, dict):
                continue
            revisions[resource_id] = {
                "kind": entry.get("kind"),
                "generation": entry.get("generation"),
                "revision": entry.get("revision"),
                "status": entry.get("status"),
            }
    coverage = raw.get("coverage")
    coverage_tag = {
        "complete": coverage.get("complete") if isinstance(coverage, dict) else None,
        "unknown": coverage.get("unknown") if isinstance(coverage, dict) else None,
    }
    try:
        data_digest = ev.sha256_json(raw.get("data"))
    except ev.EvaluationValidationError as error:
        raise resources.ModelingError("unsupported", "observation data is invalid") from error
    payload = {
        "target": raw.get("target"),
        "view": raw.get("view"),
        "digest": digest,
        "coverage": coverage_tag,
        "revisions": revisions,
        "data_sha256": data_digest,
    }
    return ev.sha256_json(payload)[:12]


def _evidence_prefix(target, task_id, content_tag, rule_version, acceptance_version):
    task_tag = hashlib.sha256(task_id.encode("utf-8")).hexdigest()[:8]
    rule_tag = "%s-%s-%s" % (rule_version.pack_id, rule_version.version, rule_version.digest[:8])
    return "eval-%s-t%s-%s-a%d-%s" % (
        target["id"],
        task_tag,
        rule_tag,
        acceptance_version,
        content_tag,
    )


def _assert_geometry_observation(observation, target_ref, raw_digest):
    if observation.target != target_ref or observation.view.value != "evaluated":
        raise resources.ModelingError("unsupported", "geometry observation binding mismatch")
    if observation.revisions.get(target_ref.id) != target_ref:
        raise resources.ModelingError("modeling_revision_conflict", "geometry observation revision binding mismatch")
    if observation.digest != raw_digest or observation.extractor != GEOMETRY_EXTRACTOR:
        raise resources.ModelingError("unsupported", "geometry observation extractor binding mismatch")
    if observation.coverage.status.value != "complete":
        raise resources.ModelingError("modeling_coverage_incomplete", "geometry observation coverage is incomplete")


def _verify_geometry_bundle(bundle, observation, target_ref, rule_version, acceptance_version):
    if bundle.role != "observation" or bundle.rule_version != rule_version:
        raise resources.ModelingError("unsupported", "geometry evidence rule binding mismatch")
    if bundle.revisions.get(target_ref.id) != target_ref:
        raise resources.ModelingError("modeling_revision_conflict", "geometry evidence revision binding mismatch")
    if bundle.extractors != (GEOMETRY_EXTRACTOR,):
        raise resources.ModelingError("unsupported", "geometry evidence extractor binding mismatch")
    if bundle.record["acceptanceVersion"] != acceptance_version:
        raise resources.ModelingError("unsupported", "geometry evidence acceptance version mismatch")
    if bundle.record["ruleVersion"] != rule_version.token:
        raise resources.ModelingError("unsupported", "geometry evidence rule version mismatch")
    if bundle.record["kind"] != "observation" or bundle.record["id"] != observation.observation_id:
        raise resources.ModelingError("unsupported", "geometry evidence record mismatch")
    if bundle.record["ref"] != evidence_module.evidence_ref("observation", bundle.digest):
        raise resources.ModelingError("unsupported", "geometry evidence ref mismatch")
    if bundle.binding["geometry_sha256"] is not None or bundle.binding["verdict_digest"] is not None:
        raise resources.ModelingError("unsupported", "geometry evidence binding mismatch")
    if bundle.coverage.value != "complete":
        raise resources.ModelingError("modeling_coverage_incomplete", "geometry evidence coverage is incomplete")


def _verify_assessment_result(result, target_ref, rule_version, acceptance_version):
    if result.target != target_ref:
        raise resources.ModelingError("modeling_revision_conflict", "assessment target binding mismatch")
    if result.acceptance_version != acceptance_version or result.rule_pack != rule_version:
        raise resources.ModelingError("unsupported", "assessment rule or version binding mismatch")
    if result.verdict.revisions.get(target_ref.id) != target_ref:
        raise resources.ModelingError("modeling_revision_conflict", "verdict revision binding mismatch")
    if result.verdict.rule_version != rule_version:
        raise resources.ModelingError("unsupported", "verdict rule binding mismatch")
    bundle = result.verdict_bundle
    if bundle.role != "verdict" or bundle.rule_version != rule_version:
        raise resources.ModelingError("unsupported", "verdict evidence rule binding mismatch")
    if bundle.revisions.get(target_ref.id) != target_ref:
        raise resources.ModelingError("modeling_revision_conflict", "verdict evidence revision binding mismatch")
    if bundle.record["acceptanceVersion"] != acceptance_version:
        raise resources.ModelingError("unsupported", "verdict evidence acceptance version mismatch")
    if bundle.record["ruleVersion"] != rule_version.token or bundle.record["kind"] != "receipt":
        raise resources.ModelingError("unsupported", "verdict evidence record mismatch")
    if bundle.record["ref"] != evidence_module.evidence_ref("verdict", bundle.digest):
        raise resources.ModelingError("unsupported", "verdict evidence ref mismatch")
    if bundle.binding["verdict_digest"] != bundle.digest or bundle.binding["geometry_sha256"] is not None:
        raise resources.ModelingError("unsupported", "verdict evidence binding mismatch")


def _evaluation_receipt(target, task_id, acceptance_version, observation, geometry_bundle, assessment_result, disclosure):
    geometry_dict = geometry_bundle.to_dict()
    verdict_dict = assessment_result.verdict_bundle.to_dict()
    artifacts = [
        {
            "id": geometry_dict["record"]["id"],
            "kind": "observation",
            "reference": geometry_dict["digest"],
        },
        {
            "id": verdict_dict["record"]["id"],
            "kind": "receipt",
            "reference": verdict_dict["digest"],
        },
    ]
    return {
        "ok": True,
        "committed": False,
        "complete": True,
        "targets": [dict(target)],
        "affected": [],
        "persistence": None,
        "observations": [observation],
        "artifacts": artifacts,
        "failure": None,
        "assessment": {
            "task_id": task_id,
            "acceptance_version": acceptance_version,
            "geometry": geometry_dict,
            "verdict": verdict_dict,
            "delivery": assessment_result.delivery_decision.status.value,
            **disclosure,
        },
    }


def execute_read(value, *, scene=None, evaluation_context=None):
    """Return one read-only evaluation domain bound to task version, rules and revisions."""
    target = None
    try:
        target, task_id, acceptance_version = _validate_input(value)
        scene = resources._scene(scene)
        resolved = resources.resolve(target, scene=scene, check_revision=True)
        if resolved.ref != target:
            raise resources.ModelingError("modeling_revision_conflict", "resource revision differs from request")
        recovery.assert_resource_observable(target, scene=scene)
        pack, _policy = assessment_policy.load_assessment_policy()
        rule_version = pack.version
        raw = observe.observe(target, "evaluated", scene=scene)
        observation = _build_compact_observation(raw, target)
        target_ref = ev.ResourceRef.from_dict(target)
        prefix = _evidence_prefix(
            target, task_id, _content_tag(raw, observation["digest"]), rule_version, acceptance_version
        )
        observation_id = prefix + "-geometry"
        geometry_observation = evidence_module.observation_from_observe(
            raw, observation_id=observation_id, extractor=GEOMETRY_EXTRACTOR
        )
        _assert_geometry_observation(geometry_observation, target_ref, observation["digest"])
        geometry_bundle = evidence_module.observation_evidence(
            geometry_observation,
            rule_version,
            evidence_id=observation_id,
            acceptance_version=acceptance_version,
        )
        _verify_geometry_bundle(geometry_bundle, geometry_observation, target_ref, rule_version, acceptance_version)
        if evaluation_context is None:
            assessment_result = assess.assess_resource(
                target, acceptance_version=acceptance_version, scene=scene, evidence_prefix=prefix,
            )
        else:
            assessment_result = assess._assess_resource(
                target, acceptance_version=acceptance_version, scene=scene, evidence_prefix=prefix,
                requirements=DeliveryRequirements(scope=evaluation_context.scope),
                evaluation_context=evaluation_context,
            )
        disclosure = {}
        if evaluation_context is not None:
            if assessment_result.observations[0].digest != observation["digest"]:
                raise resources.ModelingError("modeling_revision_conflict", "evaluation observation changed")
            delivery = assessment_result.to_metadata()["delivery"]
            disclosure["decision"] = {
                "decision_source": delivery["decision_source"],
                "findings": delivery["findings"],
                "audit": [{"outcome": row.outcome, "reason": row.reason} for row in evaluation_context.audit.entries],
            }
        _verify_assessment_result(assessment_result, target_ref, rule_version, acceptance_version)
        return _evaluation_receipt(
            target, task_id, acceptance_version, observation, geometry_bundle, assessment_result, disclosure
        )
    except resources.ModelingError as error:
        return _failure(
            _error_code(error),
            targets=[target] if target is not None else None,
            detail=error.message,
        )
    except ev.EvaluationValidationError:
        return _failure(
            "unsupported",
            targets=[target] if target is not None else None,
            detail="evaluation evidence is unavailable",
        )
    except Exception:
        return _failure("unsupported", targets=[target] if target is not None else None)
