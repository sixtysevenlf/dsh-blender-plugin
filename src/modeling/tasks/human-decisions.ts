/**
 * Host 受信用户决定服务：只接受宿主受信来源捕获的真实用户事件，核对当前观察绑定，
 * 在仍有效且匹配时用 Host 私有 RSA 密钥签发短期 DecisionGrant；模型参数与普通 main 自述不能写入。
 */
import { randomUUID } from 'node:crypto'
import {
  buildProtectedDecisionSidecar,
  createDecisionGrant,
  readDecisionBinding,
  readDecisionReference,
  readDecisionRequest,
  type DecisionBinding,
  type DecisionGrantFailure,
  type DecisionGrantIssued,
  type DecisionTrustedKeys,
  type HumanDecisionReference,
  type ProtectedDecisionSidecar,
  type DecisionSigningKey,
} from './decision-grants.js'
import { deriveLedger } from './reducer.js'
import { parseTaskEvent } from './schema.js'
import type { LedgerStore } from './store.js'
import type { HumanDecisionRef as LedgerHumanDecisionRef } from './types.js'

export type HostTarget = 'web' | 'desktop'

/** 与账本 LedgerCaller 结构兼容的本地形状，避免与 service.ts 形成导入环。 */
export interface HostLedgerCaller {
  id: string
  role: 'main' | 'sub'
  parentId?: string
}

export interface HostUserDecisionCapability {
  status: 'available' | 'unavailable'
  target: HostTarget
  reason: string
  highRiskExemption: 'allowed' | 'blocked'
}

export interface TrustedHostUserEvent {
  kind: 'human-decision'
  decision_id: string
  origin_event: string
  outcome: 'accepted' | 'rejected'
  user_id: string
  session_id: string
  task_id: string
  finding_id: string
  geometry_sha256: string
  rule_version: string
  scope: string
  expires_at: number
}

export interface TrustedUserEventSource {
  readonly target: HostTarget
  readonly testOnly?: boolean
  capability(): HostUserDecisionCapability
  install(handler: (event: unknown) => void): () => void
}

export interface DecisionGrantIssuer {
  issueGrant(input: unknown): DecisionGrantIssued | DecisionGrantFailure
  publicKeys(): DecisionTrustedKeys
  rejectUntrustedContext?(): void
}

export interface VerifiedHumanDecisionReference {
  readonly reference: HumanDecisionReference
  readonly ledgerReference: LedgerHumanDecisionRef
  readonly verifiedAt: number
}

export type DecisionReferenceResult =
  { ok: true; verified: VerifiedHumanDecisionReference } | DecisionGrantFailure

export interface DecisionAuditEntry {
  at: number
  action: 'capture' | 'verify' | 'issue'
  outcome: 'accepted' | 'rejected'
  reason: string
  decision_id?: string
  task_id?: string
}

export interface HumanDecisionService extends DecisionGrantIssuer {
  capability(): HostUserDecisionCapability
  verifyReference(input: unknown): DecisionReferenceResult
  matchObservation(
    observation: Omit<DecisionBinding, 'user_id'>,
  ): VerifiedHumanDecisionReference | undefined
  audit(): readonly DecisionAuditEntry[]
  dispose(): void
}

export interface HumanDecisionServiceOptions {
  source: TrustedUserEventSource
  signingKey?: DecisionSigningKey
  ttlSeconds?: number
  now?: () => number
}

interface StoredDecision {
  reference: HumanDecisionReference
  ledgerReference: LedgerHumanDecisionRef
  outcome: 'accepted' | 'rejected'
}

const VERIFIED_REFERENCES = new WeakSet<object>()
const TRUSTED_EVENT_FIELDS = [
  'kind',
  'decision_id',
  'origin_event',
  'outcome',
  'user_id',
  'session_id',
  'task_id',
  'finding_id',
  'geometry_sha256',
  'rule_version',
  'scope',
  'expires_at',
] as const
const VERIFY_INPUT_FIELDS = ['decision_id', 'observation', 'now'] as const
const ISSUE_INPUT_FIELDS = ['request', 'observation', 'now'] as const
const LEDGER_INPUT_FIELDS = ['taskId', 'reference', 'now'] as const
const LEDGER_PROTECTED_FIELDS = new Set([
  'user_accepted',
  'userAccepted',
  'statement',
  'main_statement',
  'owner',
  'approval',
  'decision_grant',
  'decisionGrant',
  'grant',
  'public_key',
  'publicKey',
  'sidecar',
  'text',
])
const LEDGER_ATTEMPT = 'decisionReference'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function fail(
  code: 'modeling_decision_unavailable' | 'modeling_decision_invalid',
  reason: string,
): DecisionGrantFailure {
  return Object.freeze({ ok: false, code, reason })
}

