/**
 * 6.9 受信评估证据桥：把 Python 6.1/6.4/4.6 产生的评估 bundle 校验并登记为
 * 账本 EvidenceRecord，同时提供可由 1.8 组合根注入的候选 evidence store。
 *
 * 只允许 Host 通过 recordExecution 登记先前真实执行结果；模型任务参数不能提供
 * archive、provider、revision 或 override。store 按 profile/session/root 隔离，
 * 仅通过既有 RevisionProvider 接口服务 3.4-3.7 账本服务；资源/规则来源缺失或
 * 异常时一律返回 undefined，由账本新鲜度判定为过期/不可用。
 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { RevisionProvider } from './freshness.js'
import type { EvidenceCoverage, EvidenceRecord, ResourceKind, ResourceStamp } from './types.js'

export const EVALUATION_EVIDENCE_TYPE = 'dsh.modeling.evaluation.evidence'
export const EVALUATION_EVIDENCE_VERSION = 1
export const EVALUATION_EVIDENCE_ROLES = ['observation', 'verdict', 'exceptions'] as const
export type EvaluationEvidenceRole = (typeof EVALUATION_EVIDENCE_ROLES)[number]

export class EvaluationEvidenceError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'EvaluationEvidenceError'
    this.code = code
  }
}

export interface EvaluationEvidenceScope {
  profile: 'web' | 'desktop'
  sessionId: string
  rootId: string
}

export interface EvaluationRevisionSource {
  currentResource(resourceId: string): ResourceStamp | undefined
  currentRuleVersion(taskId: string, kind: string): string | undefined
  isEquivalent?(observed: ResourceStamp, current: ResourceStamp): boolean
}

export interface EvaluationRuleVersionBinding {
  pack_id: string
  version: string
  digest: string
}

export interface EvaluationResourceBinding {
  id: string
  kind: ResourceKind
  revision: number
  generation: number
}

export interface EvaluationExtractorBinding {
  extractor_id: string
  version: string
}

export interface EvaluationEvidenceBinding {
  rule_version: EvaluationRuleVersionBinding
  revisions: { entries: EvaluationResourceBinding[] }
  extractor_versions: EvaluationExtractorBinding[]
  coverage: EvidenceCoverage
  geometry_sha256: string | null
  verdict_digest: string | null
}

export interface EvaluationEvidenceBundle {
  type: typeof EVALUATION_EVIDENCE_TYPE
  version: typeof EVALUATION_EVIDENCE_VERSION
  role: EvaluationEvidenceRole
  digest: string
  payload_json: string
  record: EvidenceRecord
  binding: EvaluationEvidenceBinding
}

export interface RecordedEvaluationEvidence {
  readonly taskId: string
  readonly scope: EvaluationEvidenceScope
  readonly role: EvaluationEvidenceRole
  readonly digest: string
  readonly record: EvidenceRecord
  readonly binding: EvaluationEvidenceBinding
}

export interface EvaluationEvidenceStore {
  readonly scope: EvaluationEvidenceScope
  recordExecution(taskId: string, bundle: unknown): RecordedEvaluationEvidence
  recorded(taskId: string, evidenceId: string): RecordedEvaluationEvidence | undefined
  readonly provider: RevisionProvider
}

const OPAQUE_ID = /^[A-Za-z0-9._:-]+$/
const SHA256 = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PLACEHOLDERS = new Set(['unknown-agent', 'unknown-session'])
const RECORD_FIELDS = [
  'id',
  'kind',
  'ref',
  'digest',
  'resources',
  'ruleVersion',
  'acceptanceVersion',
  'coverage',
]
const BINDING_FIELDS = [
  'rule_version',
  'revisions',
  'extractor_versions',
  'coverage',
  'geometry_sha256',
  'verdict_digest',
]
const BUNDLE_FIELDS = ['type', 'version', 'role', 'digest', 'payload_json', 'record', 'binding']
const VERDICT_STATES = new Set(['pass', 'fail', 'degraded'])
const RESOURCE_KINDS = new Set<ResourceKind>([
  'object',
  'mesh',
  'material',
  'modifier',
  'node_tree',
  'scene_setting',
])

type Raw = Record<string, unknown>

function fail(code: string, message: string): never {
  throw new EvaluationEvidenceError(code, message)
}

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function closedObject(value: unknown, path: string, keys: readonly string[]): Raw {
  if (!isRecord(value)) fail('invalid-type', path + ': expected object')
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) fail('unknown-field', path + ': unknown field ' + key)
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) fail('missing-field', path + ': missing field ' + key)
  }
  return value
}

function opaqueId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !OPAQUE_ID.test(value)) {
    fail('invalid-value', path + ': expected opaque id')
  }
  return value
}

function sha256(value: unknown, path: string): string {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    fail('invalid-value', path + ': expected 64 lowercase hex characters')
  }
  return value
}

function positiveSafe(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail('invalid-value', path + ': expected positive safe integer')
  }
  return value
}

function nonNegativeSafe(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail('invalid-value', path + ': expected non-negative safe integer')
  }
  return value
}

function parseCoverage(value: unknown, path: string): EvidenceCoverage {
  if (value === 'complete' || value === 'partial' || value === 'unavailable') return value
  return fail('invalid-value', path + ': expected complete, partial or unavailable')
}

function parseResourceKind(value: unknown, path: string): ResourceKind {
  if (typeof value !== 'string' || !RESOURCE_KINDS.has(value as ResourceKind)) {
    fail('invalid-value', path + ': expected resource kind')
  }
  return value as ResourceKind
}

function sha256Text(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
}

export function evaluationEvidenceRef(role: EvaluationEvidenceRole, digest: string): string {
  return 'evaluation:' + role + ':v' + EVALUATION_EVIDENCE_VERSION + ':' + sha256(digest, 'digest')
}

function parseRuleVersion(value: unknown, path: string): EvaluationRuleVersionBinding {
  const raw = closedObject(value, path, ['pack_id', 'version', 'digest'])
  return {
    pack_id: opaqueId(raw.pack_id, path + '.pack_id'),
    version: opaqueId(raw.version, path + '.version'),
    digest: sha256(raw.digest, path + '.digest'),
  }
}

function ruleToken(value: EvaluationRuleVersionBinding): string {
  return value.pack_id + ':' + value.version + ':' + value.digest
}

function parseRevisions(value: unknown, path: string): EvaluationResourceBinding[] {
  const raw = closedObject(value, path, ['entries'])
  if (!Array.isArray(raw.entries) || raw.entries.length === 0) {
    fail('invalid-value', path + '.entries: expected non-empty array')
  }
  const entries = raw.entries.map((item, index) => {
    const entryPath = path + '.entries[' + index + ']'
    const entry = closedObject(item, entryPath, ['id', 'kind', 'revision', 'generation'])
    const id = opaqueId(entry.id, entryPath + '.id')
    if (!UUID.test(id)) fail('invalid-value', entryPath + '.id: expected lowercase UUID')
    return {
      id,
      kind: parseResourceKind(entry.kind, entryPath + '.kind'),
      revision: positiveSafe(entry.revision, entryPath + '.revision'),
      generation: nonNegativeSafe(entry.generation, entryPath + '.generation'),
    }
  })
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index - 1].id >= entries[index].id) {
      fail('invalid-binding', path + '.entries: entries must be sorted and unique')
    }
  }
  return entries
}

function parseExtractors(value: unknown, path: string): EvaluationExtractorBinding[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail('invalid-value', path + ': expected non-empty array')
  }
  const items = value.map((item, index) => {
    const itemPath = path + '[' + index + ']'
    const raw = closedObject(item, itemPath, ['extractor_id', 'version'])
    return {
      extractor_id: opaqueId(raw.extractor_id, itemPath + '.extractor_id'),
      version: opaqueId(raw.version, itemPath + '.version'),
    }
  })
  for (let index = 1; index < items.length; index += 1) {
    const previous = items[index - 1].extractor_id + '\0' + items[index - 1].version
    const current = items[index].extractor_id + '\0' + items[index].version
    if (previous >= current)
      fail('invalid-binding', path + ': extractors must be sorted and unique')
  }
  return items
}

function parseBinding(value: unknown): EvaluationEvidenceBinding {
  const raw = closedObject(value, 'binding', BINDING_FIELDS)
  return {
    rule_version: parseRuleVersion(raw.rule_version, 'binding.rule_version'),
    revisions: { entries: parseRevisions(raw.revisions, 'binding.revisions') },
    extractor_versions: parseExtractors(raw.extractor_versions, 'binding.extractor_versions'),
    coverage: parseCoverage(raw.coverage, 'binding.coverage'),
    geometry_sha256:
      raw.geometry_sha256 === null ? null : sha256(raw.geometry_sha256, 'binding.geometry_sha256'),
    verdict_digest:
      raw.verdict_digest === null ? null : sha256(raw.verdict_digest, 'binding.verdict_digest'),
  }
}

function parseRecord(
  value: unknown,
  role: EvaluationEvidenceRole,
  digest: string,
  binding: EvaluationEvidenceBinding,
): EvidenceRecord {
  const raw = closedObject(value, 'record', RECORD_FIELDS)
  const id = opaqueId(raw.id, 'record.id')
  const expectedKind = role === 'observation' ? 'observation' : 'receipt'
  if (raw.kind !== expectedKind) fail('record-mismatch', 'record.kind: expected ' + expectedKind)
  if (raw.ref !== evaluationEvidenceRef(role, digest)) {
    fail('ref-mismatch', 'record.ref: must bind role, version and digest')
  }
  if (sha256(raw.digest, 'record.digest') !== digest) {
    fail('digest-mismatch', 'record.digest: differs from bundle digest')
  }
  const expectedResources = binding.revisions.entries.map((entry) => ({
    resourceId: entry.id,
    kind: entry.kind,
    revision: entry.revision,
    generation: entry.generation,
  }))
  if (!Array.isArray(raw.resources)) fail('invalid-type', 'record.resources: expected array')
  const resources = raw.resources.map((item, index) => {
    const path = 'record.resources[' + index + ']'
    const stamp = closedObject(item, path, ['resourceId', 'kind', 'revision', 'generation'])
    return {
      resourceId: opaqueId(stamp.resourceId, path + '.resourceId'),
      kind: parseResourceKind(stamp.kind, path + '.kind'),
      revision: positiveSafe(stamp.revision, path + '.revision'),
      generation: nonNegativeSafe(stamp.generation, path + '.generation'),
    }
  })
  if (!isDeepStrictEqual(resources, expectedResources)) {
    fail('record-mismatch', 'record.resources: must equal the complete revision vector')
  }
  if (raw.ruleVersion !== ruleToken(binding.rule_version)) {
    fail('record-mismatch', 'record.ruleVersion: must equal the rule pack token')
  }
  const acceptanceVersion = positiveSafe(raw.acceptanceVersion, 'record.acceptanceVersion')
  const coverage = parseCoverage(raw.coverage, 'record.coverage')
  if (coverage !== binding.coverage) fail('record-mismatch', 'record.coverage: must match binding')
  return {
    id,
    kind: expectedKind,
    ref: raw.ref,
    digest,
    resources,
    ruleVersion: raw.ruleVersion,
    acceptanceVersion,
    coverage,
  }
}

function validatePayload(
  role: EvaluationEvidenceRole,
  payload: Raw,
  digest: string,
  binding: EvaluationEvidenceBinding,
): void {
  if (role === 'observation') {
    if (!isDeepStrictEqual(payload.revisions, binding.revisions)) {
      fail('payload-mismatch', 'payload.revisions: differs from binding')
    }
    const coverage = payload.coverage
    if (!isRecord(coverage) || coverage.status !== binding.coverage) {
      fail('payload-mismatch', 'payload.coverage: differs from binding')
    }
    if (
      binding.extractor_versions.length !== 1 ||
      !isDeepStrictEqual(payload.extractor, binding.extractor_versions[0])
    ) {
      fail('payload-mismatch', 'payload.extractor: differs from binding')
    }
    if (binding.geometry_sha256 !== null || binding.verdict_digest !== null) {
      fail('payload-mismatch', 'binding: observation cannot carry geometry or verdict digests')
    }
    return
  }
  if (role === 'verdict') {
    if (!isDeepStrictEqual(payload.rule_version, binding.rule_version)) {
      fail('payload-mismatch', 'payload.rule_version: differs from binding')
    }
    if (!isDeepStrictEqual(payload.revisions, binding.revisions)) {
      fail('payload-mismatch', 'payload.revisions: differs from binding')
    }
    const coverage = payload.coverage
    if (!isRecord(coverage) || coverage.status !== binding.coverage) {
      fail('payload-mismatch', 'payload.coverage: differs from binding')
    }
    if (!isDeepStrictEqual(payload.extractor_versions, binding.extractor_versions)) {
      fail('payload-mismatch', 'payload.extractor_versions: differs from binding')
    }
    if (binding.geometry_sha256 !== null || binding.verdict_digest !== digest) {
      fail('payload-mismatch', 'binding.verdict_digest: must bind content digest')
    }
    if (typeof payload.state !== 'string' || !VERDICT_STATES.has(payload.state)) {
      fail('invalid-value', 'payload.state: unknown verdict state')
    }
    return
  }
  if (binding.geometry_sha256 === null || binding.verdict_digest === null) {
    fail('payload-mismatch', 'binding: exceptions require geometry and verdict digests')
  }
  if (
    payload.geometry_sha256 !== binding.geometry_sha256 ||
    payload.verdict_digest !== binding.verdict_digest
  ) {
    fail('payload-mismatch', 'payload: exception digests differ from binding')
  }
  if (typeof payload.verdict_state !== 'string' || !VERDICT_STATES.has(payload.verdict_state)) {
    fail('invalid-value', 'payload.verdict_state: unknown verdict state')
  }
  if (!Array.isArray(payload.exceptions)) fail('invalid-type', 'payload.exceptions: expected array')
  payload.exceptions.forEach((item, index) => {
    const path = 'payload.exceptions[' + index + ']'
    const entry = closedObject(item, path, ['declaration', 'state', 'reason', 'finding'])
    closedObject(entry.declaration, path + '.declaration', [
      'finding_id',
      'locator',
      'reason',
      'impact',
      'stage',
      'revisions',
      'rule_version',
      'geometry_sha256',
    ])
  })
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item)
  }
  return value
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** 严格解析 Python 6.9 adapter 产出的受信 bundle；未知覆盖字段一律拒绝。 */
export function parseEvaluationEvidenceBundle(value: unknown): EvaluationEvidenceBundle {
  const raw = closedObject(value, 'bundle', BUNDLE_FIELDS)
  if (raw.type !== EVALUATION_EVIDENCE_TYPE) fail('invalid-value', 'bundle.type')
  if (raw.version !== EVALUATION_EVIDENCE_VERSION) fail('invalid-value', 'bundle.version')
  if (
    typeof raw.role !== 'string' ||
    !(EVALUATION_EVIDENCE_ROLES as readonly string[]).includes(raw.role)
  ) {
    fail('invalid-value', 'bundle.role')
  }
  const role = raw.role as EvaluationEvidenceRole
  const digest = sha256(raw.digest, 'bundle.digest')
  if (typeof raw.payload_json !== 'string' || raw.payload_json === '') {
    fail('invalid-type', 'bundle.payload_json: expected non-empty string')
  }
  if (sha256Text(raw.payload_json) !== digest) {
    fail('digest-mismatch', 'bundle.digest: does not match payload_json bytes')
  }
  let payload: unknown
  try {
    payload = JSON.parse(raw.payload_json)
  } catch {
    fail('invalid-payload', 'bundle.payload_json: invalid JSON')
  }
  if (!isRecord(payload)) fail('invalid-type', 'bundle.payload_json: expected object')
  const binding = parseBinding(raw.binding)
  const record = parseRecord(raw.record, role, digest, binding)
  validatePayload(role, payload, digest, binding)
  return deepFreeze({
    type: EVALUATION_EVIDENCE_TYPE,
    version: EVALUATION_EVIDENCE_VERSION,
    role,
    digest,
    payload_json: raw.payload_json,
    record,
    binding,
  })
}

