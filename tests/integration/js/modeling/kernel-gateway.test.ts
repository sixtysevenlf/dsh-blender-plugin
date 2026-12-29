/**
 * 1.6/1.9 trusted Gateway modeling route tests.
 *
 * Uses the real in-process createApp (real router, route gate, SessionRegistry,
 * LeaseStore and /plan + /act handlers), real createGatewayClient, and a real
 * temporary child IPC fixture bound through bindChildChannel. Only the Blender
 * engine is faked. It is an integration fixture, not real Blender evidence.
 */
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import { createPlanCallInner } from '../../../../runtime/core/dispatcher/index.js'
import { EXEC_CTX } from '../../../../src/contracts/exec-context.js'
import type { CallerInfo } from '../../../../src/contracts/exec-context.js'
import { createGatewayClient } from '../../../../src/gateway-client/index.js'
import type { GatewayClient, GatewayResult } from '../../../../src/gateway-client/index.js'
import * as delegationChannel from '../../../../src/host/backend/delegation-channel.js'
import { HOLDER } from '../../../../src/constants.js'

const HOST = '127.0.0.1'
const HOST_ID = 'host-a'
const INSTANCE_ID = 'inst-1'
const SESSION_ID = 'user-gui:inst-1'
const MARKER = 'MODELING_RESULT '
const MAIN: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
}
const MAIN_HEADERS: Record<string, string> = {
  'x-dsh-host-id': HOST_ID,
  'x-dsh-session-id': 'dsh-1',
  'x-dsh-agent-id': 'agent-main',
  'x-dsh-agent-role': 'main',
}
const FOREIGN_CALLER: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'dsh-foreign',
  agentId: 'agent-foreign',
  role: 'main',
}
const FOREIGN_HEADERS: Record<string, string> = {
  'x-dsh-host-id': HOST_ID,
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

type ActCall = {
  code: string
  timeoutMs: number
  file: unknown
  instanceId: string
  resultMode?: unknown
}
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
let client: GatewayClient
let ipcChild: ChildProcess | null = null
let ipcListener: ((msg: unknown) => void) | null = null
let actCalls: ActCall[] = []
let planCalls: Array<{ op: string; payload: unknown }> = []
let actImpl: (call: ActCall) => Promise<Record<string, unknown>> = async () => defaultActReply()
let planImpl: (op: string, payload: unknown) => Promise<unknown> = async () => ({
  ok: true,
  verdict: 'pass',
  summary: 'stub',
})

const engine = {
  act: async (
    code: unknown,
    timeoutMs = 120000,
    file: unknown = null,
    instanceId = '',
    resultMode?: unknown,
  ) => {
    const call = { code: String(code ?? ''), timeoutMs, file, instanceId, resultMode }
    actCalls.push(call)
    return actImpl(call)
  },
  plan: async (op: unknown, payload?: unknown) => {
    planCalls.push({ op: String(op ?? ''), payload })
    return planImpl(String(op ?? ''), payload)
  },
  stop: () => ({ ok: true }),
}

async function startIpcEcho(): Promise<ChildProcess> {
  const script =
    "process.send({ kind: 'ready' });" +
    "process.on('message', (m) => { if (process.connected) process.send(m) })"
  const child = spawn(process.execPath, ['-e', script], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  })
  const [ready] = await once(child, 'message')
  if (!ready || (ready as { kind?: string }).kind !== 'ready') {
    child.kill()
    throw new Error('temporary IPC child failed to become ready')
  }
  return child
}

async function stopIpcEcho(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill()
  await exited
}

async function rawCall(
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
  let json: any
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, text, json }
}

function resultToResp(result: GatewayResult<unknown>): Resp {
  if (result.ok) return { status: 200, text: JSON.stringify(result.value), json: result.value }
  const failure = result.failure
  return { status: Number(failure.http) || 500, text: JSON.stringify(failure), json: failure }
}

async function modelingCall(
  path: string,
  body: unknown,
  caller: CallerInfo = MAIN,
  live = true,
): Promise<Resp> {
  const result = await EXEC_CTX.run({ caller }, () =>
    delegationChannel.withSupervisedModelingCall({ isLive: () => live }, () =>
      client.requestJson({ method: 'POST', path, body }),
    ),
  )
  return resultToResp(result)
}

async function noProofCall(path: string, body: unknown, caller: CallerInfo = MAIN): Promise<Resp> {
  const result = await EXEC_CTX.run({ caller }, () =>
    client.requestJson({ method: 'POST', path, body }),
  )
  return resultToResp(result)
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
  client = createGatewayClient({ baseUrl: base })
  ipcChild = await startIpcEcho()
  delegationChannel.bindChildChannel(ipcChild, app.port, HOST_ID)
  app.delegation.connect((data) => {
    if (ipcChild?.connected) ipcChild.send(data)
  })
  ipcListener = (msg) => app.delegation.receive(msg)
  ipcChild.on('message', ipcListener)
})