function toLedgerReference(reference: HumanDecisionReference): LedgerHumanDecisionRef {
  return Object.freeze({
    decisionId: reference.decision_id,
    scope: reference.scope,
    sessionId: reference.session_id,
    taskId: reference.task_id,
    fingerprint: reference.geometry_sha256,
  })
}

function readTrustedEvent(value: unknown): {
  outcome: 'accepted' | 'rejected'
  reference: HumanDecisionReference
} | null {
  if (!isRecord(value) || !hasExactKeys(value, TRUSTED_EVENT_FIELDS)) return null
  if (value.kind !== 'human-decision') return null
  if (value.outcome !== 'accepted' && value.outcome !== 'rejected') return null
  const reference = readDecisionReference({
    decision_id: value.decision_id,
    origin_event: value.origin_event,
    user_id: value.user_id,
    session_id: value.session_id,
    task_id: value.task_id,
    finding_id: value.finding_id,
    geometry_sha256: value.geometry_sha256,
    rule_version: value.rule_version,
    scope: value.scope,
    expires_at: value.expires_at,
  })
  return reference ? { outcome: value.outcome, reference } : null
}

function sameBinding(left: DecisionBinding, right: DecisionBinding): boolean {
  return (
    left.user_id === right.user_id &&
    left.session_id === right.session_id &&
    left.task_id === right.task_id &&
    left.finding_id === right.finding_id &&
    left.geometry_sha256 === right.geometry_sha256 &&
    left.rule_version === right.rule_version &&
    left.scope === right.scope
  )
}

export function isVerifiedHumanDecisionReference(
  value: unknown,
): value is VerifiedHumanDecisionReference {
  return typeof value === 'object' && value !== null && VERIFIED_REFERENCES.has(value)
}

class HostHumanDecisionService implements HumanDecisionService {
  readonly #source: TrustedUserEventSource
  readonly #signingKey: DecisionSigningKey | undefined
  readonly #ttlSeconds: number | undefined
  readonly #now: () => number
  readonly #decisions = new Map<string, StoredDecision>()
  readonly #audits: DecisionAuditEntry[] = []
  readonly #uninstall: () => void
  #disposed = false

