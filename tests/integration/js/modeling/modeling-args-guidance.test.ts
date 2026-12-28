/**
 * blender_op modeling 参数位置引导测试。
 *
 * 真实 plugin.apply 注册链 + 真实 @deepseek-ai/dsh-tools ToolRegistry
 * （正式 SDK 参数校验与输出 schema 校验）+ 真实进程内 Gateway/协议夹具；
 * Blender 引擎为脚本化替身，不启动 Blender、不联网、不触碰真实宿主。
 */
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  ToolRegistry,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ToolDefinition,
  type ToolExecutionResult,
} from '@deepseek-ai/dsh-tools'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import { resolveGatewayPath } from '../../../../src/constants.js'
import { createGatewayClient } from '../../../../src/gateway-client/index.js'
import type { GatewayClient } from '../../../../src/gateway-client/index.js'
import type { HostContext } from '../../../../src/host/context.js'
import * as delegationChannel from '../../../../src/host/backend/delegation-channel.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import * as plugin from '../../../../src/index.js'
import type { CallerInfo } from '../../../../src/contracts/exec-context.js'
import { pkgPath } from '../../../helpers/pkg.js'

type Profile = 'web' | 'desktop'
type JsonRecord = Record<string, unknown>

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const HOST = '127.0.0.1'
const HOST_ID = 'host-a'
const INSTANCE_ID = 'inst-1'
const SESSION_ID = 'user-gui:inst-1'
const MARKER = 'MODELING_RESULT '
const ID1 = '11111111-2222-4333-8444-555555555555'
const BASE = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const OBS_DIGEST = 'b'.repeat(64)
const H_P_ENABLE = ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10'] as const
const MAIN: CallerInfo = {
  hostId: HOST_ID,
  dshSessionId: 'root',
  agentId: 'root',
  role: 'main',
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
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'modeling-args-guidance')
const roots: string[] = []
const disposers: Array<() => Promise<void>> = []
const harnesses: GatewayHarness[] = []
let callSeq = 0

interface GatewayHarness {
  app: ReturnType<typeof createApp>
  sessions: SessionRegistry
  client: GatewayClient
  base: string
  actCalls: Array<{ code: string; instanceId: string }>
  child: ChildProcess
  setActImpl(
    fn: (call: { code: string; instanceId: string }) => Promise<JsonRecord> | JsonRecord,
  ): void
  close(): Promise<void>
}

interface FixtureAgent {
  id: string
  options: { subagentDepth: number }
  session: {
    id: string
    header: { id: string; origin: string; delegationDepth: number }
    append(type: string, data: unknown): void
  }
}

interface HostFixture {
  root: Context
  agent: FixtureAgent
  home: string
  opTool(): ToolDefinition
  opEnum(): string[]
  call(args: JsonRecord): Promise<ToolExecutionResult>
  dispose(): Promise<void>
}

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as JsonRecord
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

function configureEnv(home: string, profile: Profile, rollout: string | undefined): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = profile
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  process.env.DSH_HOST_ID = HOST_ID
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  resetDnnHomeCache()
}

function provide(root: Context, name: string, value: unknown): void {
  ;(root as unknown as { provide(name: string, value: unknown): unknown }).provide(name, value)
}

