"""Bind the supervised Host sidecar to one closed evaluation input, never to tool fields."""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass, replace
from typing import Any

from .coverage import EvaluationValidationError, require_object
from .decision_grants import (
    DecisionAuditLog,
    DecisionEvaluationRequest,
    HumanDecisionReference,
    parse_protected_sidecar,
)
from .delivery_policy import DecisionAttempt, DecisionSourceCapability, DecisionSourceStatus


@dataclass(frozen=True, slots=True)
class EvaluationContext:
    source: DecisionSourceCapability
    scope: str
    attempts: dict[str, DecisionAttempt]
    audit: DecisionAuditLog

    def for_findings(self, finding_ids: set[str]) -> dict[str, DecisionAttempt]:
        # Sampling can outlive a short grant. The verifier must see consumption time.
        now = int(time.time())
        if not self.attempts.keys() <= finding_ids:
            self.audit.record(at=now, action="verify", outcome="rejected", reason="finding_mismatch")
            return {}
        return {key: replace(attempt, now=now) for key, attempt in self.attempts.items()}


def bind_evaluation(raw: Any, session_id: str, value: dict[str, Any]) -> EvaluationContext:
    """The main caller is the DSH session. Blender's GUI session is authorized separately."""
    audit = DecisionAuditLog()
    now = int(time.time())
    scope = "delivery:" + value["task_id"]
    try:
        data = require_object(raw, "evaluation", ("target", "user_id", "attempts"))
        target, user, rows = data["target"], data["user_id"], data["attempts"]
        if target not in ("web", "desktop") or not isinstance(rows, list):
            raise ValueError
        if user is None and not rows:
            source = DecisionSourceCapability(DecisionSourceStatus.UNAVAILABLE, target, "no_dedicated_trusted_user_event")
            return EvaluationContext(source, scope, {}, audit)
        if not isinstance(user, str) or not user or not rows:
            raise ValueError
        # The closed input contains ASCII identifiers and safe integers only. Preserve the
        # received field order and compact UTF-8 bytes used by the supervised Host call.
        encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        digest = hashlib.sha256(encoded).hexdigest()
        attempts: dict[str, DecisionAttempt] = {}
        for row in rows:
            item = require_object(row, "attempt", ("request", "reference", "sidecar"))
            request = DecisionEvaluationRequest.from_dict(item["request"])
            reference = HumanDecisionReference.from_dict(item["reference"])
            if (
                request.op != "evaluate"
                or request.session_id != session_id
                or request.user_id != user
                or request.task_id != value["task_id"]
                or request.scope != scope
                or request.input_sha256 != digest
                or request.finding_id in attempts
            ):
                raise ValueError
            attempts[request.finding_id] = DecisionAttempt(
                parse_protected_sidecar(item["sidecar"]), request, reference, now
            )
        return EvaluationContext(DecisionSourceCapability.available(target), scope, attempts, audit)
    except (EvaluationValidationError, TypeError, ValueError, KeyError):
        audit.record(at=now, action="verify", outcome="rejected", reason="invalid_context")
        return EvaluationContext(DecisionSourceCapability.unavailable(), scope, {}, audit)