beforeEach(async () => {
  actCalls = []
  planCalls = []
  actImpl = async () => defaultActReply()
  planImpl = async () => ({ ok: true, verdict: 'pass', summary: 'stub' })
  const session = sessions.getSession(SESSION_ID)
  if (session) {
    session.activePy = null
    session.paused = false
  }
  await rawCall('/release', { holder: HOLDER }, {})
  await rawCall('/release', { holder: 'other' }, {})
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(async () => {
  if (ipcChild && ipcListener) ipcChild.off('message', ipcListener)
  if (ipcChild) await stopIpcEcho(ipcChild)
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
      const res = await modelingCall('/plan', body)
      expect(res.status, res.text).toBe(200)
      expect(res.json).toEqual({ ok: true, op, result })
      expect(planCalls).toHaveLength(0)
      expect(actCalls).toHaveLength(1)
      expect(actCalls[0].instanceId).toBe(INSTANCE_ID)
      expect(actCalls[0].file).toBeNull()
      expect(actCalls[0].resultMode).toBe('modeling')
      expect(actCalls[0].code).toContain('dsh_blender_runtime.modeling.actions')
      expect(actCalls[0].code).toContain('dispatch')
      expect(actCalls[0].code).toContain('MODELING_RESULT')
      expect(actCalls[0].code).toContain(
        JSON.stringify(JSON.stringify({ op, input: body.modeling.input })),
      )
      expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()
    }
  })

  it('rejects malformed /plan modeling reads, wrong route or op and unauthorized callers after proof', async () => {
    const baseBody = readBody()
    const cases: Array<[string, unknown, CallerInfo | null]> = [
      ['code field', { ...baseBody, code: 'print(1)' }, MAIN],
      ['force field', { ...baseBody, force: true }, MAIN],
      ['internal result mode', { ...baseBody, resultMode: 'modeling' }, MAIN],
      ['waitMs field', { ...baseBody, waitMs: 1 }, MAIN],
      ['lease field', { ...baseBody, lease: 'x' }, MAIN],
      ['dry_run field', { ...baseBody, dry_run: true }, MAIN],
      ['alias field', { ...baseBody, alias: 'x' }, MAIN],
      ['top-level op', { ...baseBody, op: 'modeling_observe' }, MAIN],
      [
        'modeling extra key',
        {
          modeling: { ...baseBody.modeling, extra: 1 },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN,
      ],
      [
        'wrong version',
        {
          modeling: { ...baseBody.modeling, version: 2 },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN,
      ],
      [
        'input array',
        {
          modeling: { ...baseBody.modeling, input: [] },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN,
      ],
      [
        'write op on plan',
        {
          modeling: { version: 1, op: 'modeling_bevel_add', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN,
      ],
      [
        'unknown op',
        {
          modeling: { version: 1, op: 'modeling_unknown', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN,
      ],
      [
        'H op on plan',
        {
          modeling: { version: 1, op: 'modeling_task_read', input: {} },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
        },
        MAIN,
      ],
      ['missing sessionId', { modeling: baseBody.modeling, instanceId: INSTANCE_ID }, MAIN],
      ['missing instanceId', { modeling: baseBody.modeling, sessionId: SESSION_ID }, MAIN],
      ['wrong instanceId', { ...baseBody, instanceId: 'inst-2' }, MAIN],
      [
        'modeling not object',
        { modeling: 'x', sessionId: SESSION_ID, instanceId: INSTANCE_ID },
        MAIN,
      ],
      ['direct HTTP without caller', baseBody, null],
      ['foreign caller', baseBody, FOREIGN_CALLER],
    ]
    for (const [name, body, caller] of cases) {
      actCalls = []
      planCalls = []
      const res = caller
        ? await modelingCall('/plan', body, caller)
        : await noProofCall('/plan', body)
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
    const res = await rawCall('/plan', { op: 'modeling_observe', args: { view: 'base' } })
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

  it('routes registered write modeling ops through /act exclusive py gate and uses trusted holder', async () => {
    for (const op of WRITE_OPS) {
      actCalls = []
      planCalls = []
      const result = { ok: true, op, targets: [] }
      actImpl = async () => markerReply(op, result)
      const body = writeBody(op)
      const res = await modelingCall('/act', body)
      expect(res.status, op + ': ' + res.text).toBe(200)
      expect(res.json).toEqual({ ok: true, op, result })
      expect(Object.keys(res.json).sort()).toEqual(['ok', 'op', 'result'])
      expect(planCalls).toHaveLength(0)
      expect(actCalls).toHaveLength(1)
      expect(actCalls[0].instanceId).toBe(INSTANCE_ID)
      expect(actCalls[0].file).toBeNull()
      expect(actCalls[0].resultMode).toBe('modeling')
      expect(actCalls[0].code).toContain('dsh_blender_runtime.modeling.actions')
      expect(actCalls[0].code).toContain('dispatch')
      expect(actCalls[0].code).toContain('MODELING_RESULT')
      expect(actCalls[0].code).toContain(
        JSON.stringify(JSON.stringify({ op, input: body.modeling.input })),
      )
      expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()
    }
    expect(app.context.leases.view().holder).toBe(HOLDER)
  })

  it('keeps existing py mutex and lease gates for modeling writes', async () => {
    const session = sessions.getSession(SESSION_ID)
    if (!session) throw new Error('missing session')
    session.activePy = { caller: MAIN, startedAt: Date.now() }
    try {
      actCalls = []
      const busy = await modelingCall('/act', writeBody())
      expect(busy.status, busy.text).toBe(409)
      expect(busy.json).toMatchObject({ ok: false, code: 'py_busy' })
      expect(actCalls).toHaveLength(0)
    } finally {
      session.activePy = null
    }

    const lease = await rawCall('/lease', { holder: 'other' })
    expect(lease.status, lease.text).toBe(200)
    try {
      actCalls = []
      const leased = await modelingCall('/act', writeBody())
      expect(leased.status, leased.text).toBe(409)
      expect(leased.json).toMatchObject({ ok: false, code: 'leased' })
      expect(actCalls).toHaveLength(0)
    } finally {
      await rawCall('/release', { holder: 'other' }, {})
    }
  })

  it('rejects malformed /act modeling writes, missing exclusive scope and unauthorized callers after proof', async () => {
    const baseBody = writeBody()
    const cases: Array<[string, unknown, CallerInfo | null]> = [
      ['missing py', (({ py: _py, ...rest }) => rest)(baseBody), MAIN],
      ['py false', { ...baseBody, py: false }, MAIN],
      ['missing write_scope', (({ write_scope: _ws, ...rest }) => rest)(baseBody), MAIN],
      ['non-exclusive write_scope', { ...baseBody, write_scope: 'collection:rig' }, MAIN],
      ['missing sessionId', (({ sessionId: _s, ...rest }) => rest)(baseBody), MAIN],
      ['missing instanceId', (({ instanceId: _i, ...rest }) => rest)(baseBody), MAIN],
      ['wrong instanceId', { ...baseBody, instanceId: 'inst-2' }, MAIN],
      ['code field', { ...baseBody, code: 'print(1)' }, MAIN],
      ['force field', { ...baseBody, force: true }, MAIN],
      ['internal result mode', { ...baseBody, resultMode: 'modeling' }, MAIN],
      ['waitMs field', { ...baseBody, waitMs: 1 }, MAIN],
      ['lease field', { ...baseBody, lease: 'x' }, MAIN],
      ['dry_run field', { ...baseBody, dry_run: true }, MAIN],
      ['alias field', { ...baseBody, alias: 'x' }, MAIN],
      ['top-level op', { ...baseBody, op: 'modeling_bevel_add' }, MAIN],
      [
        'modeling extra key',
        {
          modeling: { ...baseBody.modeling, extra: 1 },
          sessionId: SESSION_ID,
          instanceId: INSTANCE_ID,
          py: true,
          write_scope: 'exclusive',
        },
        MAIN,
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
        MAIN,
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
        MAIN,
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
        MAIN,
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
        MAIN,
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
        MAIN,
      ],
      ['direct HTTP without caller', baseBody, null],
      ['foreign caller', baseBody, FOREIGN_CALLER],
    ]
    for (const [name, body, caller] of cases) {
      actCalls = []
      planCalls = []
      const res = caller
        ? await modelingCall('/act', body, caller)
        : await noProofCall('/act', body)
      expect(res.status, name + ': ' + res.text).toBe(409)
      expect(res.json?.ok, name).toBe(false)
      expect(typeof res.json?.code, name).toBe('string')
      expect(actCalls, name).toHaveLength(0)
      expect(planCalls, name).toHaveLength(0)
      expect(sessions.getSession(SESSION_ID)?.activePy, name).toBeNull()
    }
  })

  it('requires a supervised IPC proof for modeling even with complete caller headers and rejects replay', async () => {
    actImpl = async () => markerReply('modeling_observe', { ok: true })
    const bareRead = await noProofCall('/plan', readBody())
    expect(bareRead.status, bareRead.text).toBe(409)
    expect(bareRead.json).toMatchObject({ ok: false, code: 'scope_forbidden' })
    expect(actCalls).toHaveLength(0)

    const bareWrite = await noProofCall('/act', writeBody())
    expect(bareWrite.status, bareWrite.text).toBe(409)
    expect(bareWrite.json).toMatchObject({ ok: false, code: 'scope_forbidden' })
    expect(actCalls).toHaveLength(0)

    const unverifiedHolder = await rawCall('/act', { ...writeBody(), holder: 'x' })
    expect(unverifiedHolder.status, unverifiedHolder.text).toBe(409)
    expect(unverifiedHolder.json).toMatchObject({ ok: false, code: 'scope_forbidden' })
    expect(actCalls).toHaveLength(0)
    expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()

    const unverifiedForeign = await rawCall('/plan', readBody(), FOREIGN_HEADERS)
    expect(unverifiedForeign.status, unverifiedForeign.text).toBe(409)
    expect(unverifiedForeign.json).toMatchObject({ ok: false, code: 'scope_forbidden' })
    expect(actCalls).toHaveLength(0)

    let captured: { url: string; init: RequestInit } | null = null
    const capturing = createGatewayClient({
      baseUrl: base,
      fetch: async (input, init) => {
        captured = { url: String(input), init: init ?? {} }
        return fetch(input, init)
      },
    })
    const first = await EXEC_CTX.run({ caller: MAIN }, () =>
      delegationChannel.withSupervisedModelingCall({ isLive: () => true }, () =>
        capturing.requestJson({ method: 'POST', path: '/plan', body: readBody() }),
      ),
    )
    expect(first.ok).toBe(true)
    expect(captured).toBeTruthy()
    const replay = await fetch(captured!.url, {
      method: 'POST',
      headers: captured!.init.headers as Record<string, string>,
      body: String(captured!.init.body),
    })
    const replayText = await replay.text()
    expect(replay.status, replayText).toBe(409)
    expect(JSON.parse(replayText)).toMatchObject({ ok: false, code: 'scope_forbidden' })

    let unused: { url: string; init: RequestInit } | null = null
    const spyClient = createGatewayClient({
      baseUrl: base,
      fetch: async (input, init) => {
        unused = { url: String(input), init: init ?? {} }
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    await EXEC_CTX.run({ caller: MAIN }, () =>
      delegationChannel.withSupervisedModelingCall({ isLive: () => true }, () =>
        spyClient.requestJson({ method: 'POST', path: '/plan', body: readBody() }),
      ),
    )
    expect(unused).toBeTruthy()
    const tamperedBody = JSON.stringify({ ...readBody(), instanceId: 'inst-2' })
    const tampered = await fetch(unused!.url, {
      method: 'POST',
      headers: unused!.init.headers as Record<string, string>,
      body: tamperedBody,
    })
    expect(tampered.status, await tampered.text()).toBe(409)
    const afterTamper = await fetch(unused!.url, {
      method: 'POST',
      headers: unused!.init.headers as Record<string, string>,
      body: String(unused!.init.body),
    })
    expect(afterTamper.status, await afterTamper.text()).toBe(409)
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
    let res = await modelingCall('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)
    expect(planCalls).toHaveLength(0)
    expect(sessions.getSession(SESSION_ID)?.activePy).toBeNull()

    actImpl = async () => ({ ...defaultActReply(), stdout: 'plain output' })
    actCalls = []
    res = await modelingCall('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)

    actImpl = async () => ({ ...defaultActReply(), stdout: MARKER + '{bad' })
    actCalls = []
    res = await modelingCall('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)

    actImpl = async () => markerReply('modeling_modifier_list', { ok: true })
    actCalls = []
    res = await modelingCall('/act', writeBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)

    actImpl = async () => failureReply
    actCalls = []
    planCalls = []
    res = await modelingCall('/plan', readBody())
    expect(res.status, res.text).toBe(200)
    expect(res.json).toMatchObject({ ok: false, code: 'backend_error' })
    expect(actCalls).toHaveLength(1)
    expect(planCalls).toHaveLength(0)
  })

  it('never takes the internal output mode from raw Python requests or their stdout markers', async () => {
    const res = await rawCall('/act', {
      code: 'print("MODELING_RESULT {}")',
      resultMode: 'modeling',
      py: true,
      write_scope: 'exclusive',
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
    })
    expect(res.status, res.text).toBe(200)
    expect(actCalls).toHaveLength(1)
    expect(actCalls[0].resultMode).toBeUndefined()
  })

  it('keeps raw /act py, vision /plan and catalog /plan semantics unchanged', async () => {
    actCalls = []
    actImpl = async () => ({ ...defaultActReply(), stdout: 'ok' })
    const raw = await rawCall('/act', {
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
    const vision = await rawCall('/plan', { op: 'vision_infer', args: {} })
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
    const catalog = await rawCall('/plan', { op: 'catalog', args: {} })
    expect(catalog.status, catalog.text).toBe(200)
    expect(catalog.json).toEqual({ ok: true, op: 'catalog', result: { families: [] } })
    expect(planCalls).toEqual([{ op: 'catalog', payload: {} }])
  })
})
