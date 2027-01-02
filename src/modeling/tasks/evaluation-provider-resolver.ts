/**
 * 1.23 评估证据作用域分发：按受信的 (profile, sessionId, rootId) 复用既有
 * createEvaluationEvidenceStore 的独立档案，向任务调用桥与只读传输提供同一作用域的
 * RevisionProvider。未登记的作用域不创建空档案；来源每次通过 sourceFor 动态重查，
 * 缺失、畸形或异常即失效，绝不回退缓存，也不从 SQLite 或调用入参回填。
 */
import {
  EvaluationEvidenceError,
  createEvaluationEvidenceStore,
  type EvaluationEvidenceScope,
  type EvaluationEvidenceStore,
  type EvaluationRevisionSource,
  type RecordedEvaluationEvidence,
} from './evaluation-evidence.js'
import type { DeliveryProjectionContext } from './delivery-gate-types.js'
import type { RecoveryProvider } from './rollup.js'
import type { RecoveryLedgerLocator } from './types.js'

export interface EvaluationProviderResolver {
  invalidateScene?(): void
  bindRecoveryLedger?(locate: RecoveryLedgerLocator): void
  providerFor(scope: EvaluationEvidenceScope): RecoveryProvider | undefined
  resolveForCall?(
    scope: EvaluationEvidenceScope,
    exec: unknown,
  ): Promise<RecoveryProvider | undefined>
  deliveryFor?(scope: EvaluationEvidenceScope): DeliveryProjectionContext | undefined
  recordExecution(
    scope: EvaluationEvidenceScope,
    taskId: string,
    bundle: unknown,
  ): RecordedEvaluationEvidence
  clear(): void
}

export type TaskProviderInput = RecoveryProvider | EvaluationProviderResolver
export interface TaskProviderSelection {
  recovery: RecoveryProvider
  resolver: EvaluationProviderResolver | undefined
}

/** 任务调用与只读传输共用的失败关闭适配；不回退旧 provider，也不读取任何缓存。 */
const FAIL_CLOSED_PROVIDER: RecoveryProvider = Object.freeze({
  resolveEvidence: () => undefined,
  currentResource: () => undefined,
  currentRuleVersion: () => undefined,
})
function isRecoveryProvider(candidate: unknown): candidate is RecoveryProvider {
  if (!isRecord(candidate)) return false
  return (
    typeof candidate.resolveEvidence === 'function' &&
    typeof candidate.currentResource === 'function' &&
    typeof candidate.currentRuleVersion === 'function'
  )
}
function isEvaluationResolver(candidate: unknown): candidate is EvaluationProviderResolver {
  if (!isRecord(candidate)) return false
  return (
    typeof candidate.providerFor === 'function' &&
    typeof candidate.recordExecution === 'function' &&
    typeof candidate.clear === 'function'
  )
}
export function selectTaskProvider(provider: TaskProviderInput | undefined): TaskProviderSelection {
  if (!isRecord(provider)) {
    return { recovery: FAIL_CLOSED_PROVIDER, resolver: undefined }
  }
  const resolverLike =
    typeof provider.providerFor === 'function' ||
    typeof provider.recordExecution === 'function' ||
    typeof provider.clear === 'function'
  if (resolverLike) {
    return isEvaluationResolver(provider)
      ? { recovery: FAIL_CLOSED_PROVIDER, resolver: provider }
      : { recovery: FAIL_CLOSED_PROVIDER, resolver: undefined }
  }
  return {
    recovery: isRecoveryProvider(provider) ? provider : FAIL_CLOSED_PROVIDER,
    resolver: undefined,
  }
}
function scopeForVerifiedIdentity(identity: {
  profile: 'web' | 'desktop'
  rootId: string
}): EvaluationEvidenceScope {
  return { profile: identity.profile, sessionId: identity.rootId, rootId: identity.rootId }
}
function providerForScope(
  resolver: EvaluationProviderResolver,
  scope: EvaluationEvidenceScope,
): RecoveryProvider {
  let resolved: unknown
  try {
    resolved = resolver.providerFor(scope)
  } catch {
    return FAIL_CLOSED_PROVIDER
  }
  return isRecoveryProvider(resolved) ? resolved : FAIL_CLOSED_PROVIDER
}
export function providerForIdentity(
  resolver: EvaluationProviderResolver | undefined,
  fallback: RecoveryProvider,
  identity: { profile: 'web' | 'desktop'; rootId: string },
): RecoveryProvider {
  if (!resolver) return fallback
  return providerForScope(resolver, scopeForVerifiedIdentity(identity))
}
export function hasResolveForCallHook(resolver: EvaluationProviderResolver | undefined): boolean {
  if (!resolver) return false
  try {
    return resolver.resolveForCall !== undefined
  } catch {
    return true
  }
}
/** 仅为当前这次账本调用按真实 exec 解析 provider；缺失、抛错或畸形一律失败关闭，不回退 providerFor/旧 provider。 */
export async function providerForCall(
  resolver: EvaluationProviderResolver,
  identity: { profile: 'web' | 'desktop'; rootId: string },
  exec: unknown,
): Promise<RecoveryProvider> {
  const scope = scopeForVerifiedIdentity(identity)
  let hook: unknown
  try {
    hook = resolver.resolveForCall
  } catch {
    return FAIL_CLOSED_PROVIDER
  }
  if (typeof hook !== 'function') return FAIL_CLOSED_PROVIDER
  let resolved: unknown
  try {
    resolved = await hook.call(resolver, scope, exec)
  } catch {
    return FAIL_CLOSED_PROVIDER
  }
  return isRecoveryProvider(resolved) ? resolved : FAIL_CLOSED_PROVIDER
}

