/**
 * 1.35 production recipe transport integration fixture.
 *
 * Uses the real blender_op tool registration path, real Gateway HTTP /plan and
 * /act routes, real SessionRegistry/lease/py gates, real GatewayClient and a
 * real temporary child IPC supervised modeling proof. Only the Blender engine
 * is faked; the Python entry is covered by the real Blender factory fixture.
 */
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { sharedEndpointPath } from '../../../../runtime/gateway/owner.js'
import { resetHomeCache } from '../../../../runtime/home.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import { EXEC_CTX } from '../../../../src/contracts/exec-context.js'
import type { CallerInfo } from '../../../../src/contracts/exec-context.js'
import { resolveGatewayPath } from '../../../../src/constants.js'
import { createGatewayClient } from '../../../../src/gateway-client/index.js'
import type { GatewayClient, GatewayResult } from '../../../../src/gateway-client/index.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import {
  installNativeDelegation,
  activeDelegation,
} from '../../../../src/host/native-delegation.js'
import type { HostContext } from '../../../../src/host/context.js'
import * as delegationChannel from '../../../../src/host/backend/delegation-channel.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import { registerToolSurface } from '../../../../src/plugin-surfaces.js'
import {
  createKernelTransportBinding,
  mergeModelingOpBindings,
} from '../../../../src/modeling/operators/kernel-transport.js'
import { createRecipeTransport } from '../../../../src/modeling/operators/recipe-transport.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'
import { validateModelingRequest } from '../../../../runtime/core/dispatcher/modeling.js'
import { createFakeContext } from '../../../helpers/fake-context.js'
import { pkgPath } from '../../../helpers/pkg.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const HOST = '127.0.0.1'
const HOST_ID = 'host-a'
const INSTANCE_ID = 'inst-1'
const SESSION_ID = 'user-gui:inst-1'
const MARKER = 'MODELING_RESULT '
const GENERATORS = [
  'surface_loft',
  'vehicle_base',
  'vehicle_loft',
  'vehicle_panels',
  'vehicle_regions',
  'shape_loft',
  'shape_panels',
  'shape_regions',
  'human_base',
  'human_head',
  'asm_repair',
]
const LOCKED = [
  'blockout_base',
  'blockout_batch',
  'shape_revolve',
  'plan_build',
  'pipe_run',
  ...GENERATORS,
]
const KERNEL = ['4.1', '4.2', '4.9', '4.10']
const RECIPE_PREREQS = [...KERNEL, '8.2', '8.3', '8.8']
const RES = {
  id: '11111111-2222-4333-8444-555555555555',
  kind: 'object',
  revision: 1,
  generation: 0,
}
const SHA = 'a'.repeat(64)
const MESH_ID = '33333333-2222-4333-8444-555555555555'
const MAIN: CallerInfo = { hostId: HOST_ID, dshSessionId: 'root', agentId: 'root', role: 'main' }
const SUB: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'child',
  agentId: 'child',
  parentAgentId: 'root',
  role: 'subagent',
}
const ENV_KEYS = [
  'DSH_HOME',
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_WORKDIR',
  'DSH_HOST_ID',
  'DSH_BLENDER_GATEWAY_ENTRY',
  KEY,
] as const
const BASELINE = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]))
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'recipe-transport')
const roots: string[] = []
const disposers: Array<() => void> = []
const shutdown: Array<() => void | Promise<void>> = []

type Profile = 'web' | 'desktop'
type ActImpl = (call: {
  code: string
  instanceId: string
}) => Promise<Record<string, unknown>> | Record<string, unknown>

interface GatewayHarness {
  app: ReturnType<typeof createApp>
  sessions: SessionRegistry
  client: GatewayClient
  base: string
  actCalls: Array<{ code: string; instanceId: string }>
  planCalls: Array<{ op: string; args: unknown }>
  child: ChildProcess
  setActImpl(fn: ActImpl): void
  rawCall(
    pathText: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; text: string; json: any }>
}

interface Surface {
  fake: ReturnType<typeof createFakeContext>
  recipe: ReturnType<typeof createRecipeTransport>
  tool(name: string): Record<string, any>
  run(name: string, args: Record<string, unknown>, exec?: unknown): Promise<Record<string, unknown>>
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('expected object')
  return value as Record<string, unknown>
}

function violations(schema: unknown, value: unknown): string[] {
  return validateJsonSchemaValue(schema as JsonSchemaNode, value)
}

function isolatedHome(): string {
  mkdirSync(ARTIFACT_ROOT, { recursive: true })
  const home = mkdtempSync(path.join(ARTIFACT_ROOT, 'h-'))
  roots.push(home)
  return home
}

function rolloutEnv(profile: Profile, enable: readonly string[], version = ALPHA2): string {
  return JSON.stringify({ [profile]: { version, enable: [...enable] } })
}

function configureEnv(home: string): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  delete process.env.DSH_BLENDER_GATEWAY_ENTRY
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = 'web'
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  process.env.DSH_HOST_ID = HOST_ID
  delete process.env[KEY]
  resetHomeCache()
  resetDnnHomeCache()
}

