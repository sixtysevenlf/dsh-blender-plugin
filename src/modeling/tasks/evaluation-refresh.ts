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
    if (delivery === 'released' && (state === 'degraded' || verdict.record.coverage !== 'complete'))
      return null
    return { geometry, verdict, state, delivery }
  } catch {
    return null
  }
}

function compactEvidence(input: unknown) {
  if (
    !isPlainRecord(input) ||
    !Array.isArray(input.revision_vector) ||
    input.revision_vector.length > 64
  )
    return null
  if (input.kind !== 'observation' && input.kind !== 'receipt') return null
  const { id, kind, reference, content_sha256, revision_vector, rule_version, coverage } = input
  if (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,240}$/.test(id) || coverage !== 'complete')
    return null
  if (typeof content_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(content_sha256)) return null
  const role = kind === 'observation' ? 'observation' : 'verdict'
  if (reference !== `evaluation:${role}:v1:${content_sha256}`) return null
  if (typeof rule_version !== 'string' || !/^[A-Za-z0-9.:-]+:[a-f0-9]{64}$/.test(rule_version))
    return null
  const refs = []
  for (const ref of revision_vector) {
    if (
      !isPlainRecord(ref) ||
      typeof ref.id !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(ref.id) ||
      typeof ref.kind !== 'string' ||
      !['object', 'mesh', 'modifier', 'material', 'node_tree', 'scene_setting'].includes(
        ref.kind,
      ) ||
      !Number.isSafeInteger(ref.revision) ||
      !Number.isSafeInteger(ref.generation)
    )
      return null
    refs.push({ id: ref.id, kind: ref.kind, revision: ref.revision, generation: ref.generation })
  }
  return refs.length
    ? { id, kind, reference, content_sha256, revision_vector: refs, rule_version, coverage }
    : null
}

export function projectVerifiedEvaluation(value: unknown) {
  if (
    !isPlainRecord(value) ||
    value.op !== 'modeling_evaluate' ||
    value.ok !== true ||
    !isPlainRecord(value.domain)
  )
    return null
  const ev = value.domain.evaluation
  if (!isPlainRecord(ev)) return null
  const { delivery, verdict, coverage } = ev
  if (delivery !== 'blocked' && delivery !== 'released' && delivery !== 'deferred') return null
  if (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'degraded') return null
  if (coverage !== 'complete' && coverage !== 'partial' && coverage !== 'unavailable') return null
  const evidence = compactEvidence(ev.evidence)
  const verdict_evidence = compactEvidence(ev.verdict_evidence)
  if (
    delivery === 'released' &&
    (!verdict_evidence || !evidence || verdict !== 'pass' || coverage !== 'complete')
  )
    return null
  return { delivery, verdict, coverage, evidence, verdict_evidence }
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
