/**
 * 1.6 trusted Gateway modeling route tests.
 *
 * Uses the real in-process createApp (real router, route gate, SessionRegistry,
 * LeaseStore and /plan + /act handlers) with only the Blender engine faked.
 * It is an integration fixture, not real Blender or real DSH evidence.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import type { CallerIdentity } from '../../../../runtime/core/sessions/types.js'
import { createPlanCallInner } from '../../../../runtime/core/dispatcher/index.js'

const HOST = '127.0.0.1'
const INSTANCE_ID = 'inst-1'
const SESSION_ID = 'user-gui:inst-1'
const MARKER = 'MODELING_RESULT '
const MAIN: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
}
const MAIN_HEADERS: Record<string, string> = {
  'x-dsh-host-id': 'host-a',
  'x-dsh-session-id': 'dsh-1',
  'x-dsh-agent-id': 'agent-main',
  'x-dsh-agent-role': 'main',
}
const FOREIGN_HEADERS: Record<string, string> = {
  'x-dsh-host-id': 'host-a',
  'x-dsh-session-id': 'dsh-foreign',
  'x-dsh-agent-id': 'agent-foreign',
  'x-dsh-agent-role': 'main',
}
const READ_OPS = ['modeling_observe', 'modeling_modifier_list'] as const
const WRITE_OPS = [
  'modeling_bevel_add',
  'modeling_bevel_set',
  'modeling_modifier_move',
  'modeling_modifier_enable',
  'modeling_modifier_remove',
  'modeling_modifier_bake',
  'modeling_boolean_add',
] as const

type ActCall = { code: string; timeoutMs: number; file: unknown; instanceId: string }
type Resp = { status: number; text: string; json: any }

function defaultActReply(): Record<string, unknown> {
  return {
    ok: true,
    executed: true,
    ms: 1,
    mainThreadMs: 1,
    stdout: '',
    stderr: '',
    error: null,
    traceback: null,
    file: null,
  }
}
function markerReply(op: string, result: unknown): Record<string, unknown> {
  return {
    ...defaultActReply(),
    stdout: MARKER + JSON.stringify({ op, result }),
  }
}

let sessions: SessionRegistry
let app: ReturnType<typeof createApp>
let base = ''
let actCalls: ActCall[] = []
let planCalls: Array<{ op: string; payload: unknown }> = []
let actImpl: (call: ActCall) => Promise<Record<string, unknown>> = async () => defaultActReply()
let planImpl: (op: string, payload: unknown) => Promise<unknown> = async () => ({
  ok: true,
  verdict: 'pass',
  summary: 'stub',
})

const engine = {
  act: async (code: unknown, timeoutMs = 120000, file: unknown = null, instanceId = '') => {
    const call = { code: String(code ?? ''), timeoutMs, file, instanceId }
    actCalls.push(call)
    return actImpl(call)
  },
  plan: async (op: unknown, payload?: unknown) => {
    planCalls.push({ op: String(op ?? ''), payload })
    return planImpl(String(op ?? ''), payload)
  },
  stop: () => ({ ok: true }),
}

async function call(
  path: string,
  body: unknown,
  headers: Record<string, string> = MAIN_HEADERS,
  method = 'POST',
): Promise<Resp> {
  const h: Record<string, string> = { ...headers }
  if (body !== undefined) h['content-type'] = 'application/json'
  const res = await fetch(base + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, text, json }
}

const readBody = (
  op: string = 'modeling_observe',
  input: Record<string, unknown> = { probe: op },
) => ({
  modeling: { version: 1, op, input },
  sessionId: SESSION_ID,
  instanceId: INSTANCE_ID,
})
const writeBody = (
  op: string = 'modeling_bevel_add',
  input: Record<string, unknown> = { probe: op },
) => ({
  modeling: { version: 1, op, input },
  sessionId: SESSION_ID,
  instanceId: INSTANCE_ID,
  py: true,
  write_scope: 'exclusive',
})

beforeAll(async () => {
  sessions = new SessionRegistry(() => [{ instanceId: INSTANCE_ID, kind: 'user-gui', ready: true }])
  const attached = sessions.attach(MAIN, { instanceId: INSTANCE_ID })
  if (!attached.ok) throw new Error('attach failed: ' + attached.code)
  app = createApp({
    runtimeEnv: createRuntimeEnv(),
    engine: engine as never,
    sessions,
    jobQueue: { close: () => {}, list: () => [], status: () => null } as never,
    addonGateway: { gatewayId: 'gw-kernel', attach: () => {}, close: () => {} } as never,
    addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
    port: 0,
    host: HOST,
    homeLayout: { ok: true } as never,
  })
  const started = await app.start()
  if (!started.ok) throw new Error('app start failed: ' + JSON.stringify(started.error))
  base = 'http://127.0.0.1:' + String(app.port)
})

beforeEach(() => {
  actCalls = []
  planCalls = []
  actImpl = async () => defaultActReply()
  planImpl = async () => ({ ok: true, verdict: 'pass', summary: 'stub' })
  const session = sessions.getSession(SESSION_ID)
  if (session) {
    session.activePy = null
    session.paused = false
  }
})

afterAll(async () => {
  await app.stop()
})

describe('trusted Gateway modeling routes', () => {
  it('routes registered read modeling ops through /plan session read with fixed JSON dispatch and no write lock', async () => {
    for (const op of READ_OPS) {
      actCalls = []
      planCalls = []
      const result = { ok: true, op, observations: [] }
      actImpl = async () => markerReply(op, result)
      const body = readBody(op)
      const res = await call('/plan', body)
      expect(res.status, res.text).toBe(200)
      expect(res.json).toEqual({ ok: true, op, result })
      expect(planCalls).toHaveLength(0)
      expect(actCalls).toHaveLength(1)
      expect(actCalls[0].instanceId).toBe(INSTANCE_ID)
      expect(actCalls[0].file).toBeNull()
      expect(actCalls[0].code).toContain('dsh_blender_runtime.modeling.actions')
      expect(actCalls[0].code).toContain('dispatch')
      expect(actCalls[0].code).toContain('MODELING_RESULT')
      expect(actCalls[0].code).toContain(
        JSON.stringify(JSON.stringify({ op, input: body.modeling.input })),
      )
      expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()
    }
  })

  it('rejects malformed /plan modeling reads, wrong route or op and unauthorized instances', async () => {
    const baseBody = readBody()
    const cases: Array<[string, unknown, Record<string, string>]> = [
      ['code field', { ...baseBody, code: 'print(1)' }, MAIN_HEADERS],
      ['force field', { ...baseBody, force: true }, MAIN_HEADERS],
      ['waitMs field', { ...baseBody, waitMs: 1 }, MAIN_HEADERS],
      ['holder field', { ...baseBody, holder: 'x' }, MAIN_HEADERS],
      ['lease field', { ...baseBody, lease: 'x' }, MAIN_HEADERS],
      ['dry_run field', { ...baseBody, dry_run: true }, MAIN_HEADERS],
      ['alias field', { ...baseBody, alias: 'x' }, MAIN_HEADERS],
      ['top-level op', { ...baseBody, op: 'modeling_observe' }, MAIN_HEADERS],
      [
        'modeling extra key',
        {
          modeling: { ...baseBody.modeling, extra: 1 },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN_HEADERS,
      ],
      [
        'wrong version',
        {
          modeling: { ...baseBody.modeling, version: 2 },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN_HEADERS,
      ],
      [
        'input array',
        {
          modeling: { ...baseBody.modeling, input: [] },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN_HEADERS,
      ],
      [
        'write op on plan',
        {
          modeling: { version: 1, op: 'modeling_bevel_add', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN_HEADERS,
      ],
      [
        'unknown op',
        {
          modeling: { version: 1, op: 'modeling_unknown', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN_HEADERS,
      ],
      [
        'H op on plan',
        {
          modeling: { version: 1, op: 'modeling_task_read', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN_HEADERS,
      ],
      ['missing sessionId', { modeling: baseBody.modeling, instanceId: INSTANCE_ID }, MAIN_HEADERS],
      ['missing instanceId', { modeling: baseBody.modeling, sessionId: SESSION_ID }, MAIN_HEADERS],
      ['wrong instanceId', { ...baseBody, instanceId: 'inst-2' }, MAIN_HEADERS],
      [
        'modeling not object',
        { modeling: 'x', sessionId: SESSION_ID, instanceId: INSTANCE_ID },
        MAIN_HEADERS,
      ],
      ['direct HTTP without caller', baseBody, {}],
      ['foreign caller', baseBody, FOREIGN_HEADERS],
    ]
    for (const [name, body, headers] of cases) {
      actCalls = []
      planCalls = []
      const res = await call('/plan', body, headers)
      expect(res.status, name + ': ' + res.text).toBe(409)
      expect(res.json?.ok, name).toBe(false)
      expect(typeof res.json?.code, name).toBe('string')
      expect(actCalls, name).toHaveLength(0)
      expect(planCalls, name).toHaveLength(0)
    }
  })

  it('rejects legacy modeling_* /plan aliases in middleware and dispatcher', async () => {
    actCalls = []
    planCalls = []
    const res = await call('/plan', { op: 'modeling_observe', args: { view: 'base' } })
    expect(res.status, res.text).toBe(409)
    expect(res.json).toMatchObject({ ok: false, code: 'unsupported' })
    expect(actCalls).toHaveLength(0)
    expect(planCalls).toHaveLength(0)

    const send = vi.fn(async () => ({}))
    const inner = createPlanCallInner({
      kernelBootstrap: '',
      SESSION_NAME: 'test',
      addon: { send },
      jobStart: () => ({ id: 'job' }),
      pyImportExpr: () => '',
      paths: {},
    } as never)
    const out = (await inner.planCallInner('modeling_observe', { view: 'base' })) as Record<
      string,
      unknown
    >
    expect(out).toMatchObject({ ok: false, code: 'unsupported' })
    expect(send).not.toHaveBeenCalled()
  })

  it('routes registered write modeling ops through /act exclusive py gate with fixed JSON dispatch', async () => {
    for (const op of WRITE_OPS) {
      actCalls = []
      planCalls = []
      const result = { ok: true, op, targets: [] }
      actImpl = async () => markerReply(op, result)
      const body = writeBody(op)
      const res = await call('/act', body)
      expect(res.status, op + ': ' + res.text).toBe(200)
      expect(res.json).toEqual({ ok: true, op, result })
      expect(Object.keys(res.json).sort()).toEqual(['ok', 'op', 'result'])
      expect(planCalls).toHaveLength(0)
      expect(actCalls).toHaveLength(1)
      expect(actCalls[0].instanceId).toBe(INSTANCE_ID)
      expect(actCalls[0].file).toBeNull()
      expect(actCalls[0].code).toContain('dsh_blender_runtime.modeling.actions')
      expect(actCalls[0].code).toContain('dispatch')
      expect(actCalls[0].code).toContain('MODELING_RESULT')
      expect(actCalls[0].code).toContain(
        JSON.stringify(JSON.stringify({ op, input: body.modeling.input })),
      )
      expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()
    }
  })

  it('keeps existing py mutex and lease gates for modeling writes', async () => {
    const session = sessions.getSession(SESSION_ID)
    if (!session) throw new Error('missing session')
    session.activePy = { caller: MAIN, startedAt: Date.now() }
    try {
      actCalls = []
      const busy = await call('/act', writeBody())
      expect(busy.status, busy.text).toBe(409)
      expect(busy.json).toMatchObject({ ok: false, code: 'py_busy' })
      expect(actCalls).toHaveLength(0)
    } finally {
      session.activePy = null
    }

    const lease = await call('/lease', { holder: 'other' })
    expect(lease.status, lease.text).toBe(200)
    try {
      actCalls = []
      const leased = await call('/act', writeBody())
      expect(leased.status, leased.text).toBe(409)
      expect(leased.json).toMatchObject({ ok: false, code: 'leased' })
      expect(actCalls).toHaveLength(0)
    } finally {
      await call('/release', { holder: 'other' }, {})
    }
  })

  it('rejects malformed /act modeling writes, missing exclusive scope, direct HTTP and unauthorized callers', async () => {
    const baseBody = writeBody()
    const cases: Array<[string, unknown, Record<string, string>]> = [
      ['missing py', (({ py: _py, ...rest }) => rest)(baseBody), MAIN_HEADERS],
      ['py false', { ...baseBody, py: false }, MAIN_HEADERS],
      ['missing write_scope', (({ write_scope: _ws, ...rest }) => rest)(baseBody), MAIN_HEADERS],
      ['non-exclusive write_scope', { ...baseBody, write_scope: 'collection:rig' }, MAIN_HEADERS],
      ['missing sessionId', (({ sessionId: _s, ...rest }) => rest)(baseBody), MAIN_HEADERS],
      ['missing instanceId', (({ instanceId: _i, ...rest }) => rest)(baseBody), MAIN_HEADERS],
      ['wrong instanceId', { ...baseBody, instanceId: 'inst-2' }, MAIN_HEADERS],
      ['code field', { ...baseBody, code: 'print(1)' }, MAIN_HEADERS],
      ['force field', { ...baseBody, force: true }, MAIN_HEADERS],
      ['waitMs field', { ...baseBody, waitMs: 1 }, MAIN_HEADERS],
      ['holder field', { ...baseBody, holder: 'x' }, MAIN_HEADERS],
      ['lease field', { ...baseBody, lease: 'x' }, MAIN_HEADERS],
      ['dry_run field', { ...baseBody, dry_run: true }, MAIN_HEADERS],
      ['alias field', { ...baseBody, alias: 'x' }, MAIN_HEADERS],
      ['top-level op', { ...baseBody, op: 'modeling_bevel_add' }, MAIN_HEADERS],
      [
        'modeling extra key',
        {
          modeling: { ...baseBody.modeling, extra: 1 },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
          py: true,
          write_scope: 'exclusive',
        },
        MAIN_HEADERS,
      ],
      [
        'wrong version',
        {
          modeling: { ...baseBody.modeling, version: 2 },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
          py: true,
          write_scope: 'exclusive',
        },
        MAIN_HEADERS,
      ],
      [
        'input array',
        {
          modeling: { ...baseBody.modeling, input: [] },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
          py: true,
          write_scope: 'exclusive',
        },
        MAIN_HEADERS,
      ],
      [
        'read op on act',
        {
          modeling: { version: 1, op: 'modeling_observe', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
          py: true,
          write_scope: 'exclusive',
        },
        MAIN_HEADERS,
      ],
      [
        'unknown op',
        {
          modeling: { version: 1, op: 'modeling_unknown', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
          py: true,
          write_scope: 'exclusive',
        },
        MAIN_HEADERS,
      ],
      [
        'H op on act',
        {
          modeling: { version: 1, op: 'modeling_task_read', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
          py: true,
          write_scope: 'exclusive',
        },
        MAIN_HEADERS,
      ],
      ['direct HTTP without caller', baseBody, {}],
      ['foreign caller', baseBody, FOREIGN_HEADERS],
    ]
    for (const [name, body, headers] of cases) {
      actCalls = []
      planCalls = []
      const res = await call('/act', body, headers)
      expect(res.status, name + ': ' + res.text).toBe(409)
      expect(res.json?.ok, name).toBe(false)
      expect(typeof res.json?.code, name).toBe('string')
      expect(actCalls, name).toHaveLength(0)
      expect(planCalls, name).toHaveLength(0)
      expect(sessions.getSession(SESSION_ID)?.activePy, name).toBeNull()
    }
  })

  it('returns explicit failure envelopes without fallback or replay when fixed Python execution fails', async () => {
    const failureReply = {
      ok: false,
      executed: true,
      ms: 1,
      mainThreadMs: 1,
      stdout: '',
      stderr: 'boom',
      error: 'boom',
      traceback: null,
      file: null,
    }
    actImpl = async () => failureReply
    actCalls = []
    planCalls = []
    let res = await call('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)
    expect(planCalls).toHaveLength(0)
    expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()

    actImpl = async () => ({ ...defaultActReply(), stdout: 'plain output' })
    actCalls = []
    res = await call('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)

    actImpl = async () => ({ ...defaultActReply(), stdout: MARKER + '{bad' })
    actCalls = []
    res = await call('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)

    actImpl = async () => markerReply('modeling_modifier_list', { ok: true })
    actCalls = []
    res = await call('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)

    actImpl = async () => failureReply
    actCalls = []
    planCalls = []
    res = await call('/plan', readBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)
    expect(planCalls).toHaveLength(0)
  })

  it('keeps raw /act py, vision /plan and catalog /plan semantics unchanged', async () => {
    actCalls = []
    actImpl = async () => ({ ...defaultActReply(), stdout: 'ok' })
    const raw = await call('/act', {
      code: 'print(1)',
      py: true,
      write_scope: 'exclusive',
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
    })
    expect(raw.status, raw.text).toBe(200)
    expect(raw.json).toMatchObject({ ok: true, executed: true, stdout: 'ok' })
    expect(actCalls).toHaveLength(1)
    expect(actCalls[0].code).toBe('print(1)')
    expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()

    planCalls = []
    actCalls = []
    planImpl = async () => ({ ok: true, vision: 'ok' })
    const vision = await call('/plan', { op: 'vision_infer', args: {} })
    expect(vision.status, vision.text).toBe(200)
    expect(vision.json).toEqual({
      ok: true,
      op: 'vision_infer',
      result: { ok: true, vision: 'ok' },
    })
    expect(planCalls).toEqual([{ op: 'vision_infer', payload: {} }])
    expect(actCalls).toHaveLength(0)

    planCalls = []
    planImpl = async () => ({ families: [] })
    const catalog = await call('/plan', { op: 'catalog', args: {} })
    expect(catalog.status, catalog.text).toBe(200)
    expect(catalog.json).toEqual({ ok: true, op: 'catalog', result: { families: [] } })
    expect(planCalls).toEqual([{ op: 'catalog', payload: {} }])
  })
})