function markerReply(op: string, result: unknown): Record<string, unknown> {
  return {
    ok: true,
    executed: true,
    ms: 1,
    mainThreadMs: 1,
    stdout: MARKER + JSON.stringify({ op, result }),
    stderr: '',
    error: null,
    traceback: null,
    file: null,
  }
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

function recipeDomain(
  op: string,
  persistence: string | null = 'keep_live',
): Record<string, unknown> {
  return {
    ok: true,
    committed: persistence !== null,
    complete: true,
    op,
    targets: [],
    affected: persistence === null ? [] : [RES],
    persistence,
    observations:
      persistence === null
        ? []
        : [
            {
              target: RES,
              view: 'evaluated',
              revisions: { [RES.id]: RES.revision, [MESH_ID]: 1 },
              digest: SHA,
              coverage: 'complete',
              data: {
                space: 'world',
                counts: { vertices: 8, faces: 6 },
                bounds: null,
                empty: false,
              },
            },
          ],
    artifacts:
      persistence === null ? [] : [{ id: 'obs-' + RES.id, kind: 'observation', reference: SHA }],
    failure: null,
    domain: { op: 'inner-' + op },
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

// Some OS ephemeral ranges include ports blocked by Fetch (e.g. 5060).
// Probe a dynamic/private port before startup. A bind conflict fails the test.
async function recipePort(): Promise<number> {
  const port = randomInt(49_152, 65_536)
  const probe = createServer()
  await once(probe.listen(port, HOST), 'listening')
  await once(probe.close(), 'close')
  return port
}

async function startGateway(): Promise<GatewayHarness> {
  configureEnv(isolatedHome())
  let actImpl: ActImpl = async () => defaultActReply()
  const actCalls: Array<{ code: string; instanceId: string }> = []
  const planCalls: Array<{ op: string; args: unknown }> = []
  const sessions = new SessionRegistry(() => [
    { instanceId: INSTANCE_ID, kind: 'user-gui', ready: true },
  ])
  const attached = sessions.attach(MAIN, { instanceId: INSTANCE_ID })
  if (!attached.ok) throw new Error('main attach failed: ' + attached.code)
  const engine = {
    act: async (code: unknown, _timeoutMs = 120000, _file: unknown = null, instanceId = '') => {
      const call = { code: String(code ?? ''), instanceId }
      actCalls.push(call)
      return actImpl(call)
    },
    plan: async (op: unknown, args: unknown) => {
      planCalls.push({ op: String(op ?? ''), args })
      return { ok: true, legacy: true }
    },
    stop: () => ({ ok: true }),
  }
  const app = createApp({
    runtimeEnv: createRuntimeEnv(),
    engine: engine as never,
    sessions,
    jobQueue: { close: () => {}, list: () => [], status: () => null } as never,
    addonGateway: { gatewayId: 'gw-recipe', attach: () => {}, close: () => {} } as never,
    addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
    port: await recipePort(),
    host: HOST,
    homeLayout: { ok: true } as never,
  })
  shutdown.push(() => app.stop())
  const started = await app.start()
  if (!started.ok) throw new Error('app start failed: ' + JSON.stringify(started.error))
  const base = 'http://' + HOST + ':' + String(app.port)
  const client = createGatewayClient({ baseUrl: base })
  const child = await startIpcEcho()
  shutdown.push(() => stopIpcEcho(child))
  const receive = (msg: unknown) => app.delegation.receive(msg)
  shutdown.push(() => {
    child.off('message', receive)
    app.delegation.close()
  })
  delegationChannel.bindChildChannel(child, app.port, HOST_ID)
  app.delegation.connect((data) => {
    if (child.connected) child.send(data)
  })
  child.on('message', receive)
  return {
    app,
    sessions,
    client,
    base,
    actCalls,
    planCalls,
    child,
    setActImpl(fn: ActImpl) {
      actImpl = fn
    },
    async rawCall(pathText, body, headers = {}) {
      const h: Record<string, string> = { ...headers }
      if (body !== undefined) h['content-type'] = 'application/json'
      const res = await fetch(base + pathText, {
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
    },
  }
}

function gatewayBindingForTest(gateway: GatewayHarness): GatewayBinding {
  return {
    client: gateway.client,
    ensureReady: async () => ({ ok: true }),
    endpoint: () => ({
      port: gateway.app.port,
      host: HOST,
      baseUrl: gateway.base,
      protocol: 'http:',
    }),
    supervisor: {} as never,
  } as unknown as GatewayBinding
}

function createSurface(
  gateway: GatewayHarness,
  profile: Profile,
  rollout: string | undefined,
): Surface {
  process.env.DSH_BLENDER_PROFILE = profile
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  const fake = createFakeContext()
  ;(fake.ctx as HostContext).profileContext = { name: profile }
  const binding = gatewayBindingForTest(gateway)
  const selectors = operatorSelectors(profile)
  const workflow = workflowSelectors(profile)
  const kernel = createKernelTransportBinding({ binding, selectors, workflow })
  const recipe = createRecipeTransport(binding, workflow)
  const base = mergeModelingOpBindings(undefined, kernel)
  const withRecipe = base && recipe ? { ...base, recipe } : base
  registerToolSurface(fake.ctx, binding, withRecipe)
  disposers.push(() => fake.dispose())
  return {
    fake,
    recipe,
    tool(name) {
      const tool = fake.tools.find((entry) => entry.name === name)
      if (!tool) throw new Error('missing tool ' + name)
      return tool as unknown as Record<string, any>
    },
    async run(name, args, exec = {}) {
      const tool = this.tool(name)
      if (typeof tool.execute !== 'function') throw new Error('missing execute ' + name)
      return (await tool.execute(args, exec)) as Record<string, unknown>
    },
  }
}

function execMain(): Record<string, unknown> {
  return {
    agent: {
      id: 'root',
      options: { subagentDepth: 0 },
      session: { id: 'root', header: { id: 'root', origin: 'main', delegationDepth: 0 } },
    },
    signal: new AbortController().signal,
    callId: 'call-main',
  }
}

function execSub(agent: Record<string, unknown>): Record<string, unknown> {
  return { agent, signal: new AbortController().signal, callId: 'call-sub' }
}

function installNativeFixture(): {
  child: Record<string, unknown>
  link: NonNullable<ReturnType<typeof activeDelegation>>
  end(): void
} {
  const parent = {
    id: 'root',
    options: { subagentDepth: 0 },
    session: { id: 'root', header: { id: 'root', origin: 'main', delegationDepth: 0 } },
  }
  const child = {
    id: 'child',
    options: { subagentDepth: 1 },
    session: {
      id: 'child',
      header: { id: 'child', origin: 'subagent', parentSession: 'root', delegationDepth: 1 },
    },
  }
  const agents = new Map<string, any>([
    [parent.id, parent],
    [child.id, child],
  ])
  const rootsMap = new WeakMap<object, any>([
    [parent, parent],
    [child, parent],
  ])
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const on = (name: string, receive: (event: unknown) => void) => {
    const set = listeners.get(name) ?? new Set<(event: unknown) => void>()
    set.add(receive)
    listeners.set(name, set)
    return () => {
      set.delete(receive)
    }
  }
  const emit = (name: string, event: unknown) => {
    for (const receive of [...(listeners.get(name) ?? [])]) receive(event)
  }
  const spawnProvider = { name: 'spawn', continuable: true, inheritsParentContext: false }
  const services = {
    agents: { get: (id: string) => agents.get(id) },
    subagents: {
      rootOf: (agent: object) => rootsMap.get(agent) ?? agent,
      getProvider: (name: string) => (name === 'spawn' ? spawnProvider : undefined),
    },
    on,
    effect: () => () => {},
  }
  const host = {
    profileContext: { name: 'web' },
    inject: (_deps: string[], attach: (scope: unknown) => void) => attach(services),
    on,
    effect: services.effect,
  }
  installNativeDelegation(host as never)
  emit('subagent/start', {
    id: 'child',
    parentSessionId: 'root',
    runId: 'run-recipe',
    local: true,
    provider: 'spawn',
  })
  const link = activeDelegation(child)
  if (!link) throw new Error('native delegation fixture did not become live')
  return {
    child,
    link,
    end() {
      emit('subagent/end', { id: 'child', runId: 'run-recipe' })
    },
  }
}

function legacyCall(
  gateway: GatewayHarness,
  caller: CallerInfo,
  link: NonNullable<ReturnType<typeof activeDelegation>>,
  pathText: string,
  body: unknown,
): Promise<GatewayResult<unknown>> {
  return EXEC_CTX.run(
    {
      caller,
      proof: (port, method, p, b) =>
        delegationChannel.issueDelegation(port, link, caller, method, p, b),
    },
    () => gateway.client.requestJson({ method: 'POST', path: pathText, body }),
  )
}

async function attachSub(
  gateway: GatewayHarness,
  link: NonNullable<ReturnType<typeof activeDelegation>>,
): Promise<void> {
  const result = await legacyCall(gateway, SUB, link, '/lease', {
    action: 'attach',
    instanceId: INSTANCE_ID,
  })
  if (!result.ok) throw new Error('sub attach failed: ' + JSON.stringify(result))
}

async function grantSub(
  gateway: GatewayHarness,
  link: NonNullable<ReturnType<typeof activeDelegation>>,
): Promise<void> {
  const result = await legacyCall(gateway, MAIN, link, '/lease', {
    action: 'grant',
    sessionId: SESSION_ID,
    scopes: ['exclusive'],
    targetDshSessionId: 'child',
    targetAgentId: 'child',
  })
  if (!result.ok) throw new Error('sub grant failed: ' + JSON.stringify(result))
}

async function revokeSub(
  gateway: GatewayHarness,
  link: NonNullable<ReturnType<typeof activeDelegation>>,
): Promise<void> {
  const result = await legacyCall(gateway, MAIN, link, '/lease', {
    action: 'revoke',
    sessionId: SESSION_ID,
  })
  if (!result.ok) throw new Error('sub revoke failed: ' + JSON.stringify(result))
}

function parseLiteral(code: string, prefix: string): Record<string, unknown> {
  const line = code.split('\n').find((entry) => entry.startsWith(prefix))
  if (!line || !line.endsWith(')')) throw new Error('missing literal: ' + prefix)
  const inner = JSON.parse(line.slice(prefix.length, -1))
  if (typeof inner !== 'string') throw new Error('literal must be a JSON string')
  return asRecord(JSON.parse(inner))
}

function recipePayloadOf(code: string): Record<string, unknown> {
  return parseLiteral(code, '_dsh_recipe_payload = _dsh_recipe_json.loads(')
}

function recipeContextOf(code: string): Record<string, unknown> {
  return parseLiteral(code, '_dsh_recipe_context = _dsh_recipe_json.loads(')
}

function recipeArgs(
  recipe: string,
  input: Record<string, unknown> = {},
  sessionId = SESSION_ID,
): Record<string, unknown> {
  return { action: 'plan', op: recipe, args: input, session_id: sessionId }
}

function receiptOf(value: Record<string, unknown>): Record<string, unknown> {
  if (typeof value.text !== 'string') throw new Error('missing text result')
  return asRecord(JSON.parse(value.text))
}

beforeAll(() => {
  expect(existsSync(resolveGatewayPath())).toBe(true)
})

afterEach(async () => {
  const errors: unknown[] = []
  for (const close of [...shutdown.splice(0).reverse(), ...disposers.splice(0).reverse()]) {
    try {
      await close()
    } catch (error) {
      errors.push(error)
    }
  }
  for (const dir of roots.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch (error) {
      errors.push(error)
    }
  }
  for (const key of ENV_KEYS) {
    const value = BASELINE.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetHomeCache()
  resetDnnHomeCache()
  if (errors.length) throw new AggregateError(errors, 'recipe fixture cleanup failed')
})

describe('recipe transport rollout and surface', () => {
  it('gates recipe forwarding on 8.8 plus prerequisites without expanding P actions', async () => {
    const gateway = await startGateway()
    const env = { DSH_BLENDER_MODELING_ROLLOUT: rolloutEnv('web', RECIPE_PREREQS) }
    expect(
      workflowSelectors('web', env).recipeActions(
        () => 'legacy',
        () => 'candidate',
      ),
    ).toBe('candidate')
    expect(
      workflowSelectors('desktop', env).recipeActions(
        () => 'legacy',
        () => 'candidate',
      ),
    ).toBe('legacy')
    for (const omitted of ['4.1', '4.2', '4.9', '4.10', '8.2', '8.3', '8.8']) {
      const partial = {
        [KEY]: rolloutEnv(
          'web',
          RECIPE_PREREQS.filter((id) => id !== omitted),
        ),
      }
      expect(
        workflowSelectors('web', partial).recipeActions(
          () => 'legacy',
          () => 'candidate',
        ),
        omitted,
      ).toBe('legacy')
    }
    const binding = gatewayBindingForTest(gateway)
    const enabled = createRecipeTransport(binding, workflowSelectors('web', env))
    expect(enabled).toBeDefined()
    expect([...enabled!.recipes].sort()).toEqual([...LOCKED, 'fix_clash'].sort())
    const disabled = createRecipeTransport(
      binding,
      workflowSelectors('web', { [KEY]: rolloutEnv('web', ['8.8']) }),
    )
    expect(disabled).toBeUndefined()
    const pOps = MODELING_ACTION_DESCRIPTORS.filter((entry) => entry.owner === 'P').map(
      (entry) => entry.op,
    )
    for (const name of LOCKED) expect(pOps).not.toContain(name)
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    expect(surface.tool('blender_op').parameters.properties.op.enum).toEqual(
      expect.arrayContaining(LOCKED),
    )
  })

  it('routes the real blender_op tool call through supervised /act and releases scope', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    let pyHeldDuringAct = false
    gateway.setActImpl(async (call) => {
      pyHeldDuringAct = Boolean(gateway.sessions.getSession(SESSION_ID)?.activePy)
      const recipe = String(recipePayloadOf(call.code).recipe)
      return markerReply(
        recipe,
        recipeDomain(recipe, recipe === 'shape_revolve' ? 'bake' : 'keep_live'),
      )
    })
    const input = {
      name: 'entry',
      parts: [{ id: 'p', prim: 'box', size_mm: [10, 10, 10], at_mm: [0, 0, 5] }],
    }
    const result = await surface.run('blender_op', recipeArgs('blockout_base', input), execMain())
    expect(violations(surface.tool('blender_op').output.schema, result)).toEqual([])
    expect(receiptOf(result)).toMatchObject({
      ok: true,
      committed: true,
      op: 'blockout_base',
      persistence: 'keep_live',
    })
    expect(asRecord(result.envelope)).toMatchObject({
      contract: 'receipt.v2',
      op: 'blockout_base',
      verdict: 'pass',
    })
    expect(gateway.planCalls).toHaveLength(0)
    expect(gateway.actCalls).toHaveLength(1)
    expect(pyHeldDuringAct).toBe(true)
    expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeFalsy()
    const call = gateway.actCalls[0]
    expect(recipePayloadOf(call.code)).toEqual({ recipe: 'blockout_base', input })
    expect(recipeContextOf(call.code)).toEqual({
      caller: { id: 'root', role: 'main' },
      session: { id: SESSION_ID, active: true, authorized: true },
      scope: { id: SESSION_ID, kind: 'exclusive' },
    })
    expect(call.instanceId).toBe(INSTANCE_ID)
    const second = await surface.run(
      'blender_op',
      recipeArgs('shape_revolve', {
        profile: [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        name: 'r',
      }),
      execMain(),
    )
    expect(receiptOf(second)).toMatchObject({ ok: true, op: 'shape_revolve' })
    expect(gateway.actCalls).toHaveLength(2)
    expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeFalsy()
  })

  it('protects the generator and repair names on the same exclusive route', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    gateway.setActImpl(async (call) => {
      const { recipe } = recipePayloadOf(call.code)
      return markerReply(String(recipe), recipeDomain(String(recipe), 'bake'))
    })
    for (const name of GENERATORS) {
      const input = name === 'asm_repair' ? { dry_run: false } : {}
      const out = await surface.run('blender_op', recipeArgs(name, input), execMain())
      expect(receiptOf(out)).toMatchObject({ ok: true, committed: true, op: name })
      expect(gateway.planCalls).toHaveLength(0)
      expect(recipePayloadOf(gateway.actCalls.at(-1)!.code)).toEqual({ recipe: name, input })
    }
    for (const args of [
      { scope: { kind: 'exclusive', id: SESSION_ID } },
      { dry_run: true, args: { dry_run: false } },
    ]) {
      const invalid = await surface.run('blender_op', recipeArgs('asm_repair', args), execMain())
      expect(receiptOf(invalid)).toMatchObject({ ok: false, failure: { code: 'invalid_params' } })
    }
    expect(gateway.actCalls).toHaveLength(GENERATORS.length)
    // fix_clash is a dispatcher alias, absent from the public plan enum.
    expect(surface.tool('blender_op').parameters.properties.op.enum).not.toContain('fix_clash')
    const alias = await EXEC_CTX.run({ caller: MAIN }, () =>
      surface.recipe!.invoke(
        { op: 'fix_clash', input: { dry_run: false }, session_id: SESSION_ID },
        execMain(),
      ),
    )
    expect(receiptOf(asRecord(alias))).toMatchObject({ ok: true, committed: true, op: 'fix_clash' })
    expect(recipePayloadOf(gateway.actCalls.at(-1)!.code).recipe).toBe('fix_clash')
    gateway.setActImpl(async () => markerReply('vehicle_panels', recipeDomain('vehicle_panels')))
    const bad = await surface.run('blender_op', recipeArgs('vehicle_panels'), execMain())
    expect(receiptOf(bad)).toMatchObject({ ok: false, failure: { recovery: 'needs_recovery' } })
    expect(gateway.planCalls).toHaveLength(0)
  })

  it('keeps legacy /plan behavior when 8.8 is disabled', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', KERNEL))
    expect(surface.recipe).toBeUndefined()
    const result = await surface.run(
      'blender_op',
      recipeArgs('blockout_base', { name: 'legacy' }),
      execMain(),
    )
    expect(gateway.actCalls).toHaveLength(0)
    expect(gateway.planCalls.map((call) => call.op)).toEqual(['blockout_base'])
    expect(result.text).toBeTypeOf('string')
  })

  it('explicitly rejects a bound recipe transport after the switch turns off instead of falling back', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    expect(surface.recipe).toBeDefined()
    process.env[KEY] = rolloutEnv('web', KERNEL)
    const result = receiptOf(
      await surface.run('blender_op', recipeArgs('blockout_base', { name: 'off' }), execMain()),
    )
    expect(result.ok).toBe(false)
    expect(asRecord(result.failure).code).toBe('unsupported')
    expect(gateway.actCalls).toHaveLength(0)
    expect(gateway.planCalls).toHaveLength(0)
  })
})

describe('recipe authorization, rejection and recovery', () => {
  it('rejects unauthorized callers, revoked sub grants, lease conflicts, bad sessions and recipe on /plan', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    gateway.setActImpl(async () =>
      markerReply('blockout_base', recipeDomain('blockout_base', 'keep_live')),
    )
    const native = installNativeFixture()
    try {
      await attachSub(gateway, native.link)
      const ungranted = receiptOf(
        await surface.run(
          'blender_op',
          recipeArgs('blockout_base', { name: 'sub' }),
          execSub(native.child),
        ),
      )
      expect(ungranted.ok).toBe(false)
      expect(asRecord(ungranted.failure).code).toBe('scope_forbidden')
      expect(gateway.actCalls).toHaveLength(0)

      await grantSub(gateway, native.link)
      const granted = receiptOf(
        await surface.run(
          'blender_op',
          recipeArgs('blockout_base', { name: 'sub' }),
          execSub(native.child),
        ),
      )
      expect(granted.ok).toBe(true)
      expect(gateway.actCalls).toHaveLength(1)
      expect(recipeContextOf(gateway.actCalls[0].code)).toMatchObject({
        caller: { id: 'child', role: 'sub' },
        scope: { id: SESSION_ID, kind: 'exclusive' },
      })
      await revokeSub(gateway, native.link)
      const revoked = receiptOf(
        await surface.run(
          'blender_op',
          recipeArgs('blockout_base', { name: 'sub' }),
          execSub(native.child),
        ),
      )
      expect(revoked.ok).toBe(false)
      expect(asRecord(revoked.failure).code).toBe('scope_forbidden')
      expect(gateway.actCalls).toHaveLength(1)

      const aborted = new AbortController()
      aborted.abort()
      const abortedResult = receiptOf(
        await surface.run('blender_op', recipeArgs('blockout_base', { name: 'abort' }), {
          ...execMain(),
          signal: aborted.signal,
        }),
      )
      expect(abortedResult.ok).toBe(false)
      expect(asRecord(abortedResult.failure).code).toBe('caller_identity_required')
      expect(gateway.actCalls).toHaveLength(1)

      const missing = receiptOf(
        await surface.run(
          'blender_op',
          recipeArgs('blockout_base', { name: 'x' }, 'user-gui:missing'),
          execMain(),
        ),
      )
      expect(missing.ok).toBe(false)
      expect(asRecord(missing.failure).code).toBe('session_not_ready')
      expect(gateway.actCalls).toHaveLength(1)

      const release = await gateway.rawCall('/release', {
        holder: 'plugin-pid-' + String(process.pid),
      })
      expect(release.status, release.text).toBe(200)
      const otherLease = await gateway.rawCall(
        '/lease',
        { holder: 'other' },
        {
          'x-dsh-host-id': HOST_ID,
          'x-dsh-session-id': 'root',
          'x-dsh-agent-id': 'root',
          'x-dsh-agent-role': 'main',
        },
      )
      expect(otherLease.status, otherLease.text).toBe(200)
      const leased = receiptOf(
        await surface.run('blender_op', recipeArgs('blockout_base', { name: 'x' }), execMain()),
      )
      expect(leased.ok).toBe(false)
      expect(asRecord(leased.failure).code).toBe('scope_conflict')
      expect(gateway.actCalls).toHaveLength(1)
      expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeFalsy()
      await gateway.rawCall('/release', { holder: 'other' })
    } finally {
      native.end()
    }
    const recipeBody = {
      modeling: { version: 1, recipe: 'blockout_base', input: { name: 'raw' } },
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
      py: true,
      write_scope: 'exclusive',
    }
    expect(validateModelingRequest(recipeBody, 'plan')).toMatchObject({
      ok: false,
      code: 'unsupported',
    })
    const noProofAct = await gateway.rawCall('/act', recipeBody)
    expect(noProofAct.status).toBe(409)
    expect(noProofAct.json.code).toBe('scope_forbidden')
    const noProofPlan = await gateway.rawCall('/plan', recipeBody)
    expect(noProofPlan.status).toBe(409)
    expect(gateway.actCalls).toHaveLength(1)
  })

  it('handles dry_run safely, missing runtime and unsupported recipe without legacy fallback', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const planPreview = {
      ok: true,
      committed: false,
      complete: true,
      op: 'plan_build',
      targets: [],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      domain: { ok: true, dry_run: true, would_create: [], skipped: [], diagnostics: [] },
    }
    gateway.setActImpl(async (call) => {
      const payload = recipePayloadOf(call.code)
      if (payload.recipe === 'plan_build') return markerReply('plan_build', planPreview)
      return defaultActReply()
    })
    const dry = await surface.run(
      'blender_op',
      recipeArgs('plan_build', { dry_run: true }),
      execMain(),
    )
    expect(receiptOf(dry)).toMatchObject({ ok: true, committed: false, op: 'plan_build' })
    expect(gateway.actCalls).toHaveLength(1)
    expect(recipePayloadOf(gateway.actCalls[0].code)).toEqual({
      recipe: 'plan_build',
      input: { dry_run: true },
    })

    const forbiddenDry = receiptOf(
      await surface.run(
        'blender_op',
        recipeArgs('blockout_base', { name: 'x', dry_run: true }),
        execMain(),
      ),
    )
    expect(forbiddenDry.ok).toBe(false)
    expect(asRecord(forbiddenDry.failure).code).toBe('invalid_params')
    expect(gateway.actCalls).toHaveLength(1)

    const unsupported = await surface.recipe!.invoke(
      { op: 'blockout_export', input: {}, session_id: SESSION_ID },
      execMain(),
    )
    expect(receiptOf(asRecord(unsupported))).toMatchObject({
      ok: false,
      failure: { code: 'unsupported' },
    })
    expect(gateway.actCalls).toHaveLength(1)

    process.env.DSH_BLENDER_GATEWAY_ENTRY = path.join(ARTIFACT_ROOT, 'missing-gateway.js')
    const missing = receiptOf(
      await surface.run('blender_op', recipeArgs('blockout_base', { name: 'missing' }), execMain()),
    )
    expect(missing.ok).toBe(false)
    expect(asRecord(missing.failure).code).toBe('unsupported')
    expect(gateway.actCalls).toHaveLength(1)
    expect(gateway.planCalls).toHaveLength(0)
  })

  it('maps unknown or disconnected write results to needs_recovery and recovers on a later call', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const input = {
      name: 'unknown',
      parts: [{ id: 'p', prim: 'box', size_mm: [10, 10, 10], at_mm: [0, 0, 5] }],
    }
    gateway.setActImpl(async () =>
      markerReply('blockout_base', {
        ok: false,
        committed: false,
        complete: false,
        op: 'blockout_base',
        targets: [],
        affected: [],
        persistence: null,
        observations: [],
        artifacts: [],
        failure: {
          code: 'scope_conflict',
          scene_changed: false,
          recovery: 'rejected_before_write',
        },
      }),
    )
    const structured = receiptOf(
      await surface.run('blender_op', recipeArgs('blockout_base', input), execMain()),
    )
    expect(structured.ok).toBe(false)
    expect(asRecord(structured.failure).code).toBe('scope_conflict')
    expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeFalsy()
    const cases: ActImpl[] = [
      async () => ({
        ok: true,
        executed: true,
        ms: 1,
        stdout: '',
        stderr: '',
        error: null,
        traceback: null,
        file: null,
      }),
      async () => markerReply('shape_revolve', recipeDomain('shape_revolve', 'bake')),
      async () => {
        throw new Error('simulated disconnect after write')
      },
    ]
    for (const impl of cases) {
      gateway.setActImpl(impl)
      const result = await surface.run('blender_op', recipeArgs('blockout_base', input), execMain())
      expect(violations(surface.tool('blender_op').output.schema, result)).toEqual([])
      const receipt = receiptOf(result)
      expect(receipt.ok).toBe(false)
      expect(asRecord(receipt.failure)).toMatchObject({
        code: 'modeling_recovery_required',
        scene_changed: 'unknown',
        recovery: 'needs_recovery',
      })
    }
    expect(gateway.planCalls).toHaveLength(0)
    expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeFalsy()
    gateway.setActImpl(async () =>
      markerReply('blockout_base', recipeDomain('blockout_base', 'keep_live')),
    )
    const recovered = await surface.run(
      'blender_op',
      recipeArgs('blockout_base', input),
      execMain(),
    )
    expect(receiptOf(recovered)).toMatchObject({ ok: true, committed: true, op: 'blockout_base' })
    expect(gateway.actCalls).toHaveLength(5)
  })
})