function markerReply(op: string, result: unknown): JsonRecord {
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

function defaultActReply(): JsonRecord {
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

async function startGateway(): Promise<GatewayHarness> {
  let actImpl: (call: {
    code: string
    instanceId: string
  }) => Promise<JsonRecord> | JsonRecord = async () => defaultActReply()
  const actCalls: Array<{ code: string; instanceId: string }> = []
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
    plan: async () => ({ ok: true }),
    stop: () => ({ ok: true }),
  }
  const app = createApp({
    runtimeEnv: createRuntimeEnv(),
    engine: engine as never,
    sessions,
    jobQueue: { close: () => {}, list: () => [], status: () => null } as never,
    addonGateway: { gatewayId: 'gw-guidance', attach: () => {}, close: () => {} } as never,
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
  const harness: GatewayHarness = {
    app,
    sessions,
    client,
    base,
    actCalls,
    child,
    setActImpl(fn) {
      actImpl = fn
    },
    async close() {
      child.off('message', receive)
      app.delegation.close()
      await stopIpcEcho(child)
      await app.stop()
    },
  }
  harnesses.push(harness)
  return harness
}

async function createHost(
  gateway: GatewayHarness,
  rollout: string | undefined,
  profile: Profile = 'web',
): Promise<HostFixture> {
  const home = isolatedHome()
  configureEnv(home, profile, rollout)
  const root = new Context()
  const agent: FixtureAgent = {
    id: 'root',
    options: { subagentDepth: 0 },
    session: {
      id: 'root',
      header: { id: 'root', origin: 'main', delegationDepth: 0 },
      append() {},
    },
  }
  const agents = new Map<string, FixtureAgent>([['root', agent]])
  const spawnProvider = Object.freeze({
    name: 'spawn',
    continuable: true,
    inheritsParentContext: false,
  })
  provide(root, 'systemPrompt', { tools() {}, section() {} })
  provide(root, 'agents', { get: (id: string) => agents.get(id) })
  provide(root, 'subagents', {
    rootOf: (item: FixtureAgent) => item,
    getProvider: (name: string) => (name === 'spawn' ? spawnProvider : undefined),
  })
  ;(root as unknown as HostContext).profileContext = { name: profile }
  const toolsFiber = root.plugin(ToolRegistry as never, { mode: 'native' } as never)
  await toolsFiber
  const pluginFiber = root.plugin(
    {
      name: 'dsh-blender-plugin-modeling-args-guidance-fixture',
      inject: plugin.inject,
      apply(ctx: unknown) {
        plugin.apply(ctx as HostContext, { autoStart: false, tui: false, port: gateway.app.port })
      },
    } as never,
    {} as never,
  )
  await pluginFiber
  let disposed = false
  const dispose = async () => {
    if (disposed) return
    disposed = true
    await pluginFiber.dispose()
    await toolsFiber.dispose()
  }
  disposers.push(dispose)
  const opTool = (): ToolDefinition => {
    const tool = root.tools.get('blender_op')
    if (!tool) throw new Error('blender_op was not registered')
    return tool
  }
  return {
    root,
    agent,
    home,
    opTool,
    opEnum() {
      const parameters = asRecord(opTool().parameters)
      return asRecord(asRecord(parameters.properties).op).enum as string[]
    },
    call(args: JsonRecord) {
      callSeq += 1
      return root.tools.execute({
        callId: ('args-guidance-' + String(callSeq)) as never,
        name: 'blender_op',
        arguments: args,
        agent: agent as never,
        signal: new AbortController().signal,
      })
    },
    dispose,
  }
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walkFiles(full))
    else out.push(full)
  }
  return out
}

function dbFiles(dir: string): string[] {
  return walkFiles(dir).filter((file) => file.endsWith('.db'))
}

function payloadOp(code: string): string {
  const prefix = '_dsh_modeling_payload = _dsh_modeling_json.loads('
  const line = code.split('\n').find((entry) => entry.startsWith(prefix))
  if (!line || !line.endsWith(')')) throw new Error('missing modeling payload')
  const text = JSON.parse(line.slice(prefix.length, -1))
  if (typeof text !== 'string') throw new Error('modeling payload must be a JSON string')
  return String(asRecord(JSON.parse(text)).op)
}

function observeDomain(): JsonRecord {
  return {
    ok: true,
    committed: false,
    complete: true,
    persistence: null,
    targets: [BASE],
    affected: [],
    observations: [
      {
        target: BASE,
        view: 'base',
        revisions: { [ID1]: 3 },
        digest: OBS_DIGEST,
        coverage: 'complete',
        data: { space: 'LOCAL', counts: { vertices: 8 }, bounds: null, empty: false },
      },
    ],
    artifacts: [{ id: 'obs-' + ID1, kind: 'observation', reference: OBS_DIGEST }],
    failure: null,
  }
}

function requirements(): JsonRecord {
  return {
    goal: 'g',
    constraints: 'c',
    delivery: 'd',
    acceptance: 'a',
    parameters: 'p',
    budgets: [],
  }
}

function toolValue(result: ToolExecutionResult): JsonRecord {
  if (result.isError) throw new Error('unexpected tool error: ' + result.error.message)
  return asRecord(result.value)
}

function envelopeOf(value: JsonRecord): JsonRecord {
  return asRecord(value.envelope)
}

function expectSafeGuidance(envelope: JsonRecord): void {
  const text = JSON.stringify(envelope)
  for (const forbidden of [
    HOST_ID,
    INSTANCE_ID,
    SESSION_ID,
    'task-1',
    'node_modules',
    'C:',
    'D:',
    '/home',
    'adapter',
    'ledger',
    'gateway',
    '磁盘',
  ]) {
    expect(text, forbidden).not.toContain(forbidden)
  }
}

beforeAll(() => {
  expect(existsSync(resolveGatewayPath())).toBe(true)
})

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      await dispose()
    } catch {
      /* cleanup must not mask assertions */
    }
  }
  for (const harness of harnesses.splice(0).reverse()) {
    try {
      await harness.close()
    } catch {
      /* cleanup must not mask assertions */
    }
  }
  for (const key of ENV_KEYS) {
    const value = BASELINE.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetDnnHomeCache()
  for (const dir of roots.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best-effort temp cleanup */
    }
  }
})