  constructor(options: HumanDecisionServiceOptions) {
    this.#source = options.source
    this.#signingKey = options.signingKey
    this.#ttlSeconds = options.ttlSeconds
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000))
    this.#uninstall = options.source.install((event) => this.#capture(event))
  }

  capability(): HostUserDecisionCapability {
    if (this.#disposed)
      return {
        status: 'unavailable',
        target: this.#source.target,
        reason: 'disposed',
        highRiskExemption: 'blocked',
      }
    const source = this.#source.capability()
    if (
      source.target !== this.#source.target ||
      source.highRiskExemption !== 'allowed' ||
      source.status !== 'available'
    ) {
      return {
        status: 'unavailable',
        target: this.#source.target,
        reason: source.reason,
        highRiskExemption: 'blocked',
      }
    }
    return source
  }

  rejectUntrustedContext(): void {
    this.#auditReject('issue', 'untrusted_context')
  }

  /** Only installed user events identify a principal. A later refusal supersedes acceptance. */
  matchObservation(
    observation: Omit<DecisionBinding, 'user_id'>,
  ): VerifiedHumanDecisionReference | undefined {
    if (this.capability().status !== 'available') return undefined
    let user: string | undefined
    let match: HumanDecisionReference | undefined
    for (const { reference } of this.#decisions.values()) {
      if (reference.session_id !== observation.session_id) continue
      if (user !== undefined && reference.user_id !== user) {
        this.#auditReject('verify', 'ambiguous_user')
        return undefined
      }
      user = reference.user_id
      if (sameBinding(reference, { ...observation, user_id: user })) match = reference
    }
    if (!match) return undefined
    const result = this.#resolve(match.decision_id, match, this.#now(), 'verify')
    return result.ok ? result.verified : undefined
  }

  publicKeys(): DecisionTrustedKeys {
    const key = this.#signingKey
    if (!key) return Object.freeze({})
    const out: Record<string, typeof key.publicJwk> = {}
    Object.defineProperty(out, key.kid, {
      value: key.publicJwk,
      enumerable: true,
      writable: false,
      configurable: false,
    })
    return Object.freeze(out)
  }

  audit(): readonly DecisionAuditEntry[] {
    return Object.freeze(this.#audits.map((entry) => Object.freeze({ ...entry })))
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#decisions.clear()
    try {
      this.#uninstall()
    } catch {
      /* disposal must not throw */
    }
  }

  verifyReference(input: unknown): DecisionReferenceResult {
    if (!isRecord(input) || !hasExactKeys(input, VERIFY_INPUT_FIELDS)) {
      return this.#reject('verify', 'invalid_input')
    }
    const decisionId = input.decision_id
    const observation = readDecisionBinding(input.observation)
    const now = input.now
    if (
      typeof decisionId !== 'string' ||
      decisionId === '' ||
      !observation ||
      !isSafeInteger(now)
    ) {
      return this.#reject(
        'verify',
        'invalid_input',
        typeof decisionId === 'string' ? decisionId : undefined,
      )
    }
    return this.#resolve(decisionId, observation, now, 'verify')
  }

  issueGrant(input: unknown): DecisionGrantIssued | DecisionGrantFailure {
    if (!isRecord(input) || !hasExactKeys(input, ISSUE_INPUT_FIELDS)) {
      return this.#reject('issue', 'invalid_input')
    }
    const request = readDecisionRequest(input.request)
    const observation = readDecisionBinding(input.observation)
    const now = input.now
    if (!request || !observation || !isSafeInteger(now)) {
      return this.#reject('issue', 'invalid_input', request?.decision_id)
    }
    const resolved = this.#resolve(request.decision_id, observation, now, 'issue')
    if (!resolved.ok) return resolved
    const reference = resolved.verified.reference
    if (request.decision_id !== reference.decision_id || !sameBinding(request, reference)) {
      return this.#reject(
        'issue',
        'request_binding_mismatch',
        request.decision_id,
        reference.task_id,
      )
    }
    const signingKey = this.#signingKey
    if (!signingKey)
      return this.#reject('issue', 'signing_unavailable', request.decision_id, reference.task_id)
    const issued = createDecisionGrant({
      request,
      reference,
      signingKey,
      now,
      ...(this.#ttlSeconds === undefined ? {} : { ttlSeconds: this.#ttlSeconds }),
    })
    if (!issued.ok) {
      return this.#reject('issue', issued.reason, request.decision_id, reference.task_id)
    }
    this.#audits.push({
      at: this.#now(),
      action: 'issue',
      outcome: 'accepted',
      reason: 'issued',
      decision_id: reference.decision_id,
      task_id: reference.task_id,
    })
    return issued
  }

  #capture(event: unknown): void {
    if (this.capability().status !== 'available') {
      this.#auditReject('capture', 'source_unavailable')
      return
    }
    const parsed = readTrustedEvent(event)
    if (!parsed) {
      this.#auditReject('capture', 'invalid_event')
      return
    }
    if (this.#decisions.has(parsed.reference.decision_id)) {
      this.#auditReject(
        'capture',
        'duplicate_decision',
        parsed.reference.decision_id,
        parsed.reference.task_id,
      )
      return
    }
    const stored: StoredDecision = {
      reference: parsed.reference,
      ledgerReference: toLedgerReference(parsed.reference),
      outcome: parsed.outcome,
    }
    this.#decisions.set(parsed.reference.decision_id, stored)
    this.#audits.push({
      at: this.#now(),
      action: 'capture',
      outcome: parsed.outcome === 'accepted' ? 'accepted' : 'rejected',
      reason: parsed.outcome === 'accepted' ? 'captured' : 'user_rejected',
      decision_id: parsed.reference.decision_id,
      task_id: parsed.reference.task_id,
    })
  }

  #resolve(
    decisionId: string,
    observation: DecisionBinding,
    now: number,
    action: 'verify' | 'issue',
  ): DecisionReferenceResult {
    const stored = this.#decisions.get(decisionId)
    if (!stored) return this.#reject(action, 'decision_unavailable', decisionId)
    if (this.capability().status !== 'available')
      return this.#reject(action, 'source_unavailable', decisionId)
    if (stored.outcome !== 'accepted') {
      return this.#reject(action, 'user_rejected', decisionId, stored.reference.task_id)
    }
    if (now >= stored.reference.expires_at) {
      return this.#reject(action, 'decision_expired', decisionId, stored.reference.task_id)
    }
    if (!sameBinding(stored.reference, observation)) {
      return this.#reject(action, 'binding_mismatch', decisionId, stored.reference.task_id)
    }
    const verified: VerifiedHumanDecisionReference = Object.freeze({
      reference: stored.reference,
      ledgerReference: stored.ledgerReference,
      verifiedAt: now,
    })
    VERIFIED_REFERENCES.add(verified)
    return Object.freeze({ ok: true, verified })
  }

  #auditReject(
    action: DecisionAuditEntry['action'],
    reason: string,
    decisionId?: string,
    taskId?: string,
  ): void {
    this.#audits.push({
      at: this.#now(),
      action,
      outcome: 'rejected',
      reason,
      ...(decisionId ? { decision_id: decisionId } : {}),
      ...(taskId ? { task_id: taskId } : {}),
    })
  }

  #reject(
    action: DecisionAuditEntry['action'],
    reason: string,
    decisionId?: string,
    taskId?: string,
  ): DecisionGrantFailure {
    this.#auditReject(action, reason, decisionId, taskId)
    const code =
      reason === 'decision_unavailable' ||
      reason === 'user_rejected' ||
      reason === 'decision_expired' ||
      reason === 'signing_unavailable' ||
      reason === 'source_unavailable'
        ? 'modeling_decision_unavailable'
        : 'modeling_decision_invalid'
    return fail(code, reason)
  }
}

