/**
 * 1.9 supervised Host↔Gateway modeling channel tests.
 *
 * Uses real createGatewayClient, real in-process createApp/router, real
 * DelegationChannel and a real temporary child IPC fixture. Only the Blender
 * engine is faked. Local loopback and project-local child processes only.
 */
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import { nativeRelation } from '../../../../runtime/core/sessions/native-delegation.js'
import type { CallerIdentity } from '../../../../runtime/core/sessions/types.js'
import { DelegationChannel } from '../../../../runtime/http/delegation-channel.js'
import { EXEC_CTX, delegationHeader } from '../../../../src/contracts/exec-context.js'
import type { CallerInfo } from '../../../../src/contracts/exec-context.js'
import { createGatewayClient } from '../../../../src/gateway-client/index.js'
import type { GatewayResult } from '../../../../src/gateway-client/index.js'
import * as delegationChannel from '../../../../src/host/backend/delegation-channel.js'
import { freePort } from '../../../helpers/backend.js'

const HOST_ID = 'host-a'
const INSTANCE_ID = 'inst-1'
const SESSION_ID = 'user-gui:inst-1'
const MAIN: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
}
const SUB: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'child',
  agentId: 'child',
  parentAgentId: 'root',
  role: 'subagent',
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

async function waitUntil(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition')
    await delay(10)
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

async function openChannel(port: number, hostId: string) {
  const child = await startIpcEcho()
  delegationChannel.bindChildChannel(child, port, hostId)
  const channel = new DelegationChannel()
  const receive = (msg: unknown) => channel.receive(msg)
  channel.connect((data) => {
    if (child.connected) child.send(data)
  })
  child.on('message', receive)
  return {
    child,
    channel,
    async close() {
      child.off('message', receive)
      channel.close()
      await stopIpcEcho(child)
    },
  }
}

function issueHeader(
  caller: CallerInfo,
  guard: { isLive: () => boolean; link?: ReturnType<typeof makeLink>['link'] },
  path: string,
  body: string,
  port: number,
): string {
  return EXEC_CTX.run({ caller }, () =>
    delegationChannel.withSupervisedModelingCall(guard, () => {
      const headers = delegationHeader('http://127.0.0.1:' + port, 'POST', path, body)
      return headers['x-dsh-delegation'] || ''
    }),
  )
}

const modelingBody = (op = 'modeling_observe') =>
  JSON.stringify({
    modeling: { version: 1, op, input: {} },
    sessionId: SESSION_ID,
    instanceId: INSTANCE_ID,
    holder: 'plugin-pid-123',
  })

afterEach(() => {
  vi.useRealTimers()
})

describe('supervised modeling IPC proof', () => {
  it('binds one-time proof to caller, method, path and actual body for main without fake relation', async () => {
    const port = await freePort()
    const setup = await openChannel(port, HOST_ID)
    try {
      const body = modelingBody()
      const key = issueHeader(MAIN, { isLive: () => true }, '/plan', body, port)
      expect(key).toBeTruthy()
      const gatewayCaller: CallerIdentity = { ...MAIN }
      const proof = await setup.channel.verifyModeling(gatewayCaller, key, 'POST', '/plan', body)
      expect(proof?.role).toBe('main')
      expect(proof?.live()).toBe(true)
      expect(nativeRelation(gatewayCaller)).toBeUndefined()
      expect(await setup.channel.verifyModeling({ ...MAIN }, key, 'POST', '/plan', body)).toBeNull()

      const variants: Array<[string, string, string, CallerIdentity]> = [
        ['POST', '/plan', body + ' ', MAIN],
        ['GET', '/plan', body, MAIN],
        ['POST', '/act', body, MAIN],
        ['POST', '/plan', body, { ...MAIN, agentId: 'agent-other' }],
      ]
      for (const [method, path, tampered, caller] of variants) {
        const fresh = issueHeader(MAIN, { isLive: () => true }, '/plan', body, port)
        expect(
          await setup.channel.verifyModeling({ ...caller }, fresh, method, path, tampered),
        ).toBeNull()
        expect(
          await setup.channel.verifyModeling({ ...MAIN }, fresh, 'POST', '/plan', body),
        ).toBeNull()
      }

      const modelingKey = issueHeader(MAIN, { isLive: () => true }, '/plan', body, port)
      expect(await setup.channel.verify({ ...MAIN }, modelingKey, 'POST', '/plan', body)).toBe(
        false,
      )
      expect(
        await setup.channel.verifyModeling({ ...MAIN }, modelingKey, 'POST', '/plan', body),
      ).toBeNull()

      const oldLink = makeLink('root', 'child', 'run-old')
      const oldKey = delegationChannel.issueDelegation(
        port,
        oldLink.link,
        SUB,
        'POST',
        '/lease',
        '{}',
      )
      expect(
        await setup.channel.verifyModeling({ ...SUB }, oldKey, 'POST', '/lease', '{}'),
      ).toBeNull()
      expect(await setup.channel.verify({ ...SUB }, oldKey, 'POST', '/lease', '{}')).toBe(false)

      let canIssue = true
      expect(() =>
        EXEC_CTX.run({ caller: MAIN }, () =>
          delegationChannel.withSupervisedModelingCall({ isLive: () => canIssue }, () => {
            canIssue = false
            return delegationHeader('http://127.0.0.1:' + port, 'POST', '/plan', body)
          }),
        ),
      ).toThrow()
      expect(() =>
        EXEC_CTX.run({ caller: MAIN }, () =>
          delegationChannel.withSupervisedModelingCall({ isLive: () => false }, () => null),
        ),
      ).toThrow()
    } finally {
      await setup.close()
    }
  })

  it('reuses real active delegation for sub proof, keeps old relation and rejects fake links', async () => {
    const port = await freePort()
    const setup = await openChannel(port, HOST_ID)
    const fixture = makeLink('root', 'child', 'run-1')
    try {
      const body = modelingBody()
      const key = issueHeader(
        SUB,
        { isLive: () => fixture.link.live(), link: fixture.link },
        '/plan',
        body,
        port,
      )
      const gatewayCaller: CallerIdentity = { ...SUB }
      const proof = await setup.channel.verifyModeling(gatewayCaller, key, 'POST', '/plan', body)
      expect(proof?.role).toBe('subagent')
      expect(proof?.live()).toBe(true)
      expect(nativeRelation(gatewayCaller)).toMatchObject({
        parentId: 'root',
        childId: 'child',
        runId: 'run-1',
      })
      fixture.end()
      await waitUntil(() => !proof!.live() && !nativeRelation(gatewayCaller))
      expect(nativeRelation(gatewayCaller)).toBeUndefined()

      expect(() =>
        EXEC_CTX.run({ caller: MAIN }, () =>
          delegationChannel.withSupervisedModelingCall(
            { isLive: () => true, link: fixture.link },
            () => null,
          ),
        ),
      ).toThrow()
      expect(() =>
        EXEC_CTX.run({ caller: SUB }, () =>
          delegationChannel.withSupervisedModelingCall({ isLive: () => true }, () => null),
        ),
      ).toThrow()
      const wrong = makeLink('other-parent', 'child', 'run-2')
      expect(() =>
        EXEC_CTX.run({ caller: SUB }, () =>
          delegationChannel.withSupervisedModelingCall(
            { isLive: () => true, link: wrong.link },
            () => null,
          ),
        ),
      ).toThrow()
      const ended = makeLink('root', 'child', 'run-3')
      ended.end()
      expect(() =>
        EXEC_CTX.run({ caller: SUB }, () =>
          delegationChannel.withSupervisedModelingCall(
            { isLive: () => true, link: ended.link },
            () => null,
          ),
        ),
      ).toThrow()
    } finally {
      await setup.close()
    }
  })

  it('expires modeling tickets after 5s and clears the host channel on disconnect', async () => {
    vi.useFakeTimers()
    const store = delegationChannel.createTicketStore()
    const subject = { live: () => true }
    const body = modelingBody()
    const key1 = store.issueModeling(subject, MAIN, 'POST', '/plan', body)
    vi.advanceTimersByTime(4999)
    expect(
      store.takeModeling(key1, delegationChannel.fingerprint(MAIN, 'POST', '/plan', body)),
    ).toBe(subject)
    const key2 = store.issueModeling(subject, MAIN, 'POST', '/plan', body)
    vi.advanceTimersByTime(5001)
    expect(
      store.takeModeling(key2, delegationChannel.fingerprint(MAIN, 'POST', '/plan', body)),
    ).toBeUndefined()
    vi.useRealTimers()

    const oldLink = makeLink('root', 'child', 'run-store')
    const oldKey = store.issue(oldLink.link, SUB, 'POST', '/lease', '{}')
    expect(
      store.takeModeling(oldKey, delegationChannel.fingerprint(SUB, 'POST', '/lease', '{}')),
    ).toBeUndefined()
    const modelKey = store.issueModeling(subject, MAIN, 'POST', '/plan', body)
    expect(
      store.take(modelKey, delegationChannel.fingerprint(MAIN, 'POST', '/plan', body)),
    ).toBeUndefined()

    const port = await freePort()
    const setup = await openChannel(port, HOST_ID)
    const key = issueHeader(MAIN, { isLive: () => true }, '/plan', body, port)
    expect(key).toBeTruthy()
    await setup.close()
    await waitUntil(() => {
      try {
        delegationChannel.issueModelingCall(port, { live: () => true }, MAIN, 'POST', '/plan', body)
        return false
      } catch {
        return true
      }
    })
    const next = await openChannel(port, HOST_ID)
    try {
      expect(await next.channel.verifyModeling({ ...MAIN }, key, 'POST', '/plan', body)).toBeNull()
    } finally {
      await next.close()
    }
  })

  it('keeps native sub session permissions and old delegation relation through the real Router', async () => {
    const parent: CallerInfo = {
      hostId: HOST_ID,
      dshSessionId: 'root',
      agentId: 'root',
      role: 'main',
    }
    const sessions = new SessionRegistry(() => [
      { instanceId: INSTANCE_ID, kind: 'user-gui', ready: true },
    ])
    const attached = sessions.attach(parent, { instanceId: INSTANCE_ID })
    if (!attached.ok) throw new Error('parent attach failed: ' + attached.code)
    const reply = (op: string) => ({
      ok: true,
      executed: true,
      ms: 1,
      mainThreadMs: 1,
      stdout: 'MODELING_RESULT ' + JSON.stringify({ op, result: { ok: true, op } }),
      stderr: '',
      error: null,
      traceback: null,
      file: null,
    })
    const engine = {
      act: async (code: unknown) => {
        const text = String(code ?? '')
        const op = text.includes('modeling_bevel_add') ? 'modeling_bevel_add' : 'modeling_observe'
        return reply(op)
      },
      plan: async () => ({ ok: true }),
      stop: () => ({ ok: true }),
    }
    const app = createApp({
      runtimeEnv: createRuntimeEnv(),
      engine: engine as never,
      sessions,
      jobQueue: { close: () => {}, list: () => [], status: () => null } as never,
      addonGateway: { gatewayId: 'gw-supervised', attach: () => {}, close: () => {} } as never,
      addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
      port: 0,
      host: '127.0.0.1',
      homeLayout: { ok: true } as never,
    })
    const started = await app.start()
    if (!started.ok) throw new Error('app start failed: ' + JSON.stringify(started.error))
    const base = 'http://127.0.0.1:' + String(app.port)
    const client = createGatewayClient({ baseUrl: base })
    const child = await startIpcEcho()
    delegationChannel.bindChildChannel(child, app.port, HOST_ID)
    const receive = (msg: unknown) => app.delegation.receive(msg)
    app.delegation.connect((data) => {
      if (child.connected) child.send(data)
    })
    child.on('message', receive)
    const fixture = makeLink('root', 'child', 'run-app')
    const oldCall = (caller: CallerInfo, path: string, body: unknown) =>
      EXEC_CTX.run(
        {
          caller,
          proof: (p, m, pathText, bodyText) =>
            delegationChannel.issueDelegation(p, fixture.link, caller, m, pathText, bodyText),
        },
        () => client.requestJson({ method: 'POST', path, body }),
      )
    const modelingCall = (path: string, body: unknown): Promise<GatewayResult<unknown>> =>
      EXEC_CTX.run({ caller: SUB }, () =>
        delegationChannel.withSupervisedModelingCall(
          { isLive: () => fixture.link.live(), link: fixture.link },
          () => client.requestJson({ method: 'POST', path, body }),
        ),
      )
    try {
      const attachRes = await oldCall(SUB, '/lease', { action: 'attach', instanceId: INSTANCE_ID })
      expect(attachRes.ok, JSON.stringify(attachRes)).toBe(true)

      const readRes = await modelingCall('/plan', {
        modeling: { version: 1, op: 'modeling_observe', input: {} },
        sessionId: SESSION_ID,
        instanceId: INSTANCE_ID,
      })
      expect(readRes.ok, JSON.stringify(readRes)).toBe(true)

      const writeBody = {
        modeling: { version: 1, op: 'modeling_bevel_add', input: {} },
        sessionId: SESSION_ID,
        instanceId: INSTANCE_ID,
        py: true,
        write_scope: 'exclusive',
      }
      const denied = await modelingCall('/act', writeBody)
      expect(denied.ok).toBe(false)
      if (!denied.ok) {
        expect(denied.failure.http).toBe(409)
        expect(denied.failure.code).toBe('scope_required')
      }

      const grantRes = await oldCall(parent, '/lease', {
        action: 'grant',
        sessionId: SESSION_ID,
        scopes: ['exclusive'],
        targetDshSessionId: 'child',
        targetAgentId: 'child',
      })
      expect(grantRes.ok, JSON.stringify(grantRes)).toBe(true)

      const allowed = await modelingCall('/act', writeBody)
      expect(allowed.ok, JSON.stringify(allowed)).toBe(true)
    } finally {
      child.off('message', receive)
      await stopIpcEcho(child)
      await app.stop()
    }
  })
})