function validScopeId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 256 || value.trim() !== value) return false
  if (PLACEHOLDERS.has(value) || value.includes('/') || value.includes('\\')) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

function parseScope(value: unknown): EvaluationEvidenceScope {
  const raw = closedObject(value, 'scope', ['profile', 'sessionId', 'rootId'])
  if (raw.profile !== 'web' && raw.profile !== 'desktop') {
    fail('invalid-scope', 'scope.profile: expected web or desktop')
  }
  if (!validScopeId(raw.sessionId) || !validScopeId(raw.rootId)) {
    fail('invalid-scope', 'scope: invalid sessionId or rootId')
  }
  return { profile: raw.profile, sessionId: raw.sessionId, rootId: raw.rootId }
}

function parseSource(value: unknown): EvaluationRevisionSource {
  if (
    !isRecord(value) ||
    typeof value.currentResource !== 'function' ||
    typeof value.currentRuleVersion !== 'function'
  ) {
    fail('invalid-source', 'source: requires currentResource and currentRuleVersion')
  }
  return value as unknown as EvaluationRevisionSource
}

function isFullStamp(value: unknown): value is ResourceStamp {
  if (!isRecord(value)) return false
  return (
    typeof value.resourceId === 'string' &&
    UUID.test(value.resourceId) &&
    typeof value.kind === 'string' &&
    RESOURCE_KINDS.has(value.kind as ResourceKind) &&
    typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 1 &&
    typeof value.generation === 'number' &&
    Number.isSafeInteger(value.generation) &&
    value.generation >= 0
  )
}