export function createHumanDecisionService(
  options: HumanDecisionServiceOptions,
): HumanDecisionService {
  if (
    !isRecord(options) ||
    !isRecord(options.source) ||
    typeof options.source.install !== 'function'
  ) {
    throw new Error('human decision service requires a trusted user event source')
  }
  return new HostHumanDecisionService(options)
}

export function sidecarFromDecisionService(
  service: DecisionGrantIssuer,
  issued: DecisionGrantIssued | DecisionGrantFailure | null,
): ProtectedDecisionSidecar {
  return buildProtectedDecisionSidecar(issued?.ok ? issued : null, service.publicKeys())
}

function isLedgerCaller(value: unknown): value is HostLedgerCaller {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || value.id.trim() === '') return false
  return value.role === 'main' || value.role === 'sub'
}

function ledgerRejection(
  store: LedgerStore,
  events: readonly unknown[],
  caller: HostLedgerCaller,
  taskId: string,
  exists: boolean,
  errorFactory: (code: string, message: string) => Error,
  code: string,
  reason: string,
): Error {
  if (exists) {
    store.append({
      seq: events.length,
      id: randomUUID(),
      at: Date.now(),
      actor: { id: caller.id, role: caller.role },
      type: 'attempt/rejected',
      taskId,
      attempted: LEDGER_ATTEMPT,
      reason,
    })
  }
  return errorFactory(code, reason)
}

export function recordHostDecisionReference(
  store: LedgerStore,
  caller: HostLedgerCaller,
  input: unknown,
  errorFactory: (code: string, message: string) => Error,
): void {
  if (!isLedgerCaller(caller)) throw errorFactory('unknown-actor', 'invalid ledger caller')
  const outcome = store.transaction(() => {
    const events = store.read()
    const ledger = deriveLedger(events)
    const raw = isRecord(input) ? input : {}
    const taskId = typeof raw.taskId === 'string' && raw.taskId.trim() !== '' ? raw.taskId : ''
    const exists = taskId !== '' && Object.hasOwn(ledger.tasks, taskId)
    const reject = (code: string, reason: string): Error =>
      ledgerRejection(store, events, caller, taskId, exists, errorFactory, code, reason)
    if (!isRecord(input) || !hasExactKeys(input, LEDGER_INPUT_FIELDS)) {
      return reject('modeling_decision_invalid', 'invalid_input')
    }
    if (Object.keys(input).some((key) => LEDGER_PROTECTED_FIELDS.has(key))) {
      return reject('modeling_decision_invalid', 'invalid_input')
    }
    if (taskId === '') return errorFactory('task-not-found', 'task id is required')
    if (caller.role !== 'main') return reject('modeling_decision_invalid', 'main_only')
    const first = events.find((event) => event.type === 'task/created')
    if (first && (first.actor.role !== 'main' || first.actor.id !== caller.id)) {
      return reject('modeling_decision_invalid', 'forbidden')
    }
    if (!exists) return errorFactory('task-not-found', 'task does not exist: ' + taskId)
    const now = input.now === undefined ? Math.floor(Date.now() / 1000) : input.now
    if (!isSafeInteger(now)) return reject('modeling_decision_invalid', 'invalid_input')
    const reference = input.reference
    if (!isVerifiedHumanDecisionReference(reference)) {
      return reject('modeling_decision_invalid', 'untrusted_decision_reference')
    }
    if (reference.reference.task_id !== taskId) {
      return reject('modeling_decision_invalid', 'task_mismatch')
    }
    if (now >= reference.reference.expires_at) {
      return reject('modeling_decision_unavailable', 'decision_expired')
    }
    const event = parseTaskEvent({
      seq: events.length,
      id: randomUUID(),
      at: Date.now(),
      actor: { id: caller.id, role: caller.role },
      type: 'decision/referenced',
      taskId,
      decision: reference.ledgerReference,
    })
    store.append(event)
    return null
  })
  if (outcome) throw outcome
}
