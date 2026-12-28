import { isDeepStrictEqual } from 'node:util'
import { isPlainRecord } from '../operators/registry.js'
import {
  parseEvaluationEvidenceBundle,
  type EvaluationEvidenceBundle,
} from './evaluation-evidence.js'
import type { EvidenceRecord } from './types.js'

type Row = Record<string, unknown>

export interface VerifiedAssessment {
  geometry: EvaluationEvidenceBundle
  verdict: EvaluationEvidenceBundle
  state: 'pass' | 'degraded' | 'fail'
  delivery: 'blocked' | 'deferred' | 'released'
}

/** Accept only a closed successful read, bound to the requested task and live object. */
export function verifyAssessment(result: unknown, input: Row): VerifiedAssessment | null {
  if (
    !isPlainRecord(result) ||
    result.version !== 1 ||
    result.op !== 'modeling_evaluate' ||
    result.ok !== true ||
    result.failure !== null ||
    !isDeepStrictEqual(result.affected, []) ||
    !isDeepStrictEqual(result.targets, [input.target]) ||
    !isPlainRecord(result.domain) ||
    result.domain.ok !== true ||
    result.domain.complete !== true ||
    result.domain.committed !== false ||
    !Array.isArray(result.observations) ||
    result.observations.length !== 1
  )
    return null
  const actual = result.observations[0]
  const assessment = result.domain.assessment
  if (
    !isPlainRecord(assessment) ||
    !isPlainRecord(actual) ||
    actual.view !== 'evaluated' ||
    !isDeepStrictEqual(actual.target, input.target) ||
    actual.coverage !== 'complete' ||
    assessment.task_id !== input.task_id ||
    assessment.acceptance_version !== input.acceptance_version
  )
    return null
  try {
    const geometry = parseEvaluationEvidenceBundle(assessment.geometry)
    const verdict = parseEvaluationEvidenceBundle(assessment.verdict)
    const sample: unknown = JSON.parse(geometry.payload_json)
    const decision: unknown = JSON.parse(verdict.payload_json)
    if (
      geometry.role !== 'observation' ||
      verdict.role !== 'verdict' ||
      geometry.record.acceptanceVersion !== input.acceptance_version ||
      verdict.record.acceptanceVersion !== input.acceptance_version ||
      geometry.record.ruleVersion !== verdict.record.ruleVersion ||
      geometry.record.coverage !== 'complete' ||
      !isPlainRecord(sample) ||
      !isPlainRecord(decision) ||
      sample.view !== 'evaluated' ||
      !isDeepStrictEqual(sample.target, input.target) ||
      sample.digest !== actual.digest ||
      sample.observation_id !== geometry.record.id ||
      !isPlainRecord(actual.revisions)
    )
      return null
    for (const entry of [geometry, verdict]) {
      if (!entry.binding.revisions.entries.some((ref) => isDeepStrictEqual(ref, input.target)))
        return null
      for (const ref of entry.binding.revisions.entries) {
        if (actual.revisions[ref.id] !== ref.revision) return null
      }
    }
    const { state } = decision
    const { delivery } = assessment
    if (state !== 'pass' && state !== 'fail' && state !== 'degraded') return null
    if (delivery !== 'blocked' && delivery !== 'deferred' && delivery !== 'released') return null
    if (delivery === 'released' && (state !== 'pass' || verdict.record.coverage !== 'complete'))
      return null
    return { geometry, verdict, state, delivery }
  } catch {
    return null
  }
}

/** Compact wire representation. A geometric observation never asserts a final verdict. */
export function toEvidenceInput(record: EvidenceRecord) {
  return {
    id: record.id,
    kind: record.kind,
    reference: record.ref,
    content_sha256: record.digest,
    revision_vector: record.resources.map(({ resourceId: id, kind, revision, generation }) => ({
      id,
      kind,
      revision,
      generation,
    })),
    rule_version: record.ruleVersion,
    coverage: record.coverage,
  }
}
