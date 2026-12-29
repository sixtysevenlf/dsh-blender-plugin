/**
 * 1.10 Gateway bound-call fixture tests.
 *
 * Uses the real in-process createApp (router, route gate, SessionRegistry,
 * LeaseStore, /plan and /act handlers), real createGatewayClient and a real
 * temporary child IPC fixture. Only the Blender engine is faked. This is an
 * integration fixture, not real Blender or real dual-end evidence.
 */
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import {
  modelingBoundContext,
  modelingInstruction,
  type ModelingBoundContext,
} from '../../../../runtime/core/dispatcher/modeling.js'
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
const SECRET = 'sk-live-secret-1234567890'
const SERVER_PATH = 'C:\\secret\\server\\path'
const MAIN: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'root',
  agentId: 'root',
  role: 'main',
}
const SUB: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'child',
  agentId: 'child',
  parentAgentId: 'root',
  role: 'subagent',
}

interface ActCall {
  code: string
  timeoutMs: number
  file: unknown
  instanceId: string
}

type ActImpl = (call: ActCall) => Promise<Record<string, unknown>> | Record<string, unknown>

interface Harness {
  app: ReturnType<typeof createApp>
  sessions: SessionRegistry
  client: GatewayClient
  base: string
  actCalls: ActCall[]
  fixture: ReturnType<typeof makeLink>
  setActImpl(fn: ActImpl): void
  setInstanceReady(ready: boolean): void
  rawCall(path: string, body: unknown, headers?: Record<string, string>): Promise<Resp>
  oldCall(caller: CallerInfo, path: string, body: unknown): Promise<GatewayResult<unknown>>
  modelingCall(
    path: string,
    body: unknown,
    caller: CallerInfo,
    live?: () => boolean,
  ): Promise<GatewayResult<unknown>>
  noProofCall(path: string, body: unknown, caller: CallerInfo): Promise<GatewayResult<unknown>>
  attachSub(): Promise<void>
  grantSub(): Promise<void>
  close(): Promise<void>
}

interface Resp {
  status: number
  text: string
  json: any
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as Record<string, unknown>
}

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