afterAll(async () => {
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      await dispose()
    } catch {
      /* ignore */
    }
  }
  for (const harness of harnesses.splice(0)) {
    try {
      await harness.close()
    } catch {
      /* ignore */
    }
  }
})

describe('blender_op modeling arguments guidance', () => {
  it('routes nested args.modeling to a toolError correction for H and P actions without executing', async () => {
    const gateway = await startGateway()
    const host = await createHost(gateway, rolloutEnv('web', H_P_ENABLE))
    const tool = host.opTool()
    const schema = asRecord(tool.parameters)
    expect(asRecord(schema.properties).modeling).toBeDefined()
    const params = schema as unknown as JsonSchemaNode
    const outputSchema = asRecord(tool.output).schema
    const cases: Array<[string, JsonRecord]> = [
      ['H action', { op: 'modeling_task_read', args: { modeling: { task_id: 'task-1' } } }],
      [
        'P action',
        {
          op: 'modeling_observe',
          args: { modeling: { targets: [BASE], view: 'base' } },
          session_id: SESSION_ID,
        },
      ],
    ]
    for (const [name, args] of cases) {
      expect(violations(params, args), name).toEqual([])
      const value = toolValue(await host.call(args))
      const envelope = envelopeOf(value)
      expect(value.version, name).toBeUndefined()
      expect(value.op, name).toBeUndefined()
      expect(envelope.code, name).toBe('invalid_params')
      const message = String(envelope.message)
      expect(message, name).toContain('blender_op')
      expect(message, name).toContain('modeling')
      expect(message, name).toMatch(/顶层参数/)
      expect(message, name).toContain('args')
      const next = String(envelope.next_action)
      expect(next, name).toContain('args.modeling')
      expect(next, name).toContain('顶层 modeling')
      expect(next, name).toContain('op')
      expectSafeGuidance(envelope)
      expect(violations(outputSchema, value), name).toEqual([])
    }
    expect(gateway.actCalls).toHaveLength(0)
    expect(dbFiles(host.home)).toEqual([])
  })

  it('guides missing modeling with top-level object requirement and op schema pointer', async () => {
    const gateway = await startGateway()
    const host = await createHost(gateway, rolloutEnv('web', H_P_ENABLE))
    const tool = host.opTool()
    const params = asRecord(tool.parameters) as unknown as JsonSchemaNode
    const outputSchema = asRecord(tool.output).schema
    const cases: Array<[string, JsonRecord]> = [
      ['H action', { op: 'modeling_task_read' }],
      ['P action', { op: 'modeling_observe' }],
      ['H action with legacy args', { op: 'modeling_task_read', args: { task_id: 'task-1' } }],
    ]
    for (const [name, args] of cases) {
      expect(violations(params, args), name).toEqual([])
      const value = toolValue(await host.call(args))
      const envelope = envelopeOf(value)
      expect(value.version, name).toBeUndefined()
      expect(value.op, name).toBeUndefined()
      expect(envelope.code, name).toBe('invalid_params')
      const message = String(envelope.message)
      expect(message, name).toContain('顶层 modeling')
      expect(message, name).toContain('对象')
      const next = String(envelope.next_action)
      expect(next, name).toContain('op')
      expect(next, name).toContain('schema')
      expect(next, name).toContain('modeling')
      expectSafeGuidance(envelope)
      expect(violations(outputSchema, value), name).toEqual([])
    }
    expect(gateway.actCalls).toHaveLength(0)
    expect(dbFiles(host.home)).toEqual([])
  })

  it('keeps correct top-level modeling successful for H and P actions', async () => {
    const gateway = await startGateway()
    const host = await createHost(gateway, rolloutEnv('web', H_P_ENABLE))
    const tool = host.opTool()
    const params = asRecord(tool.parameters) as unknown as JsonSchemaNode
    const outputSchema = asRecord(tool.output).schema
    gateway.setActImpl(async (call) => {
      const op = payloadOp(call.code)
      if (op !== 'modeling_observe') throw new Error('unexpected kernel op ' + op)
      return markerReply(op, observeDomain())
    })

    const createArgs = { op: 'modeling_task_create', modeling: { requirements: requirements() } }
    expect(violations(params, createArgs)).toEqual([])
    const create = toolValue(await host.call(createArgs))
    expect(create.version).toBe(1)
    expect(create.ok).toBe(true)
    expect(create.op).toBe('modeling_task_create')
    expect(create.failure).toBeNull()
    expect(violations(outputSchema, create)).toEqual([])
    expect(dbFiles(host.home).length).toBeGreaterThan(0)

    const observeArgs = {
      op: 'modeling_observe',
      modeling: { targets: [BASE], view: 'base' },
      session_id: SESSION_ID,
    }
    expect(violations(params, observeArgs)).toEqual([])
    const observe = toolValue(await host.call(observeArgs))
    expect(observe.version).toBe(1)
    expect(observe.ok).toBe(true)
    expect(observe.op).toBe('modeling_observe')
    expect(observe.failure).toBeNull()
    expect(violations(outputSchema, observe)).toEqual([])
    expect(gateway.actCalls).toHaveLength(1)
    expect(payloadOp(gateway.actCalls[0].code)).toBe('modeling_observe')
  })

  it('keeps legacy behavior when the switch is off or modeling is not enabled', async () => {
    const gateway = await startGateway()
    for (const rollout of [undefined, rolloutEnv('web', ['4.1', '4.2'])]) {
      const host = await createHost(gateway, rollout)
      const tool = host.opTool()
      const properties = asRecord(asRecord(tool.parameters).properties)
      expect(properties.modeling).toBeUndefined()
      expect(host.opEnum()).not.toContain('modeling_task_read')
      expect(host.opEnum()).not.toContain('modeling_observe')
      const oldResult = toolValue(await host.call({ action: 'help' }))
      expect(typeof oldResult.text).toBe('string')
      const rejected = await host.call({
        op: 'modeling_task_read',
        args: { modeling: { task_id: 'task-1' } },
      })
      expect(rejected.isError).toBe(true)
      const rendered = JSON.stringify(rejected)
      expect(rendered).not.toContain('顶层参数')
      expect(rendered).not.toContain('args.modeling')
      await host.dispose()
    }
    expect(gateway.actCalls).toHaveLength(0)
  })

  it('preserves legacy mixed-modeling rejection and unknown op paths', async () => {
    const gateway = await startGateway()
    const host = await createHost(gateway, rolloutEnv('web', H_P_ENABLE))
    const tool = host.opTool()
    const outputSchema = asRecord(tool.output).schema
    const mixed: Array<[string, JsonRecord]> = [
      [
        'old read op with modeling',
        {
          action: 'plan',
          op: 'catalog',
          args: { family: 'audit' },
          modeling: { task_id: 'task-1' },
        },
      ],
      [
        'old write op with modeling',
        { action: 'plan', op: 'sculpt_apply', args: {}, modeling: { task_id: 'task-1' } },
      ],
      ['omitted action old op with modeling', { op: 'catalog', modeling: { task_id: 'task-1' } }],
    ]
    for (const [name, args] of mixed) {
      const value = toolValue(await host.call(args))
      const envelope = envelopeOf(value)
      expect(value.version, name).toBeUndefined()
      expect(value.op, name).toBeUndefined()
      expect(envelope.code, name).toBe('invalid_params')
      expect(String(envelope.message), name).toContain('modeling 只属于已启用的建模动作')
      expect(String(envelope.next_action), name).toContain('旧动作移除 modeling')
      expect(violations(outputSchema, value), name).toEqual([])
    }
    const unknown = await host.call({
      op: 'not_an_op',
      args: { modeling: { task_id: 'task-1' } },
    })
    expect(unknown.isError).toBe(true)
    expect(JSON.stringify(unknown)).not.toContain('顶层参数')
    expect(gateway.actCalls).toHaveLength(0)
    expect(dbFiles(host.home)).toEqual([])
  })
})