function expectRecipeGateway(gateway: GatewayHarness, calls: number): void {
  const { config, httpState } = gateway.app.context
  expect(httpState.reqCounts.get('/lease')).toBe(calls)
  expect(httpState.reqCounts.get('/act')).toBe(calls)
  expect(gateway.actCalls).toHaveLength(calls)
  expect(existsSync(sharedEndpointPath(HOST_ID))).toBe(true)
  expect(config.source.home.home).toBe(process.env.DSH_BLENDER_PROFILE_HOME)
  expect(config.workDirWsl).toBe(process.env.DSH_BLENDER_WORKDIR)
  expect(gateway.app.port).toBeGreaterThan(10_080)
}

function expectConservative(receipt: Record<string, unknown>, recipe: string): void {
  expect(receipt.ok).toBe(false)
  expect(receipt.op).toBe(recipe)
  expect(receipt.committed).toBe(false)
  expect(receipt.complete).toBe(false)
  expect(receipt.failure).toEqual({
    code: 'modeling_recovery_required',
    scene_changed: 'unknown',
    recovery: 'needs_recovery',
  })
}

function baseInput(): Record<string, unknown> {
  return {
    name: 'x',
    parts: [{ id: 'p', prim: 'box', size_mm: [10, 10, 10], at_mm: [0, 0, 5] }],
  }
}