function makeLink(parentId: string, childId: string, runId: string) {
  let live = true
  const listeners = new Set<() => void>()
  const link = {
    parentId,
    childId,
    runId,
    live: () => live,
    onEnd(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  }
  return {
    link,
    end() {
      live = false
      for (const fn of [...listeners]) fn()
      listeners.clear()
    },
  }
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

function resultToResp(result: GatewayResult<unknown>): Resp {
  if (result.ok) return { status: 200, text: JSON.stringify(result.value), json: result.value }
  const failure = result.failure
  return { status: Number(failure.http) || 500, text: JSON.stringify(failure), json: failure }
}

function literalOf(code: string, variable: string): Record<string, unknown> {
  const prefix = '_dsh_modeling_' + variable + ' = _dsh_modeling_json.loads('
  const line = code.split('\n').find((entry) => entry.startsWith(prefix))
  if (!line || !line.endsWith(')')) throw new Error('missing literal line for ' + variable)
  const literal = line.slice(prefix.length, -1)
  const text = JSON.parse(literal)
  if (typeof text !== 'string') throw new Error('literal must be a JSON string')
  return asRecord(JSON.parse(text))
}

function expectClosedInstruction(code: string, context: ModelingBoundContext): void {
  const lines = code.split('\n')
  expect(lines[0]).toBe('import json as _dsh_modeling_json')
  expect(lines[1]).toBe(
    'from dsh_blender_runtime.modeling.actions import dispatch as _dsh_modeling_dispatch',
  )
  expect(lines[2]?.startsWith('_dsh_modeling_payload = _dsh_modeling_json.loads(')).toBe(true)
  expect(lines[3]?.startsWith('_dsh_modeling_context = _dsh_modeling_json.loads(')).toBe(true)
  expect(lines[4]).toBe('with _dsh_modeling_dispatch.bound_call(_dsh_modeling_context):')
  expect(lines[5]?.startsWith('    ')).toBe(true)
  expect(lines[5]?.trim()).toBe(
    '_dsh_modeling_result = _dsh_modeling_dispatch.execute(_dsh_modeling_payload["op"], _dsh_modeling_payload["input"])',
  )
  expect(lines[6]).toBe(
    'print("MODELING_RESULT " + _dsh_modeling_json.dumps({"op": _dsh_modeling_payload["op"], "result": _dsh_modeling_result}, ensure_ascii=False))',
  )
  expect(lines).toHaveLength(7)
  expect(literalOf(code, 'context')).toEqual(context)
  const contextText = JSON.stringify(literalOf(code, 'context'))
  expect(contextText).not.toContain('checkpoint')
  expect(contextText).not.toContain('decision')
  expect(contextText).not.toContain('user_accepted')
}

function readBody(input: Record<string, unknown> = { probe: 'read' }) {
  return {
    modeling: { version: 1, op: 'modeling_observe', input },
    sessionId: SESSION_ID,
    instanceId: INSTANCE_ID,
  }
}

function writeBody(input: Record<string, unknown> = { probe: 'write' }) {
  return {
    modeling: { version: 1, op: 'modeling_bevel_add', input },
    sessionId: SESSION_ID,
    instanceId: INSTANCE_ID,
    py: true,
    write_scope: 'exclusive',
  }
}

async function createHarness(): Promise<Harness> {
  let instanceReady = true
  let actImpl: ActImpl = async () => defaultActReply()
  const actCalls: ActCall[] = []
  const sessions = new SessionRegistry(() => [
    { instanceId: INSTANCE_ID, kind: 'user-gui', ready: instanceReady },
  ])
  const attached = sessions.attach(MAIN, { instanceId: INSTANCE_ID })
  if (!attached.ok) throw new Error('main attach failed: ' + attached.code)
  const engine = {
    act: async (code: unknown, timeoutMs = 120000, file: unknown = null, instanceId = '') => {
      const call = { code: String(code ?? ''), timeoutMs, file, instanceId }
      actCalls.push(call)
      return actImpl(call)
    },
    plan: async () => ({ ok: true }),
    stop: () => ({ ok: true }),
  }
  const app = createApp({
    runtimeEnv: createRuntimeEnv(),
    engine: engine as never,
    sessions,
    jobQueue: { close: () => {}, list: () => [], status: () => null } as never,
    addonGateway: { gatewayId: 'gw-bound', attach: () => {}, close: () => {} } as never,
    addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
    port: 0,
    host: HOST,
    homeLayout: { ok: true } as never,
  })
  const started = await app.start()
  if (!started.ok) throw new Error('app start failed: ' + JSON.stringify(started.error))
  const base = 'http://' + HOST + ':' + String(app.port)
  const client = createGatewayClient({ baseUrl: base })
  const child = await startIpcEcho()
  delegationChannel.bindChildChannel(child, app.port, HOST_ID)
  const receive = (msg: unknown) => app.delegation.receive(msg)
  app.delegation.connect((data) => {
    if (child.connected) child.send(data)
  })
  child.on('message', receive)
  const fixture = makeLink('root', 'child', 'run-bound')
  const rawCall = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Resp> => {
    const h: Record<string, string> = { ...headers }
    if (body !== undefined) h['content-type'] = 'application/json'
    const res = await fetch(base + path, {
      method: 'POST',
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
  const oldCall = (caller: CallerInfo, path: string, body: unknown) =>
    EXEC_CTX.run(
      {
        caller,
        proof: (port, method, pathText, bodyText) =>
          delegationChannel.issueDelegation(port, fixture.link, caller, method, pathText, bodyText),
      },
      () => client.requestJson({ method: 'POST', path, body }),
    )
  const modelingCall = (
    path: string,
    body: unknown,
    caller: CallerInfo,
    live: () => boolean = () => true,
  ): Promise<GatewayResult<unknown>> =>
    EXEC_CTX.run({ caller }, () =>
      delegationChannel.withSupervisedModelingCall(
        caller.role === 'subagent' ? { isLive: live, link: fixture.link } : { isLive: live },
        () => client.requestJson({ method: 'POST', path, body }),
      ),
    )
  const noProofCall = (path: string, body: unknown, caller: CallerInfo) =>
    EXEC_CTX.run({ caller }, () => client.requestJson({ method: 'POST', path, body }))
  const harness: Harness = {
    app,
    sessions,
    client,
    base,
    actCalls,
    fixture,
    setActImpl(fn: ActImpl) {
      actImpl = fn
    },
    setInstanceReady(ready: boolean) {
      instanceReady = ready
    },
    rawCall,
    oldCall,
    modelingCall,
    noProofCall,
    async attachSub() {
      const attachedSub = await oldCall(SUB, '/lease', {
        action: 'attach',
        instanceId: INSTANCE_ID,
      })
      if (!attachedSub.ok) throw new Error('sub attach failed: ' + JSON.stringify(attachedSub))
    },
    async grantSub() {
      const granted = await oldCall(MAIN, '/lease', {
        action: 'grant',
        sessionId: SESSION_ID,
        scopes: ['exclusive'],
        targetDshSessionId: 'child',
        targetAgentId: 'child',
      })
      if (!granted.ok) throw new Error('sub grant failed: ' + JSON.stringify(granted))
    },
    async close() {
      child.off('message', receive)
      app.delegation.close()
      await stopIpcEcho(child)
      await app.stop()
    },
  }
  return harness
}

function wrapBeginPy(harness: Harness, after: () => void): void {
  const original = harness.sessions.beginPy.bind(harness.sessions)
  let hook: (() => void) | null = after
  ;(
    harness.sessions as unknown as {
      beginPy: (caller: CallerInfo, sessionId?: string, waitMs?: number) => Promise<unknown>
    }
  ).beginPy = async (caller: CallerInfo, sessionId?: string, waitMs = 0) => {
    const result = (await original(caller, sessionId, waitMs)) as { ok?: boolean }
    if (result.ok === true && hook) {
      const run = hook
      hook = null
      run()
    }
    return result
  }
}

describe('gateway bound modeling call context', () => {
  it('assembles the fixed with-bound statement and validates closed contexts', () => {
    const readContext = modelingBoundContext({
      callerId: 'root',
      role: 'main',
      sessionId: SESSION_ID,
      effect: 'read',
    })
    expect(readContext).toEqual({
      caller: { id: 'root', role: 'main' },
      session: { id: SESSION_ID, active: true, authorized: true },
    })
    expect(Object.hasOwn(readContext ?? {}, 'scope')).toBe(false)
    const writeContext = modelingBoundContext({
      callerId: 'child',
      role: 'sub',
      sessionId: SESSION_ID,
      effect: 'write',
    })
    expect(writeContext).toEqual({
      caller: { id: 'child', role: 'sub' },
      session: { id: SESSION_ID, active: true, authorized: true },
      scope: { id: SESSION_ID, kind: 'exclusive' },
    })
    expect(
      modelingBoundContext({
        callerId: 'root',
        role: 'owner',
        sessionId: SESSION_ID,
        effect: 'read',
      }),
    ).toBeNull()
    expect(
      modelingBoundContext({
        callerId: '',
        role: 'main',
        sessionId: SESSION_ID,
        effect: 'read',
      }),
    ).toBeNull()
    expect(
      modelingBoundContext({
        callerId: 'root',
        role: 'main',
        sessionId: 'bad\nid',
        effect: 'read',
      }),
    ).toBeNull()

    const request = {
      op: 'modeling_observe',
      input: { view: 'base' },
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
    }
    const code = modelingInstruction(request, writeContext!)
    expectClosedInstruction(code, writeContext!)
    expect(literalOf(code, 'payload')).toEqual({ op: 'modeling_observe', input: { view: 'base' } })
    const readCode = modelingInstruction(request, readContext!)
    expectClosedInstruction(readCode, readContext!)
    expect(() =>
      modelingInstruction(request, {
        ...writeContext!,
        checkpoint: { id: 'cp-1', verified: true, identity: 'i', digest: 'd' },
      } as unknown as ModelingBoundContext),
    ).toThrow()
    expect(() =>
      modelingInstruction(request, {
        ...writeContext!,
        decision_grant: { token: 'fake' },
      } as unknown as ModelingBoundContext),
    ).toThrow()
  })

  it('binds verified main and sub contexts for reads and writes without trusting model input', async () => {
    const h = await createHarness()
    try {
      const forgedInput = {
        view: 'base',
        caller: { id: 'forged', role: 'sub' },
        session: { id: 'fake-session', active: true, authorized: true },
        scope: { id: 'fake-scope', kind: 'exclusive' },
        checkpoint: { id: 'fake-checkpoint', verified: true },
        decision_grant: { token: 'fake-grant' },
        user_accepted: true,
      }
      h.setActImpl(async () =>
        markerReply('modeling_observe', { ok: true, op: 'modeling_observe' }),
      )
      const mainRead = resultToResp(await h.modelingCall('/plan', readBody(forgedInput), MAIN))
      expect(mainRead.status, mainRead.text).toBe(200)
      expect(mainRead.json).toEqual({
        ok: true,
        op: 'modeling_observe',
        result: { ok: true, op: 'modeling_observe' },
      })
      expect(h.actCalls).toHaveLength(1)
      const mainCode = h.actCalls[0].code
      const mainContext = modelingBoundContext({
        callerId: 'root',
        role: 'main',
        sessionId: SESSION_ID,
        effect: 'read',
      })!
      expectClosedInstruction(mainCode, mainContext)
      expect(literalOf(mainCode, 'payload')).toEqual({
        op: 'modeling_observe',
        input: forgedInput,
      })
      expect(mainRead.text).not.toContain('x-dsh-delegation')
      expect(mainRead.text).not.toContain(HOLDER)
      expect(h.sessions.getSession(SESSION_ID)?.activePy).toBeNull()

      await h.attachSub()
      const subRead = resultToResp(await h.modelingCall('/plan', readBody(), SUB))
      expect(subRead.status, subRead.text).toBe(200)
      expectClosedInstruction(
        h.actCalls[1].code,
        modelingBoundContext({
          callerId: 'child',
          role: 'sub',
          sessionId: SESSION_ID,
          effect: 'read',
        })!,
      )

      h.setActImpl(async () =>
        markerReply('modeling_bevel_add', { ok: true, op: 'modeling_bevel_add' }),
      )
      const mainWrite = resultToResp(await h.modelingCall('/act', writeBody(), MAIN))
      expect(mainWrite.status, mainWrite.text).toBe(200)
      expectClosedInstruction(
        h.actCalls[2].code,
        modelingBoundContext({
          callerId: 'root',
          role: 'main',
          sessionId: SESSION_ID,
          effect: 'write',
        })!,
      )

      await h.grantSub()
      const subWrite = resultToResp(await h.modelingCall('/act', writeBody(), SUB))
      expect(subWrite.status, subWrite.text).toBe(200)
      expectClosedInstruction(
        h.actCalls[3].code,
        modelingBoundContext({
          callerId: 'child',
          role: 'sub',
          sessionId: SESSION_ID,
          effect: 'write',
        })!,
      )
      expect(h.sessions.getSession(SESSION_ID)?.activePy).toBeNull()
      expect(h.app.context.leases.view().holder).toBe(HOLDER)

      h.actCalls.length = 0
      const bareRead = resultToResp(await h.noProofCall('/plan', readBody(), MAIN))
      expect(bareRead.status, bareRead.text).toBe(409)
      expect(bareRead.json).toMatchObject({ ok: false, code: 'scope_forbidden' })
      const bareWrite = resultToResp(await h.noProofCall('/act', writeBody(), MAIN))
      expect(bareWrite.status, bareWrite.text).toBe(409)
      expect(bareWrite.json).toMatchObject({ ok: false, code: 'scope_forbidden' })
      const wrongSession = resultToResp(
        await h.modelingCall('/plan', { ...readBody(), sessionId: 'user-gui:other' }, MAIN),
      )
      expect(wrongSession.status, wrongSession.text).toBe(409)
      expect(h.actCalls).toHaveLength(0)
    } finally {
      await h.close()
    }
  })

  it('revalidates after beginPy: revocation, pause, disconnect, channel close, delegation end and instance change', async () => {
    const cases: Array<{
      name: string
      caller: 'main' | 'sub'
      hook: (h: Harness) => void
      code: string
      cleanup?: (h: Harness) => void
    }> = [
      {
        name: 'revoked grant',
        caller: 'sub',
        hook: (h) => {
          const revoked = h.sessions.revoke(MAIN, SESSION_ID)
          if (!revoked.ok) throw new Error('revoke failed')
        },
        code: 'scope_required',
      },
      {
        name: 'paused',
        caller: 'main',
        hook: (h) => {
          h.sessions.applyHumanPause(INSTANCE_ID, true)
        },
        code: 'human_paused',
        cleanup: (h) => {
          h.sessions.applyHumanPause(INSTANCE_ID, false)
        },
      },
      {
        name: 'instance disconnected',
        caller: 'main',
        hook: (h) => {
          h.setInstanceReady(false)
        },
        code: 'session_in_use',
      },
      {
        name: 'ipc channel closed',
        caller: 'main',
        hook: (h) => {
          h.app.delegation.close()
        },
        code: 'scope_forbidden',
      },
      {
        name: 'delegation ended',
        caller: 'sub',
        hook: (h) => {
          h.fixture.end()
          h.app.delegation.receive({ kind: 'ended', runId: h.fixture.link.runId })
        },
        code: 'scope_forbidden',
      },
      {
        name: 'same instance changed',
        caller: 'main',
        hook: (h) => {
          const session = h.sessions.getSession(SESSION_ID)
          if (!session) throw new Error('missing session')
          session.instanceId = 'inst-other'
        },
        code: 'session_in_use',
      },
    ]
    for (const item of cases) {
      const h = await createHarness()
      try {
        if (item.caller === 'sub') {
          await h.attachSub()
          await h.grantSub()
        }
        h.setActImpl(async () => markerReply('modeling_bevel_add', { ok: true }))
        wrapBeginPy(h, () => item.hook(h))
        const result = resultToResp(
          await h.modelingCall('/act', writeBody(), item.caller === 'sub' ? SUB : MAIN),
        )
        expect(result.status, item.name + ': ' + result.text).toBe(409)
        expect(result.json?.ok, item.name).toBe(false)
        expect(result.json?.code, item.name).toBe(item.code)
        expect(h.actCalls, item.name).toHaveLength(0)
        expect(h.sessions.getSession(SESSION_ID)?.activePy, item.name).toBeNull()
        item.cleanup?.(h)
      } finally {
        await h.close()
      }
    }
  })

  it('keeps the timeout lock, sanitizes backend errors and never replays', async () => {
    const h = await createHarness()
    try {
      h.setActImpl(async () => {
        const error = Object.assign(new Error('addon timeout at ' + SERVER_PATH + ' ' + SECRET), {
          code: 'addon_timeout',
        })
        throw error
      })
      const timeout = resultToResp(await h.modelingCall('/act', writeBody(), MAIN))
      expect(timeout.status, timeout.text).toBe(409)
      expect(timeout.json).toMatchObject({ ok: false, code: 'py_still_running' })
      expect(h.actCalls).toHaveLength(1)
      expect(h.sessions.getSession(SESSION_ID)?.activePy).not.toBeNull()
      expect(timeout.text).not.toContain('secret')
      expect(timeout.text).not.toContain(SERVER_PATH)
      expect(timeout.text).not.toContain(SECRET)
      h.sessions.endPy(MAIN, SESSION_ID)

      h.actCalls.length = 0
      h.setActImpl(async () => ({
        ...defaultActReply(),
        ok: false,
        error: 'failed at ' + SERVER_PATH + ' token=' + SECRET,
      }))
      const failedRead = resultToResp(await h.modelingCall('/plan', readBody(), MAIN))
      expect(failedRead.status, failedRead.text).toBe(200)
      expect(failedRead.json).toMatchObject({ ok: false, code: 'backend_error' })
      expect(failedRead.text).not.toContain('secret')
      expect(failedRead.text).not.toContain(SERVER_PATH)
      expect(failedRead.text).not.toContain(SECRET)
      expect(h.actCalls).toHaveLength(1)

      h.actCalls.length = 0
      h.setActImpl(async () => {
        throw new Error('failed at ' + SERVER_PATH + ' ' + SECRET)
      })
      const failedWrite = resultToResp(await h.modelingCall('/act', writeBody(), MAIN))
      expect(failedWrite.status, failedWrite.text).toBe(200)
      expect(failedWrite.json).toMatchObject({ ok: false, code: 'backend_error' })
      expect(failedWrite.text).not.toContain('secret')
      expect(failedWrite.text).not.toContain(SERVER_PATH)
      expect(failedWrite.text).not.toContain(SECRET)
      expect(h.actCalls).toHaveLength(1)
      expect(h.sessions.getSession(SESSION_ID)?.activePy).toBeNull()
    } finally {
      await h.close()
    }
  })
})
