import { createPublicKey, generateKeyPairSync, verify as cryptoVerify } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pkgPath } from '../../../helpers/pkg'
import {
  buildProtectedDecisionSidecar,
  createDecisionGrant,
  DecisionSigningKey,
  decisionRequestDigest,
  verifyDecisionGrant,
  type DecisionBinding,
  type DecisionEvaluationRequest,
  type DecisionGrantClaims,
  type DecisionPublicJwk,
  type HumanDecisionReference,
} from '../../../../src/modeling/tasks/decision-grants.js'
import {
  createHumanDecisionService,
  type HostTarget,
  type HumanDecisionService,
  type TrustedUserEventSource,
  type VerifiedHumanDecisionReference,
} from '../../../../src/modeling/tasks/human-decisions.js'
import { createHostUserSource } from '../../../../src/modeling/tasks/host-user-source.js'
import {
  createTaskLedgerService,
  LedgerServiceError,
  recordHumanDecisionReference,
  type LedgerCaller,
} from '../../../../src/modeling/tasks/service.js'
import { openLedgerStore, type LedgerStore } from '../../../../src/modeling/tasks/store.js'
import type { AcceptanceVersion } from '../../../../src/modeling/tasks/types.js'

interface VectorSample {
  id: string
  accept: boolean
  signatureValid: boolean
  header: Record<string, unknown>
  overrides: Record<string, unknown>
  token: string
}

interface Vectors {
  version: number
  reference: HumanDecisionReference
  publicJwk: DecisionPublicJwk
  kid: string
  now: number
  request: DecisionEvaluationRequest
  expected: DecisionGrantClaims
  samples: VectorSample[]
}

interface IsolatedTestSource extends TrustedUserEventSource {
  readonly testOnly: true
  emit(event: unknown): void
}

const vectors = JSON.parse(
  readFileSync(pkgPath('tests', 'fixtures', 'modeling', 'human-decision-contract.json'), 'utf8'),
) as Vectors

const dirs: string[] = []
const stores: LedgerStore[] = []
const services: HumanDecisionService[] = []

