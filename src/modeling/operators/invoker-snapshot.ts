/**
 * 建模算子 Host 输入快照：严格 JSON 深拷贝、受信上下文事实归一化与受保护参数剥离。
 * 只接受可验证的纯数据；危险键、访问器、非纯对象、循环、深度或数值越界一律失败关闭。
 */
import type { ProtectedDecisionSidecar } from '../tasks/decision-grants.js'
import { deepFreeze, isPlainRecord } from './registry.js'
import { isNonBlank, type OperatorTrustedContext } from './receipt-recovery.js'

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type JsonRecord = { [key: string]: JsonValue }
export type SnapshotResult = { ok: true; value: JsonValue } | { ok: false }
export interface InvokerTrustedContext extends OperatorTrustedContext {
  decision: null
}
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_DEPTH = 64
export const PROTECTED_DECISION_SIDECAR = Symbol('dsh.modeling.protectedDecisionSidecar')
const PROTECTED_ARG_KEYS = new Set(
  (
    'decision_grant decisionGrant grant grant_token grantToken human_decision humanDecision ' +
    'decision decision_id request_sha256 public_key publicKey public_keys publicKeys ' +
    'verification_key verificationKey verification_keys verificationKeys alg kid typ iss aud ' +
    'sidecar decision_sidecar decisionSidecar trusted_context trustedContext user_accepted ' +
    'userAccepted decision_context decisionContext trustedDecision evaluation_context'
  ).split(' '),
)
export function readProtectedDecisionSidecar(context: unknown): ProtectedDecisionSidecar | null {
  if (typeof context !== 'object' || context === null) return null
  const descriptor = Object.getOwnPropertyDescriptor(context, PROTECTED_DECISION_SIDECAR)
  return descriptor && 'value' in descriptor ? (descriptor.value as ProtectedDecisionSidecar) : null
}
export function isJsonRecord(value: JsonValue): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function snapshotJson(value: unknown, stack = new Set<object>(), depth = 0): SnapshotResult {
  if (depth > MAX_DEPTH) return { ok: false }
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return { ok: true, value }
  if (typeof value === 'number')
    return Number.isFinite(value) &&
      !Object.is(value, -0) &&
      Math.abs(value) <= Number.MAX_SAFE_INTEGER
      ? { ok: true, value }
      : { ok: false }
  if (typeof value !== 'object' || stack.has(value)) return { ok: false }
  stack.add(value)
  try {
    return Array.isArray(value)
      ? snapshotArray(value, stack, depth)
      : snapshotRecord(value, stack, depth)
  } catch {
    return { ok: false }
  } finally {
    stack.delete(value)
  }
}
function snapshotArray(value: unknown[], stack: Set<object>, depth: number): SnapshotResult {
  if (Object.getPrototypeOf(value) !== Array.prototype) return { ok: false }
  if (Reflect.ownKeys(value).length !== value.length + 1) return { ok: false }
  const out: JsonValue[] = []
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return { ok: false }
    const item = snapshotJson(descriptor.value, stack, depth + 1)
    if (!item.ok) return { ok: false }
    out.push(item.value)
  }
  return { ok: true, value: out }
}
function snapshotRecord(value: object, stack: Set<object>, depth: number): SnapshotResult {
  if (!isPlainRecord(value)) return { ok: false }
  if (Object.getPrototypeOf(value) !== Object.prototype) return { ok: false }
  if (Object.getOwnPropertySymbols(value).length > 0) return { ok: false }
  if (Object.getOwnPropertyNames(value).length !== Object.keys(value).length) return { ok: false }
  const out: JsonRecord = {}
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) return { ok: false }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return { ok: false }
    const child = snapshotJson(descriptor.value, stack, depth + 1)
    if (!child.ok) return { ok: false }
    out[key] = child.value
  }
  return { ok: true, value: out }
}
/** 受限助手：await 前捕获并冻结建模输入，复用严格 JSON 快照，不做静默消毒。 */
export function snapshotModelingInput(value: unknown): Readonly<Record<string, unknown>> | null {
  const snapshot = snapshotJson(value)
  if (!snapshot.ok || !isJsonRecord(snapshot.value)) return null
  return deepFreeze(snapshot.value) as unknown as Readonly<Record<string, unknown>>
}
function snapshotCaller(value: unknown): OperatorTrustedContext['caller'] {
  if (!isPlainRecord(value)) return null
  const id = value.id
  const role = value.role
  return isNonBlank(id) && (role === 'main' || role === 'sub') ? { id, role } : null
}
function snapshotSession(value: unknown): OperatorTrustedContext['session'] {
  if (!isPlainRecord(value) || !isNonBlank(value.id)) return null
  return { id: value.id, active: value.active === true, authorized: value.authorized === true }
}
function snapshotScope(value: unknown): OperatorTrustedContext['scope'] {
  if (!isPlainRecord(value) || !isNonBlank(value.id)) return null
  if (value.kind === 'exclusive') return { id: value.id, kind: 'exclusive' }
  if (value.kind !== 'resources' || !Array.isArray(value.resources)) return null
  const resources: string[] = []
  for (const entry of value.resources) {
    if (!isNonBlank(entry)) return null
    resources.push(entry)
  }
  return { id: value.id, kind: 'resources', resources }
}
function snapshotCheckpoint(value: unknown): OperatorTrustedContext['checkpoint'] {
  if (!isPlainRecord(value)) return null
  const { id, identity, digest, verified } = value
  if (!isNonBlank(id) || !isNonBlank(identity) || !isNonBlank(digest)) return null
  return typeof verified === 'boolean' ? { id, verified, identity, digest } : null
}
function snapshotVerifier(value: unknown): OperatorTrustedContext['verifyRestoration'] {
  return typeof value === 'function'
    ? (value as NonNullable<OperatorTrustedContext['verifyRestoration']>)
    : null
}
export function stripProtectedArgs(value: unknown): unknown {
  if (!isPlainRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (PROTECTED_ARG_KEYS.has(key)) continue
    const child = value[key]
    out[key] = key === 'modeling' ? stripProtectedArgs(child) : child
  }
  return out
}
export function snapshotContext(context: unknown): InvokerTrustedContext {
  return snapshotInvocation(context).trusted
}

/** Keep the refusal audit bit private to the invoker, never in a handler's trusted facts. */
export function snapshotInvocation(context: unknown) {
  const empty: InvokerTrustedContext = {
    caller: null,
    session: null,
    scope: null,
    checkpoint: null,
    verifyRestoration: null,
    decision: null,
  }
  try {
    if (!isPlainRecord(context)) return { trusted: empty, reportedDecision: false }
    const reportedDecision =
      Object.hasOwn(context, 'decision') || Object.hasOwn(context, 'trustedDecision')
    const trusted: InvokerTrustedContext = {
      caller: snapshotCaller(context.caller),
      session: snapshotSession(context.session),
      scope: snapshotScope(context.scope),
      checkpoint: snapshotCheckpoint(context.checkpoint),
      verifyRestoration: snapshotVerifier(context.verifyRestoration),
      decision: null,
    }
    return { trusted, reportedDecision }
  } catch {
    return { trusted: empty, reportedDecision: false }
  }
}