type ScopeResult =
  { ok: true; scope: EvaluationEvidenceScope } | { ok: false; code: string; message: string }

const PLACEHOLDERS = new Set(['unknown-agent', 'unknown-session'])
const SCOPE_FIELDS = ['profile', 'sessionId', 'rootId'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(code: string, message: string): never {
  throw new EvaluationEvidenceError(code, message)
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

function validateScope(value: unknown): ScopeResult {
  if (!isRecord(value)) {
    return { ok: false, code: 'invalid-type', message: 'scope: expected object' }
  }
  for (const key of Object.keys(value)) {
    if (!(SCOPE_FIELDS as readonly string[]).includes(key)) {
      return { ok: false, code: 'unknown-field', message: 'scope: unknown field ' + key }
    }
  }
  for (const key of SCOPE_FIELDS) {
    if (!Object.hasOwn(value, key)) {
      return { ok: false, code: 'missing-field', message: 'scope: missing field ' + key }
    }
  }
  const profile = value.profile
  const sessionId = value.sessionId
  const rootId = value.rootId
  if (profile !== 'web' && profile !== 'desktop') {
    return {
      ok: false,
      code: 'invalid-scope',
      message: 'scope.profile: expected web or desktop',
    }
  }
  if (!validScopeId(sessionId) || !validScopeId(rootId)) {
    return { ok: false, code: 'invalid-scope', message: 'scope: invalid sessionId or rootId' }
  }
  return { ok: true, scope: { profile, sessionId, rootId } }
}

function scopeKey(scope: EvaluationEvidenceScope): string {
  return JSON.stringify([scope.profile, scope.sessionId, scope.rootId])
}

function isSource(value: unknown): value is EvaluationRevisionSource {
  return (
    isRecord(value) &&
    typeof value.currentResource === 'function' &&
    typeof value.currentRuleVersion === 'function'
  )
}

interface ScopeEntry {
  store: EvaluationEvidenceStore
}

export function createEvaluationProviderResolver(
  sourceFor: (scope: EvaluationEvidenceScope) => EvaluationRevisionSource | undefined,
): EvaluationProviderResolver {
  if (typeof sourceFor !== 'function') {
    fail('invalid-source', 'sourceFor: expected function')
  }
  const entries = new Map<string, ScopeEntry>()

  function currentSource(scope: EvaluationEvidenceScope): EvaluationRevisionSource | undefined {
    let value: unknown
    try {
      value = sourceFor({ ...scope })
    } catch {
      return undefined
    }
    return isSource(value) ? value : undefined
  }

  function dynamicSource(scope: EvaluationEvidenceScope): EvaluationRevisionSource {
    return {
      currentResource: (resourceId) => currentSource(scope)?.currentResource(resourceId),
      currentRuleVersion: (taskId, kind) => currentSource(scope)?.currentRuleVersion(taskId, kind),
      isEquivalent: (observed, current) => {
        const source = currentSource(scope)
        if (!source || typeof source.isEquivalent !== 'function') return false
        return source.isEquivalent(observed, current) === true
      },
    }
  }

  function providerFor(scopeInput: EvaluationEvidenceScope): RecoveryProvider | undefined {
    const parsed = validateScope(scopeInput)
    if (!parsed.ok) return undefined
    const scope = parsed.scope
    const key = scopeKey(scope)
    const entry = entries.get(key)
    if (!entry || !currentSource(scope)) return undefined
    const base = entry.store.provider
    return {
      resolveEvidence: (taskId, evidenceId) =>
        entries.get(key) === entry && currentSource(scope)
          ? base.resolveEvidence(taskId, evidenceId)
          : undefined,
      currentResource: (resourceId) =>
        entries.get(key) === entry ? base.currentResource(resourceId) : undefined,
      currentRuleVersion: (taskId, kind) =>
        entries.get(key) === entry ? base.currentRuleVersion(taskId, kind) : undefined,
      isEquivalent: (observed, current) =>
        entries.get(key) === entry && base.isEquivalent?.(observed, current) === true,
    }
  }

  function recordExecution(
    scopeInput: EvaluationEvidenceScope,
    taskId: string,
    bundle: unknown,
  ): RecordedEvaluationEvidence {
    const parsed = validateScope(scopeInput)
    if (!parsed.ok) fail(parsed.code, parsed.message)
    const scope = parsed.scope
    if (!currentSource(scope)) {
      fail('invalid-source', 'source: requires currentResource and currentRuleVersion')
    }
    const key = scopeKey(scope)
    const existing = entries.get(key)
    if (existing) return existing.store.recordExecution(taskId, bundle)
    const store = createEvaluationEvidenceStore(scope, dynamicSource(scope))
    const recorded = store.recordExecution(taskId, bundle)
    entries.set(key, { store })
    return recorded
  }

  function clear(): void {
    entries.clear()
  }

  return { providerFor, recordExecution, clear }
}