function cloneStamp(stamp: ResourceStamp): ResourceStamp {
  return {
    resourceId: stamp.resourceId,
    revision: stamp.revision,
    kind: stamp.kind,
    generation: stamp.generation,
  }
}

/** Host 注入的候选 evidence store；不是模型可控制的服务面。 */
export function createEvaluationEvidenceStore(
  scopeInput: unknown,
  sourceInput: unknown,
): EvaluationEvidenceStore {
  const scope = parseScope(scopeInput)
  const source = parseSource(sourceInput)
  const archive = new Map<string, RecordedEvaluationEvidence>()
  const keyOf = (taskId: string, evidenceId: string): string => taskId + '\0' + evidenceId

  function recordExecution(taskIdInput: string, bundleInput: unknown): RecordedEvaluationEvidence {
    const taskId = opaqueId(taskIdInput, 'taskId')
    const bundle = parseEvaluationEvidenceBundle(bundleInput)
    const key = keyOf(taskId, bundle.record.id)
    if (archive.has(key)) fail('duplicate-evidence', 'evidence id already recorded for this task')
    const stored = deepFreeze({
      taskId,
      scope: { ...scope },
      role: bundle.role,
      digest: bundle.digest,
      record: bundle.record,
      binding: bundle.binding,
    })
    archive.set(key, stored)
    return clone(stored)
  }

  function recorded(taskId: string, evidenceId: string): RecordedEvaluationEvidence | undefined {
    if (typeof taskId !== 'string' || typeof evidenceId !== 'string') return undefined
    const found = archive.get(keyOf(taskId, evidenceId))
    return found ? clone(found) : undefined
  }

  const provider: RevisionProvider = {
    resolveEvidence: (taskId, evidenceId) => {
      if (!OPAQUE_ID.test(taskId) || !OPAQUE_ID.test(evidenceId)) return undefined
      const found = archive.get(keyOf(taskId, evidenceId))
      return found ? clone(found.record) : undefined
    },
    currentResource: (resourceId) => {
      try {
        const value: unknown = source.currentResource(resourceId)
        return isFullStamp(value) ? cloneStamp(value) : undefined
      } catch {
        return undefined
      }
    },
    currentRuleVersion: (taskId, kind) => {
      try {
        const value: unknown = source.currentRuleVersion(taskId, kind)
        return typeof value === 'string' && OPAQUE_ID.test(value) ? value : undefined
      } catch {
        return undefined
      }
    },
    ...(typeof source.isEquivalent === 'function'
      ? {
          isEquivalent: (observed: ResourceStamp, current: ResourceStamp): boolean =>
            source.isEquivalent!(cloneStamp(observed), cloneStamp(current)) === true,
        }
      : {}),
  }

  return { scope: { ...scope }, recordExecution, recorded, provider }
}