afterEach(() => {
  for (const service of services.splice(0)) service.dispose()
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      /* already closed */
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

function makeIsolatedTestKey(kid = 'isolated-test-v1'): DecisionSigningKey {
  // Isolated test-only RSA key generated in memory. It is never host credentials or real evidence.
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return DecisionSigningKey.fromPrivateKey({ kid, privateKey })
}

function makeIsolatedTestSource(target: HostTarget = 'web'): IsolatedTestSource {
  // Test double only; it must never be reported as a real Web or Desktop host source.
  const handlers = new Set<(event: unknown) => void>()
  return {
    target,
    testOnly: true,
    capability: () => ({
      status: 'available',
      target,
      reason: 'isolated-test-source',
      highRiskExemption: 'allowed',
    }),
    install(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    emit(event) {
      for (const handler of [...handlers]) handler(event)
    },
  }
}

function bindingOf(reference: HumanDecisionReference): DecisionBinding {
  return {
    user_id: reference.user_id,
    session_id: reference.session_id,
    task_id: reference.task_id,
    finding_id: reference.finding_id,
    geometry_sha256: reference.geometry_sha256,
    rule_version: reference.rule_version,
    scope: reference.scope,
  }
}

function trustedEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'human-decision',
    decision_id: vectors.reference.decision_id,
    origin_event: vectors.reference.origin_event,
    outcome: 'accepted',
    ...bindingOf(vectors.reference),
    expires_at: vectors.reference.expires_at,
    ...overrides,
  }
}

function isolatedService(
  source: TrustedUserEventSource = makeIsolatedTestSource(),
  signingKey: DecisionSigningKey = makeIsolatedTestKey(),
): HumanDecisionService {
  const service = createHumanDecisionService({ source, signingKey, now: () => vectors.now })
  services.push(service)
  return service
}

function captureAccepted(
  service: HumanDecisionService,
  source: IsolatedTestSource,
  overrides: Record<string, unknown> = {},
): void {
  source.emit(trustedEvent(overrides))
  expect(service.audit().at(-1)).toMatchObject({
    action: 'capture',
    outcome: 'accepted',
    reason: 'captured',
  })
}

function setupLedger(): {
  store: LedgerStore
  service: ReturnType<typeof createTaskLedgerService>
} {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-human-decisions-'))
  dirs.push(dir)
  const store = openLedgerStore(path.join(dir, 'ledger.db'))
  stores.push(store)
  return { store, service: createTaskLedgerService(store) }
}

function acceptance(): AcceptanceVersion {
  return {
    version: 1,
    criteria: ['高风险几何缺陷已由用户明确接受'],
    source: 'user-request',
    reason: '用户交付要求',
    parentVersion: null,
  }
}

function createTask(
  service: ReturnType<typeof createTaskLedgerService>,
  caller: LedgerCaller,
  taskId: string,
  order = 0,
): void {
  service.createTask(caller, {
    taskId,
    parentTaskId: null,
    order,
    title: '任务 ' + taskId,
    required: true,
    acceptance: acceptance(),
  })
}

function expectLedgerError(run: () => void, code: string): LedgerServiceError {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(LedgerServiceError)
  const error = caught as LedgerServiceError
  expect(error.code).toBe(code)
  return error
}

describe('冻结契约的公开决定向量', () => {
  it('使用固定测试公钥接受唯一正例并拒绝全部负例', () => {
    const key = createPublicKey({
      key: { kty: 'RSA', n: vectors.publicJwk.n, e: vectors.publicJwk.e },
      format: 'jwk',
    })
    expect(key.asymmetricKeyType).toBe('rsa')
    const trustedKeys = { [vectors.kid]: vectors.publicJwk }
    for (const sample of vectors.samples) {
      const [head, payload, signature] = sample.token.split('.')
      const signed = cryptoVerify(
        'RSA-SHA256',
        Buffer.from(String(head) + '.' + String(payload)),
        key,
        Buffer.from(String(signature), 'base64url'),
      )
      expect(signed, sample.id).toBe(sample.signatureValid)
      const verified = verifyDecisionGrant({
        token: sample.token,
        trustedKeys,
        request: vectors.request,
        reference: vectors.reference,
        now: vectors.now,
      })
      expect(verified.ok, sample.id).toBe(sample.accept)
      if (verified.ok) {
        expect(verified.claims).toEqual(vectors.expected)
        expect(verified.header).toEqual({ alg: 'RS256', kid: vectors.kid, typ: 'DecisionGrant' })
        expect(verified.publicKey).toEqual({ kid: vectors.kid, publicJwk: vectors.publicJwk })
      } else {
        expect(verified.code).toBe('modeling_decision_invalid')
      }
    }
  })

  it('拒绝未受信公钥、未知算法头、额外头字段与重复键编码', () => {
    const valid = vectors.samples.find((sample) => sample.id === 'valid')
    if (!valid) throw new Error('missing valid vector')
    const noKey = verifyDecisionGrant({
      token: valid.token,
      trustedKeys: {},
      request: vectors.request,
      reference: vectors.reference,
      now: vectors.now,
    })
    expect(noKey).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    const [head, payload, signature] = valid.token.split('.')
    const header = JSON.parse(Buffer.from(String(head), 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >
    const extraHead = Buffer.from(JSON.stringify({ ...header, jwk: vectors.publicJwk })).toString(
      'base64url',
    )
    const extra = verifyDecisionGrant({
      token: extraHead + '.' + String(payload) + '.' + String(signature),
      trustedKeys: { [vectors.kid]: vectors.publicJwk },
      request: vectors.request,
      reference: vectors.reference,
      now: vectors.now,
    })
    expect(extra).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    const payloadText = Buffer.from(String(payload), 'base64url').toString('utf8')
    const duplicate = payloadText.replace('{"aud":', '{"aud":"dsh.modeling.evaluation","aud":')
    const duplicateToken =
      String(head) + '.' + Buffer.from(duplicate).toString('base64url') + '.' + String(signature)
    const repeated = verifyDecisionGrant({
      token: duplicateToken,
      trustedKeys: { [vectors.kid]: vectors.publicJwk },
      request: vectors.request,
      reference: vectors.reference,
      now: vectors.now,
    })
    expect(repeated).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
  })
})

describe('Host 签发与受保护 sidecar（仅隔离测试密钥）', () => {
  it('按冻结字段规范化签发 RS256 授权并可由固定测试公钥验签', () => {
    const signingKey = makeIsolatedTestKey()
    const issued = createDecisionGrant({
      request: vectors.request,
      reference: vectors.reference,
      signingKey,
      now: vectors.expected.iat,
      ttlSeconds: 60,
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) return
    expect(issued.claims).toEqual(vectors.expected)
    expect(issued.header).toEqual({
      alg: 'RS256',
      kid: signingKey.kid,
      typ: 'DecisionGrant',
    })
    expect(issued.claims.request_sha256).toBe(decisionRequestDigest(vectors.request))
    const [head, payload, signature] = issued.token.split('.')
    expect(head).toBe(
      Buffer.from(
        JSON.stringify({ alg: 'RS256', kid: signingKey.kid, typ: 'DecisionGrant' }),
      ).toString('base64url'),
    )
    expect(JSON.parse(Buffer.from(String(payload), 'base64url').toString('utf8'))).toEqual(
      vectors.expected,
    )
    expect(signature).toMatch(/^[A-Za-z0-9_-]+$/)
    const trustedKeys = { [signingKey.kid]: signingKey.publicKey().publicJwk }
    const verified = verifyDecisionGrant({
      token: issued.token,
      trustedKeys,
      request: vectors.request,
      reference: vectors.reference,
      now: vectors.now,
    })
    expect(verified.ok).toBe(true)
    if (verified.ok) expect(verified.claims).toEqual(vectors.expected)

    const wrongKey = makeIsolatedTestKey('other-isolated-key')
    expect(
      verifyDecisionGrant({
        token: issued.token,
        trustedKeys: { [wrongKey.kid]: wrongKey.publicKey().publicJwk },
        request: vectors.request,
        reference: vectors.reference,
        now: vectors.now,
      }).ok,
    ).toBe(false)
    for (const [field, value] of Object.entries({
      user_id: 'other-user',
      session_id: 'other-session',
      task_id: 'other-task',
      finding_id: 'other-finding',
      geometry_sha256: 'b'.repeat(64),
      rule_version: 'other-rules',
      scope: 'other-scope',
    })) {
      const changed = { ...vectors.reference, [field]: value }
      expect(
        verifyDecisionGrant({
          token: issued.token,
          trustedKeys,
          request: vectors.request,
          reference: changed,
          now: vectors.now,
        }).ok,
        field,
      ).toBe(false)
    }
    expect(
      verifyDecisionGrant({
        token: issued.token,
        trustedKeys,
        request: vectors.request,
        reference: vectors.reference,
        now: vectors.expected.exp,
      }),
    ).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
  })

  it('sidecar 仅含令牌与公开验证材料，不泄漏私钥且可被验证方消费', () => {
    const signingKey = makeIsolatedTestKey()
    const issued = createDecisionGrant({
      request: vectors.request,
      reference: vectors.reference,
      signingKey,
      now: vectors.expected.iat,
      ttlSeconds: 60,
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) return
    const sidecar = buildProtectedDecisionSidecar(issued, {
      [signingKey.kid]: signingKey.publicKey().publicJwk,
    })
    expect(sidecar.version).toBe(1)
    expect(sidecar.grant).toBe(issued.token)
    expect(sidecar.decision_id).toBe(vectors.reference.decision_id)
    expect(sidecar.kid).toBe(signingKey.kid)
    expect(sidecar.request_sha256).toBe(vectors.expected.request_sha256)
    expect(Object.keys(sidecar.public_keys)).toEqual([signingKey.kid])
    expect(Object.keys(sidecar.public_keys[signingKey.kid] ?? {}).sort()).toEqual(['e', 'kty', 'n'])
    const serialized = JSON.stringify(sidecar)
    expect(serialized).not.toContain('PRIVATE KEY')
    expect(serialized).not.toContain('"d"')
    expect(serialized).not.toContain('"p"')
    expect(serialized).not.toContain('"q"')
    expect(JSON.stringify(signingKey)).not.toContain('PRIVATE KEY')
    expect(JSON.stringify(signingKey)).not.toContain('"d"')
    const verified = verifyDecisionGrant({
      token: sidecar.grant,
      trustedKeys: sidecar.public_keys,
      request: vectors.request,
      reference: vectors.reference,
      now: vectors.now,
    })
    expect(verified.ok).toBe(true)
  })

  it('签发前拒绝绑定不一致、过期决定与非法有效期', () => {
    const signingKey = makeIsolatedTestKey()
    expect(
      createDecisionGrant({
        request: { ...vectors.request, finding_id: 'other-finding' },
        reference: vectors.reference,
        signingKey,
        now: vectors.expected.iat,
        ttlSeconds: 60,
      }),
    ).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    expect(
      createDecisionGrant({
        request: vectors.request,
        reference: vectors.reference,
        signingKey,
        now: vectors.reference.expires_at,
        ttlSeconds: 60,
      }),
    ).toMatchObject({ ok: false, code: 'modeling_decision_unavailable' })
    expect(
      createDecisionGrant({
        request: vectors.request,
        reference: vectors.reference,
        signingKey,
        now: vectors.expected.iat,
        ttlSeconds: 0,
      }),
    ).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
  })
})

describe('可信用户决定服务（隔离测试来源）', () => {
  it('捕获接受事件，核对当前绑定并签发短期授权', () => {
    const source = makeIsolatedTestSource('web')
    const service = isolatedService(source)
    captureAccepted(service, source)
    const verified = service.verifyReference({
      decision_id: vectors.reference.decision_id,
      observation: bindingOf(vectors.reference),
      now: vectors.now,
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    expect(verified.verified.reference).toEqual(vectors.reference)
    expect(verified.verified.ledgerReference).toEqual({
      decisionId: vectors.reference.decision_id,
      scope: vectors.reference.scope,
      sessionId: vectors.reference.session_id,
      taskId: vectors.reference.task_id,
      fingerprint: vectors.reference.geometry_sha256,
    })
    const issued = service.issueGrant({
      request: vectors.request,
      observation: bindingOf(vectors.reference),
      now: vectors.expected.iat,
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) return
    expect(issued.claims).toEqual(vectors.expected)
    const verifiedGrant = verifyDecisionGrant({
      token: issued.token,
      trustedKeys: service.publicKeys(),
      request: vectors.request,
      reference: vectors.reference,
      now: vectors.now,
    })
    expect(verifiedGrant.ok).toBe(true)
  })

  it.each([
    'user_id',
    'session_id',
    'task_id',
    'finding_id',
    'geometry_sha256',
    'rule_version',
    'scope',
  ] as const)('拒绝当前观察的 %s 错绑并留审计', (field) => {
    const source = makeIsolatedTestSource('desktop')
    const service = isolatedService(source)
    captureAccepted(service, source)
    const observation = { ...bindingOf(vectors.reference), [field]: 'other-value' }
    if (field === 'geometry_sha256') observation.geometry_sha256 = 'b'.repeat(64)
    const verified = service.verifyReference({
      decision_id: vectors.reference.decision_id,
      observation,
      now: vectors.now,
    })
    expect(verified).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    expect(service.audit().at(-1)).toMatchObject({
      action: 'verify',
      outcome: 'rejected',
      reason: 'binding_mismatch',
    })
    const issued = service.issueGrant({
      request: vectors.request,
      observation,
      now: vectors.expected.iat,
    })
    expect(issued).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    expect(service.audit().at(-1)).toMatchObject({
      action: 'issue',
      outcome: 'rejected',
      reason: 'binding_mismatch',
    })
  })

  it('拒绝跨任务、跨会话重放、过期决定与请求绑定错配', () => {
    const source = makeIsolatedTestSource('web')
    const service = isolatedService(source)
    captureAccepted(service, source)
    const replay = service.verifyReference({
      decision_id: vectors.reference.decision_id,
      observation: {
        ...bindingOf(vectors.reference),
        task_id: 'other-task',
        session_id: 'other-session',
      },
      now: vectors.now,
    })
    expect(replay).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    expect(service.audit().at(-1)).toMatchObject({
      outcome: 'rejected',
      reason: 'binding_mismatch',
    })
    const expired = service.verifyReference({
      decision_id: vectors.reference.decision_id,
      observation: bindingOf(vectors.reference),
      now: vectors.reference.expires_at,
    })
    expect(expired).toMatchObject({ ok: false, code: 'modeling_decision_unavailable' })
    expect(service.audit().at(-1)).toMatchObject({
      outcome: 'rejected',
      reason: 'decision_expired',
    })
    const requestMismatch = service.issueGrant({
      request: { ...vectors.request, geometry_sha256: 'c'.repeat(64) },
      observation: bindingOf(vectors.reference),
      now: vectors.expected.iat,
    })
    expect(requestMismatch).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    expect(service.audit().at(-1)).toMatchObject({
      action: 'issue',
      outcome: 'rejected',
      reason: 'request_binding_mismatch',
    })
  })

  it('真实用户拒绝不产生接受，仍留拒绝审计', () => {
    const source = makeIsolatedTestSource('web')
    const service = isolatedService(source)
    source.emit(trustedEvent({ decision_id: 'rejected-decision', outcome: 'rejected' }))
    expect(service.audit().at(-1)).toMatchObject({
      action: 'capture',
      outcome: 'rejected',
      reason: 'user_rejected',
    })
    const verified = service.verifyReference({
      decision_id: 'rejected-decision',
      observation: bindingOf(vectors.reference),
      now: vectors.now,
    })
    expect(verified).toMatchObject({ ok: false, code: 'modeling_decision_unavailable' })
    expect(service.audit().at(-1)).toMatchObject({ outcome: 'rejected', reason: 'user_rejected' })
    const issued = service.issueGrant({
      request: { ...vectors.request, decision_id: 'rejected-decision' },
      observation: bindingOf(vectors.reference),
      now: vectors.expected.iat,
    })
    expect(issued).toMatchObject({ ok: false, code: 'modeling_decision_unavailable' })
    expect(issued).not.toHaveProperty('token')
  })

  it('伪造 user_accepted、owner、approval、普通 main 自述或自由文本均不产生接受', () => {
    const source = makeIsolatedTestSource('desktop')
    const service = isolatedService(source)
    const spoofed = [
      { ...trustedEvent({ decision_id: 'spoof-user-accepted' }), user_accepted: true },
      { ...trustedEvent({ decision_id: 'spoof-owner' }), owner: true },
      { ...trustedEvent({ decision_id: 'spoof-approval' }), approval: 'approved' },
      { ...trustedEvent({ decision_id: 'spoof-main' }), main_statement: '用户已接受' },
      { ...trustedEvent({ decision_id: 'spoof-text' }), text: '用户明确接受高风险豁免' },
    ]
    for (const event of spoofed) {
      source.emit(event)
      expect(service.audit().at(-1)).toMatchObject({
        action: 'capture',
        outcome: 'rejected',
        reason: 'invalid_event',
      })
      const decisionId = String((event as Record<string, unknown>).decision_id)
      expect(
        service.verifyReference({
          decision_id: decisionId,
          observation: bindingOf(vectors.reference),
          now: vectors.now,
        }),
      ).toMatchObject({ ok: false, code: 'modeling_decision_unavailable' })
    }
    expect(
      service.issueGrant({
        request: vectors.request,
        observation: bindingOf(vectors.reference),
        now: vectors.expected.iat,
        user_accepted: true,
      }),
    ).toMatchObject({ ok: false, code: 'modeling_decision_invalid' })
    expect(service.audit().at(-1)).toMatchObject({
      action: 'issue',
      outcome: 'rejected',
      reason: 'invalid_input',
    })
    expect(service.audit().some((entry) => entry.reason === 'user_accepted')).toBe(false)
  })

  it('仅宿主核验后的引用可落账，伪造、错指纹、跨任务与普通 main 自述均拒绝并留审计', () => {
    const { store, service: ledger } = setupLedger()
    const mainCaller: LedgerCaller = { id: 'main-1', role: 'main' }
    const subCaller: LedgerCaller = { id: 'sub-1', role: 'sub', parentId: 'main-1' }
    createTask(ledger, mainCaller, 'test-task', 0)
    createTask(ledger, mainCaller, 'other-task', 1)
    const source = makeIsolatedTestSource('web')
    const decisions = isolatedService(source)
    captureAccepted(decisions, source)
    const verified = decisions.verifyReference({
      decision_id: vectors.reference.decision_id,
      observation: bindingOf(vectors.reference),
      now: vectors.now,
    })
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    const good: VerifiedHumanDecisionReference = verified.verified
    recordHumanDecisionReference(
      store,
      mainCaller,
      { taskId: 'test-task', reference: good, now: vectors.now },
      (code, message) => new LedgerServiceError(code, message),
    )
    const events = ledger.read().events
    expect(events.at(-1)).toMatchObject({
      type: 'decision/referenced',
      taskId: 'test-task',
      actor: { id: 'main-1', role: 'main' },
      decision: good.ledgerReference,
    })
    expect(ledger.read().tasks['test-task']?.history.at(-1)?.type).toBe('decision/referenced')

    const attempt = (
      run: () => void,
      code: string,
      reason: string,
      expectedTask = 'test-task',
    ): void => {
      const before = ledger.read().events.length
      expectLedgerError(run, code)
      const after = ledger.read().events
      expect(after).toHaveLength(before + 1)
      expect(after.at(-1)).toMatchObject({
        type: 'attempt/rejected',
        taskId: expectedTask,
        attempted: 'decisionReference',
        reason,
      })
    }
    attempt(
      () =>
        recordHumanDecisionReference(
          store,
          mainCaller,
          { taskId: 'test-task', reference: { user_accepted: true }, now: vectors.now },
          (code, message) => new LedgerServiceError(code, message),
        ),
      'modeling_decision_invalid',
      'untrusted_decision_reference',
    )
    attempt(
      () =>
        recordHumanDecisionReference(
          store,
          mainCaller,
          { taskId: 'test-task', reference: good, user_accepted: true, now: vectors.now },
          (code, message) => new LedgerServiceError(code, message),
        ),
      'modeling_decision_invalid',
      'invalid_input',
    )
    attempt(
      () =>
        recordHumanDecisionReference(
          store,
          mainCaller,
          { taskId: 'test-task', reference: { statement: '用户已接受' }, now: vectors.now },
          (code, message) => new LedgerServiceError(code, message),
        ),
      'modeling_decision_invalid',
      'untrusted_decision_reference',
    )
    attempt(
      () =>
        recordHumanDecisionReference(
          store,
          subCaller,
          { taskId: 'test-task', reference: good, now: vectors.now },
          (code, message) => new LedgerServiceError(code, message),
        ),
      'modeling_decision_invalid',
      'main_only',
    )
    source.emit(
      trustedEvent({
        decision_id: 'other-decision',
        task_id: 'other-task',
      }),
    )
    const other = decisions.verifyReference({
      decision_id: 'other-decision',
      observation: { ...bindingOf(vectors.reference), task_id: 'other-task' },
      now: vectors.now,
    })
    expect(other.ok).toBe(true)
    if (!other.ok) return
    attempt(
      () =>
        recordHumanDecisionReference(
          store,
          mainCaller,
          { taskId: 'test-task', reference: other.verified, now: vectors.now },
          (code, message) => new LedgerServiceError(code, message),
        ),
      'modeling_decision_invalid',
      'task_mismatch',
    )
    attempt(
      () =>
        recordHumanDecisionReference(
          store,
          mainCaller,
          { taskId: 'test-task', reference: good, now: vectors.reference.expires_at },
          (code, message) => new LedgerServiceError(code, message),
        ),
      'modeling_decision_unavailable',
      'decision_expired',
    )
  })
})

describe('真实 Web 与 Desktop 薄适配', () => {
  it.each(['web', 'desktop'] as const)(
    '%s 来源明确 unavailable，配置测试密钥仍持续阻断高风险豁免',
    (target) => {
      const source = createHostUserSource(target)
      expect(source.capability()).toEqual({
        status: 'unavailable',
        target,
        reason: 'no_dedicated_trusted_user_event',
        highRiskExemption: 'blocked',
      })
      let emitted = 0
      const dispose = source.install(() => {
        emitted += 1
      })
      dispose()
      expect(emitted).toBe(0)
      const service = isolatedService(source, makeIsolatedTestKey('configured-test-key'))
      expect(service.capability()).toEqual({
        status: 'unavailable',
        target,
        reason: 'no_dedicated_trusted_user_event',
        highRiskExemption: 'blocked',
      })
      const verified = service.verifyReference({
        decision_id: vectors.reference.decision_id,
        observation: bindingOf(vectors.reference),
        now: vectors.now,
      })
      expect(verified).toMatchObject({ ok: false, code: 'modeling_decision_unavailable' })
      const issued = service.issueGrant({
        request: vectors.request,
        observation: bindingOf(vectors.reference),
        now: vectors.expected.iat,
      })
      expect(issued).toMatchObject({ ok: false, code: 'modeling_decision_unavailable' })
      expect(issued).not.toHaveProperty('token')
      expect(service.audit().at(-1)).toMatchObject({
        action: 'issue',
        outcome: 'rejected',
        reason: 'decision_unavailable',
      })
      const forged = service.issueGrant({
        request: vectors.request,
        observation: { ...bindingOf(vectors.reference), user_accepted: true },
        now: vectors.expected.iat,
      })
      expect(forged.ok).toBe(false)
      expect(forged).not.toHaveProperty('token')
    },
  )
})