describe('recipe receipt integrity and bound input checks', () => {
  it('rejects committed repair success when the rescan failed or still found a clash', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const input = { dry_run: false, max_rounds: 1 }
    for (const verdict of ['fail', 'degraded']) {
      const domain = { ok: false, method: 'asm_repair', stage: 'rechecked', verdict }
      const inner = { ...recipeDomain('asm_repair', 'bake'), verdict, domain }
      for (const receipt of [
        { ...recipeDomain('asm_repair', 'bake'), verdict, domain: inner },
        {
          ...recipeDomain('asm_repair', 'bake'),
          verdict: 'pass',
          domain: { ...inner, verdict: 'pass' },
        },
      ]) {
        gateway.setActImpl(async () => markerReply('asm_repair', receipt))
        const out = await surface.run('blender_op', recipeArgs('asm_repair', input), execMain())
        expectConservative(receiptOf(out), 'asm_repair')
      }
    }
    expectRecipeGateway(gateway, 4)
  })

  it('rejects unproven success, cross-op and missing evidence while preserving real evidence', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const input = baseInput()
    const missingComplete = recipeDomain('blockout_base', 'keep_live')
    delete missingComplete.complete
    const withFailure = {
      ...recipeDomain('blockout_base', 'keep_live'),
      failure: { code: 'unsupported', scene_changed: false, recovery: 'rejected_before_write' },
    }
    const noEvidence = {
      ...recipeDomain('blockout_base', 'keep_live'),
      affected: [],
      observations: [],
      artifacts: [],
    }
    const uncommitted = {
      ...recipeDomain('blockout_base', 'keep_live'),
      committed: false,
      persistence: null,
    }
    const invalid = [
      {},
      { ok: true },
      { ...recipeDomain('blockout_base', 'keep_live'), op: 'shape_revolve' },
      noEvidence,
      missingComplete,
      withFailure,
      uncommitted,
    ]
    for (const receipt of invalid) {
      gateway.setActImpl(async () => markerReply('blockout_base', receipt))
      const result = await surface.run('blender_op', recipeArgs('blockout_base', input), execMain())
      expect(violations(surface.tool('blender_op').output.schema, result)).toEqual([])
      expectConservative(receiptOf(result), 'blockout_base')
    }
    gateway.setActImpl(async () =>
      markerReply('blockout_base', recipeDomain('blockout_base', 'keep_live')),
    )
    const valid = receiptOf(
      await surface.run('blender_op', recipeArgs('blockout_base', input), execMain()),
    )
    expect(valid).toMatchObject({
      ok: true,
      committed: true,
      complete: true,
      op: 'blockout_base',
      persistence: 'keep_live',
    })
    expect(valid.affected).toEqual([RES])
    expect(valid.observations).toHaveLength(1)
    expect(valid.artifacts).toHaveLength(1)
  })

  it('checks dry_run previews, read-only pipe runs and batch evidence against bound input', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const previewReceipt = {
      ok: true,
      committed: false,
      complete: true,
      op: 'plan_build',
      targets: [],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      domain: { ok: true, dry_run: true, would_create: [], skipped: [], diagnostics: [] },
    }
    gateway.setActImpl(async () => markerReply('plan_build', previewReceipt))
    const preview = receiptOf(
      await surface.run('blender_op', recipeArgs('plan_build', { dry_run: true }), execMain()),
    )
    expect(preview).toMatchObject({
      ok: true,
      committed: false,
      complete: true,
      op: 'plan_build',
      persistence: null,
    })
    expect(preview.affected).toEqual([])
    expect(preview.observations).toEqual([])
    expect(preview.artifacts).toEqual([])
    const invalidCases: Array<{
      recipe: string
      input: Record<string, unknown>
      receipt: Record<string, unknown>
    }> = [
      {
        recipe: 'plan_build',
        input: { dry_run: true },
        receipt: recipeDomain('plan_build', 'bake'),
      },
      {
        recipe: 'plan_build',
        input: { dry_run: true },
        receipt: { ...previewReceipt, domain: { ok: true } },
      },
      {
        recipe: 'plan_build',
        input: { dry_run: false },
        receipt: previewReceipt,
      },
    ]
    for (const entry of invalidCases) {
      gateway.setActImpl(async () => markerReply(entry.recipe, entry.receipt))
      expectConservative(
        receiptOf(
          await surface.run('blender_op', recipeArgs(entry.recipe, entry.input), execMain()),
        ),
        entry.recipe,
      )
    }
    const readReceipt = {
      ok: true,
      committed: false,
      complete: true,
      op: 'pipe_run',
      targets: [],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      domain: {
        ok: true,
        verdict: 'pass',
        step_count: 1,
        failed_steps: [],
        artifacts: [],
        steps: [{ i: 0, api: 'workflow.plan', op: 'status', out: null, ok: true, ms: 0 }],
      },
    }
    gateway.setActImpl(async () => markerReply('pipe_run', readReceipt))
    const readInput = { steps: [{ api: 'workflow.plan', op: 'status', args: {} }] }
    const read = receiptOf(
      await surface.run('blender_op', recipeArgs('pipe_run', readInput), execMain()),
    )
    expect(read).toMatchObject({
      ok: true,
      committed: false,
      complete: true,
      op: 'pipe_run',
      persistence: null,
    })
    const baseDomain = recipeDomain('blockout_base', 'keep_live')
    const pipeInvalid = [
      {
        ...readReceipt,
        committed: true,
        persistence: 'keep_live',
        affected: [RES],
        observations: baseDomain.observations,
        artifacts: baseDomain.artifacts,
      },
      {
        ...readReceipt,
        domain: {
          ...readReceipt.domain,
          steps: [{ i: 0, api: 'geometry.geo', op: 'bevel', out: null, ok: true, ms: 0 }],
        },
      },
    ]
    for (const receipt of pipeInvalid) {
      gateway.setActImpl(async () => markerReply('pipe_run', receipt))
      expectConservative(
        receiptOf(await surface.run('blender_op', recipeArgs('pipe_run', readInput), execMain())),
        'pipe_run',
      )
    }
    const batchReceipt = {
      ...recipeDomain('blockout_batch', 'keep_live'),
      domain: {
        ok: true,
        op: 'batch',
        count: 1,
        built: 1,
        failed: [],
        cleanup: false,
        items: [recipeDomain('modeling_recipe_blockout', 'keep_live')],
      },
    }
    gateway.setActImpl(async () => markerReply('blockout_batch', batchReceipt))
    const batch = receiptOf(
      await surface.run(
        'blender_op',
        recipeArgs('blockout_batch', { models: [], cleanup: false }),
        execMain(),
      ),
    )
    expect(batch).toMatchObject({ ok: true, committed: true, op: 'blockout_batch' })
    expect(batch.affected).toEqual([RES])
    expect(batch.observations).toHaveLength(1)
    expect(batch.artifacts).toHaveLength(1)
  })

  it('rejects batch cleanup and trust fields before /act and defaults plan_build to preview', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const rejectedInputs: Array<{ recipe: string; input: Record<string, unknown> }> = [
      { recipe: 'blockout_batch', input: { models: [] } },
      { recipe: 'blockout_batch', input: { models: [], cleanup: true } },
      { recipe: 'blockout_batch', input: { models: [], cleanup: 'false' } },
      { recipe: 'blockout_base', input: { ...baseInput(), owner: 'agent' } },
      { recipe: 'blockout_base', input: { ...baseInput(), callback: 'run' } },
      {
        recipe: 'plan_build',
        input: { dry_run: true, meta: { callback_url: 'x' } },
      },
      {
        recipe: 'pipe_run',
        input: { steps: [{ api: 'workflow.plan', op: 'status', args: { owner: 'a' } }] },
      },
    ]
    for (const entry of rejectedInputs) {
      const receipt = receiptOf(
        await surface.run('blender_op', recipeArgs(entry.recipe, entry.input), execMain()),
      )
      expect(receipt.ok).toBe(false)
      expect(receipt.op).toBe(entry.recipe)
      expect(receipt.failure).toMatchObject({
        code: 'invalid_params',
        scene_changed: false,
        recovery: 'rejected_before_write',
      })
    }
    expect(gateway.actCalls).toHaveLength(0)
    const minimalPreview = {
      ok: true,
      committed: false,
      complete: true,
      op: 'plan_build',
      targets: [],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      domain: { ok: true, dry_run: true },
    }
    gateway.setActImpl(async () => markerReply('plan_build', minimalPreview))
    const preview = receiptOf(
      await surface.run('blender_op', recipeArgs('plan_build', {}), execMain()),
    )
    expect(preview).toMatchObject({
      ok: true,
      committed: false,
      complete: true,
      op: 'plan_build',
      persistence: null,
    })
    expect(preview.affected).toEqual([])
    const writeReceipt = recipeDomain('plan_build', 'bake')
    gateway.setActImpl(async () => markerReply('plan_build', writeReceipt))
    expectConservative(
      receiptOf(await surface.run('blender_op', recipeArgs('plan_build', {}), execMain())),
      'plan_build',
    )
    expect(gateway.actCalls).toHaveLength(2)
  })

  it('rejects cross-tampered evidence and mismatched artifact digest or reference', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const input = baseInput()
    const other = { ...RES, id: '22222222-2222-4333-8444-555555555555' }
    const tampered: Array<Record<string, unknown>> = []
    const badTarget = recipeDomain('blockout_base', 'keep_live')
    const targetObservations = badTarget.observations as Array<Record<string, unknown>>
    targetObservations[0] = {
      ...targetObservations[0],
      target: other,
      revisions: { [other.id]: other.revision },
    }
    const targetArtifacts = badTarget.artifacts as Array<Record<string, unknown>>
    targetArtifacts[0] = { ...targetArtifacts[0], id: 'obs-' + other.id }
    tampered.push(badTarget)
    const badReference = recipeDomain('blockout_base', 'keep_live')
    const referenceArtifacts = badReference.artifacts as Array<Record<string, unknown>>
    referenceArtifacts[0] = { ...referenceArtifacts[0], reference: 'b'.repeat(64) }
    tampered.push(badReference)
    const badArtifactId = recipeDomain('blockout_base', 'keep_live')
    const idArtifacts = badArtifactId.artifacts as Array<Record<string, unknown>>
    idArtifacts[0] = { ...idArtifacts[0], id: 'obs-' + other.id }
    tampered.push(badArtifactId)
    const badDigest = recipeDomain('blockout_base', 'keep_live')
    const digestObservations = badDigest.observations as Array<Record<string, unknown>>
    digestObservations[0] = { ...digestObservations[0], digest: 'b'.repeat(64) }
    tampered.push(badDigest)
    const extraObservation = recipeDomain('blockout_base', 'keep_live')
    const extraObservations = extraObservation.observations as Array<Record<string, unknown>>
    extraObservations.push({ ...extraObservations[0] })
    tampered.push(extraObservation)
    for (const receipt of tampered) {
      gateway.setActImpl(async () => markerReply('blockout_base', receipt))
      expectConservative(
        receiptOf(await surface.run('blender_op', recipeArgs('blockout_base', input), execMain())),
        'blockout_base',
      )
    }
  })

  it('rejects incomplete or inconsistent structured failure receipts conservatively', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', RECIPE_PREREQS))
    const input = baseInput()
    const base = {
      ok: false,
      committed: false,
      complete: false,
      op: 'blockout_base',
      targets: [],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
    }
    const missingOp = {
      ok: false,
      committed: false,
      complete: false,
      targets: [],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
    }
    const invalid = [
      { ...base, failure: { code: 'scope_conflict' } },
      {
        ...base,
        failure: {
          code: 'scope_conflict',
          scene_changed: 'unknown',
          recovery: 'rejected_before_write',
        },
      },
      {
        ...base,
        failure: { code: 'not_declared', scene_changed: false, recovery: 'rejected_before_write' },
      },
      {
        ...missingOp,
        failure: {
          code: 'scope_conflict',
          scene_changed: false,
          recovery: 'rejected_before_write',
        },
      },
      {
        ...base,
        failure: {
          code: 'scope_conflict',
          scene_changed: false,
          recovery: 'rejected_before_write',
        },
        committed: true,
      },
    ]
    for (const receipt of invalid) {
      gateway.setActImpl(async () => markerReply('blockout_base', receipt))
      expectConservative(
        receiptOf(await surface.run('blender_op', recipeArgs('blockout_base', input), execMain())),
        'blockout_base',
      )
    }
    gateway.setActImpl(async () =>
      markerReply('blockout_base', {
        ...base,
        failure: {
          code: 'scope_conflict',
          scene_changed: false,
          recovery: 'rejected_before_write',
        },
      }),
    )
    const valid = receiptOf(
      await surface.run('blender_op', recipeArgs('blockout_base', input), execMain()),
    )
    expect(valid).toMatchObject({
      ok: false,
      committed: false,
      complete: false,
      op: 'blockout_base',
      failure: {
        code: 'scope_conflict',
        scene_changed: false,
        recovery: 'rejected_before_write',
      },
    })
    expectRecipeGateway(gateway, 6)
  })
})
