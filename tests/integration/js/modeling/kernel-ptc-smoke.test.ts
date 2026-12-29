/**
 * 4.10 first kernel ops PTC smoke integration fixture.
 *
 * Simulated Host/Gateway/Blender fixture: real plugin.apply registration chain,
 * real @deepseek-ai/dsh-tools ToolRegistry in code mode (real SDK run_code PTC
 * bridge) with a local CodeRuntime fixture, real in-process Gateway createApp
 * gates and real temporary child IPC supervised proof. The Blender engine is
 * scripted; this is not real Blender, not real DSH Web/Desktop and not real
 * dual-end evidence.
 */
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  ToolRegistry,
  validateJsonSchemaValue,
  type JsonSchemaNode,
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
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'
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
const ID2 = '22222222-3333-4444-8555-666666666666'
const BASE = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const OBS_DIGEST = 'b'.repeat(64)
// Model-visible JSON receipt size baselines measured by this fixture (bytes).
const OBSERVE_RECEIPT_BASELINE = 1728
const FLOW_RECEIPTS_BASELINE = 5290
const SIX_TOOLS = [
  'blender_inspect',
  'blender_op',
  'blender_py',
  'blender_run',
  'blender_see',
  'blender_session',
] as const
const P_ENABLE = ['4.1', '4.2', '4.9', '4.10'] as const
const H_P_ENABLE = ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10'] as const
const H_OPS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) => entry.owner === 'H' && entry.tier === 'host-local',
).map((entry) => entry.op)
const CREATION_OP = 'modeling_box_create'
const P_OPS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) => entry.owner === 'P' && entry.tier === 'blender-session',
).map((entry) => entry.op)
const BOX_INDEX = MODELING_ACTION_DESCRIPTORS.findIndex((entry) => entry.op === CREATION_OP)
const NEW_SCENE_OPS: string[] = MODELING_ACTION_DESCRIPTORS.filter(
  (entry, index) => index > BOX_INDEX && entry.owner === 'P' && entry.tier === 'blender-session',
).map((entry) => entry.op)
const ORIGINAL_OPS = P_OPS.filter(
  (op) =>
    !op.startsWith('modeling_gn_') &&
    op !== 'modeling_evaluate' &&
    op !== CREATION_OP &&
    !NEW_SCENE_OPS.includes(op),
)

function expectOriginalKernel(ops: readonly string[]) {
  const graph = P_OPS.filter((op) => op.startsWith('modeling_gn_'))
  expect(P_OPS).toContain('modeling_evaluate')
  expect(P_OPS).toContain(CREATION_OP)
  expect(ops).not.toContain('modeling_evaluate')
  expect(ORIGINAL_OPS).toHaveLength(9)
  expect(NEW_SCENE_OPS).toHaveLength(26)
  expect(graph).toHaveLength(11)
  for (const op of ORIGINAL_OPS) expect(ops).toContain(op)
  for (const op of graph) expect(ops).not.toContain(op)
  expect(ops).not.toContain(CREATION_OP)
  for (const op of NEW_SCENE_OPS) expect(ops).not.toContain(op)
}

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
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'kernel-ptc-smoke')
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
  events: Array<{ type: string; data: unknown }>
  opTool(): JsonRecord
  opEnum(): string[]
  toolNames(): string[]
  runPtc(code: string): Promise<ToolExecutionResult>
  dispose(): Promise<void>
}

interface PtcRunInput {
  program: string
  bindings: Array<{
    global: string
    functions: Record<string, (args: unknown) => Promise<unknown>>
    errorClass?: { name: string; memberNameProperty: string }
  }>
  signal: AbortSignal
}

const codeRuntime = {
  language: 'typescript' as const,
  async run({ program, bindings, signal }: PtcRunInput) {
    if (signal.aborted) return { logs: [], error: { kind: 'aborted', message: 'aborted' } }
    const names: string[] = []
    const values: unknown[] = []
    for (const binding of bindings) {
      names.push(binding.global)
      values.push(binding.functions)
      if (binding.errorClass) {
        class ToolCallError extends Error {
          toolName?: string
        }
        names.push(binding.errorClass.name)
        values.push(ToolCallError)
      }
    }
    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
        ...args: string[]
      ) => (...args: unknown[]) => Promise<unknown>
      const fn = new AsyncFunction(...names, program)
      const value = await fn(...values)
      return { logs: [], ...(value !== undefined ? { value } : {}) }
    } catch (error) {
      return {
        logs: [],
        error: {
          kind: 'exception',
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  },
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
    addonGateway: { gatewayId: 'gw-ptc', attach: () => {}, close: () => {} } as never,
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
  profile: Profile,
  rollout: string | undefined,
): Promise<HostFixture> {
  const home = isolatedHome()
  configureEnv(home, profile, rollout)
  const root = new Context()
  const events: Array<{ type: string; data: unknown }> = []
  const agent: FixtureAgent = {
    id: 'root',
    options: { subagentDepth: 0 },
    session: {
      id: 'root',
      header: { id: 'root', origin: 'main', delegationDepth: 0 },
      append(type: string, data: unknown) {
        events.push({ type, data })
      },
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
  provide(root, 'codeRuntime', codeRuntime)
  ;(root as unknown as HostContext).profileContext = { name: profile }
  const toolsFiber = root.plugin(ToolRegistry as never, { mode: 'code' } as never)
  await toolsFiber
  const pluginFiber = root.plugin(
    {
      name: 'dsh-blender-plugin-kernel-ptc-smoke-fixture',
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
  const opTool = (): JsonRecord => {
    const tool = root.tools.get('blender_op') as unknown as JsonRecord | undefined
    if (!tool) throw new Error('blender_op was not registered')
    return tool
  }
  const opEnum = (): string[] => {
    const tool = opTool()
    const parameters = asRecord(tool.parameters)
    const properties = asRecord(parameters.properties)
    return asRecord(properties.op).enum as string[]
  }
  const toolNames = (): string[] =>
    root.tools
      .schemas(agent as never)
      .map((schema) => schema.name)
      .filter((name) => name !== 'run_code')
      .sort()
  const runPtc = (code: string): Promise<ToolExecutionResult> => {
    callSeq += 1
    return root.tools.execute({
      callId: ('kernel-ptc-' + String(callSeq)) as never,
      name: 'run_code',
      arguments: { code, description: 'kernel ptc smoke' },
      agent: agent as never,
      signal: new AbortController().signal,
    })
  }
  return { root, agent, events, opTool, opEnum, toolNames, runPtc, dispose }
}

function payloadOf(code: string): { op: string; input: JsonRecord } {
  const prefix = '_dsh_modeling_payload = _dsh_modeling_json.loads('
  const line = code.split('\n').find((entry) => entry.startsWith(prefix))
  if (!line || !line.endsWith(')')) throw new Error('missing modeling payload')
  const text = JSON.parse(line.slice(prefix.length, -1))
  if (typeof text !== 'string') throw new Error('modeling payload must be a JSON string')
  const payload = asRecord(JSON.parse(text))
  return { op: String(payload.op), input: asRecord(payload.input) }
}

function contextLiteralOf(code: string): JsonRecord {
  const prefix = '_dsh_modeling_context = _dsh_modeling_json.loads('
  const line = code.split('\n').find((entry) => entry.startsWith(prefix))
  if (!line || !line.endsWith(')')) throw new Error('missing context literal')
  const text = JSON.parse(line.slice(prefix.length, -1))
  if (typeof text !== 'string') throw new Error('context literal must be a JSON string')
  return asRecord(JSON.parse(text))
}

function refOf(value: unknown): { id: string; kind: string; revision: number; generation: number } {
  const ref = asRecord(value)
  return {
    id: String(ref.id),
    kind: String(ref.kind),
    revision: Number(ref.revision),
    generation: Number(ref.generation),
  }
}

function domainFor(op: string, input: JsonRecord): JsonRecord {
  if (op === 'modeling_observe') {
    const targets = input.targets as unknown[]
    const target = refOf(targets[0])
    const view = String(input.view)
    return {
      ok: true,
      committed: false,
      complete: true,
      persistence: null,
      targets: [target],
      affected: [],
      observations: [
        {
          target,
          view,
          revisions: { [target.id]: target.revision, ...(target.id === ID1 ? { [ID2]: 2 } : {}) },
          digest: OBS_DIGEST,
          coverage: 'complete',
          data: {
            space: 'LOCAL',
            counts: { vertices: 24, edges: 36, faces: 14 },
            bounds: null,
            empty: false,
          },
        },
      ],
      artifacts: [{ id: 'obs-' + target.id, kind: 'observation', reference: OBS_DIGEST }],
      failure: null,
    }
  }
  if (op === 'modeling_modifier_list') {
    const target = refOf(input.target)
    return {
      ok: true,
      committed: false,
      complete: true,
      persistence: null,
      targets: [target],
      affected: [],
      observations: [],
      artifacts: [],
      failure: null,
    }
  }
  if (op === 'modeling_bevel_add') {
    const target = refOf(input.target)
    return {
      ok: true,
      committed: true,
      complete: true,
      persistence: 'keep_live',
      targets: [target],
      affected: [
        { ...target, revision: target.revision + 1 },
        { id: ID2, kind: 'modifier', revision: 1, generation: 0 },
      ],
      observations: [],
      artifacts: [],
      failure: null,
    }
  }
  if (op === 'modeling_bevel_set') {
    const target = refOf(input.target)
    const modifier = refOf(input.modifier)
    return {
      ok: true,
      committed: true,
      complete: true,
      persistence: 'keep_live',
      targets: [target],
      affected: [
        { ...target, revision: target.revision + 1 },
        { ...modifier, revision: modifier.revision + 1 },
      ],
      observations: [],
      artifacts: [],
      failure: null,
    }
  }
  if (op === 'modeling_modifier_bake') {
    const target = refOf(input.target)
    return {
      ok: true,
      committed: true,
      complete: true,
      persistence: 'bake',
      targets: [target],
      affected: [{ ...target, revision: target.revision + 1 }],
      observations: [],
      artifacts: [{ id: 'bake-receipt-1', kind: 'receipt', reference: 'bake-receipt-1' }],
      failure: null,
    }
  }
  throw new Error('unexpected kernel op ' + op)
}

function flowCode(): string {
  return [
    'const session_id = ' + JSON.stringify(SESSION_ID),
    'const base = ' + JSON.stringify(BASE),
    "const add = await tools.blender_op({ op: 'modeling_bevel_add', modeling: { target: base, width_mm: 2, segments: 2, angle_deg: 30, persistence: 'keep_live' }, session_id })",
    "if (!add.ok) throw new Error('bevel_add failed: ' + JSON.stringify(add.failure))",
    'const target4 = add.affected.find((ref) => ref.id === base.id)',
    "const modifier1 = add.affected.find((ref) => ref.kind === 'modifier')",
    "if (!target4 || !modifier1) throw new Error('missing bevel_add refs')",
    "const list = await tools.blender_op({ op: 'modeling_modifier_list', modeling: { target: target4 }, session_id })",
    "if (!list.ok) throw new Error('modifier_list failed: ' + JSON.stringify(list.failure))",
    "const tune = await tools.blender_op({ op: 'modeling_bevel_set', modeling: { target: target4, modifier: modifier1, width_mm: 3.5 }, session_id })",
    "if (!tune.ok) throw new Error('bevel_set failed: ' + JSON.stringify(tune.failure))",
    'const target5 = tune.affected.find((ref) => ref.id === base.id)',
    "const modifier2 = tune.affected.find((ref) => ref.kind === 'modifier')",
    "if (!target5 || !modifier2) throw new Error('missing bevel_set refs')",
    "const observe = await tools.blender_op({ op: 'modeling_observe', modeling: { targets: [target5], view: 'evaluated' }, session_id })",
    "if (!observe.ok) throw new Error('observe failed: ' + JSON.stringify(observe.failure))",
    "const bake = await tools.blender_op({ op: 'modeling_modifier_bake', modeling: { target: target5, modifier: modifier2, persistence: 'bake' }, session_id })",
    "if (!bake.ok) throw new Error('modifier_bake failed: ' + JSON.stringify(bake.failure))",
    'return { add, list, tune, observe, bake }',
  ].join('\n')
}

function outputSchemaOf(host: HostFixture): unknown {
  return asRecord(asRecord(host.opTool().output)).schema
}

function ptcValue(result: ToolExecutionResult): JsonRecord {
  if (result.isError) throw new Error('run_code failed: ' + result.error.message)
  return asRecord(result.value)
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

describe('4.10 first kernel ops PTC smoke', () => {
  it('keeps P hidden off, on wrong versions and when unready, and exposes only P when H is not enabled', async () => {
    const gateway = await startGateway()
    const offPlans: Array<[string, string | undefined]> = [
      ['missing', undefined],
      ['invalid', 'not-json'],
      ['missing 4.9', rolloutEnv('web', ['4.1', '4.2', '4.10'])],
      ['missing 4.10', rolloutEnv('web', ['4.1', '4.2', '4.9'])],
      ['alpha.1', rolloutEnv('web', P_ENABLE, '0.4.0-alpha.1')],
      ['alpha.3', rolloutEnv('web', P_ENABLE, '0.4.0-alpha.3')],
      ['other profile', rolloutEnv('desktop', P_ENABLE)],
    ]
    for (const [name, plan] of offPlans) {
      const host = await createHost(gateway, 'web', plan)
      expect(host.toolNames(), name).toEqual([...SIX_TOOLS].sort())
      const opTool = host.opTool()
      const parameters = asRecord(opTool.parameters)
      expect(asRecord(parameters.properties).modeling, name).toBeUndefined()
      const ops = host.opEnum()
      for (const op of [...H_OPS, ...P_OPS]) expect(ops, name).not.toContain(op)
      await host.dispose()
    }

    process.env.DSH_BLENDER_GATEWAY_ENTRY = path.join(ARTIFACT_ROOT, 'missing-gateway.js')
    const unready = await createHost(gateway, 'web', rolloutEnv('web', P_ENABLE))
    expect(unready.opEnum()).not.toContain('modeling_observe')
    const rejected = await unready.runPtc(flowCode())
    expect(rejected.isError).toBe(true)
    expect(gateway.actCalls).toHaveLength(0)
    await unready.dispose()
    delete process.env.DSH_BLENDER_GATEWAY_ENTRY

    const pOnly = await createHost(gateway, 'web', rolloutEnv('web', P_ENABLE))
    expect(pOnly.toolNames()).toEqual([...SIX_TOOLS].sort())
    const pEnum = pOnly.opEnum()
    expectOriginalKernel(pEnum)
    for (const op of H_OPS) expect(pEnum).not.toContain(op)
    expect(asRecord(asRecord(pOnly.opTool().parameters).properties).modeling).toBeDefined()
    expect(pEnum.indexOf('modeling_observe')).toBeLessThan(pEnum.indexOf('modeling_boolean_add'))
    await pOnly.dispose()

    const graphEval = await createHost(
      gateway,
      'web',
      rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10', '5.10', '6.9']),
    )
    const geEnum = graphEval.opEnum()
    expect(geEnum).not.toContain(CREATION_OP)
    for (const op of ORIGINAL_OPS) expect(geEnum).toContain(op)
    for (const op of NEW_SCENE_OPS) expect(geEnum).not.toContain(op)
    await graphEval.dispose()
  })

  it('runs the first kernel flow inside one real SDK PTC run_code through plugin.apply, Gateway gates and supervised IPC', async () => {
    const gateway = await startGateway()
    const host = await createHost(gateway, 'web', rolloutEnv('web', P_ENABLE))
    gateway.setActImpl(async (call) => {
      const { op, input } = payloadOf(call.code)
      return markerReply(op, domainFor(op, input))
    })
    const result = await host.runPtc(flowCode())
    const outer = ptcValue(result)
    expect(outer.logs).toEqual([])
    const receipts = asRecord(outer.result)
    expect(Object.keys(receipts)).toEqual(['add', 'list', 'tune', 'observe', 'bake'])

    const outputSchema = outputSchemaOf(host)
    for (const [name, value] of Object.entries(receipts)) {
      expect(violations(outputSchema, value), name).toEqual([])
      expect(asRecord(value).version, name).toBe(1)
      expect(asRecord(value).ok, name).toBe(true)
      expect(asRecord(value).failure, name).toBeNull()
    }

    const add = asRecord(receipts.add)
    expect(add.op).toBe('modeling_bevel_add')
    expect(add.persistence).toBe('keep_live')
    expect(add.targets).toEqual([BASE])
    expect(add.affected).toEqual([
      { ...BASE, revision: 4 },
      { id: ID2, kind: 'modifier', revision: 1, generation: 0 },
    ])
    expect(add.summary).toMatchObject({
      ok: true,
      targets: 1,
      affected: 2,
      persistence: 'keep_live',
    })

    const list = asRecord(receipts.list)
    expect(list.op).toBe('modeling_modifier_list')
    expect(list.targets).toEqual([{ ...BASE, revision: 4 }])

    const tune = asRecord(receipts.tune)
    expect(tune.op).toBe('modeling_bevel_set')
    expect(tune.persistence).toBeNull()
    expect(tune.targets).toEqual([{ ...BASE, revision: 4 }])
    expect(tune.affected).toEqual([
      { ...BASE, revision: 5 },
      { id: ID2, kind: 'modifier', revision: 2, generation: 0 },
    ])

    const observe = asRecord(receipts.observe)
    expect(observe.op).toBe('modeling_observe')
    expect(observe.observations).toEqual([
      {
        target: { ...BASE, revision: 5 },
        view: 'evaluated',
        revisions: { [ID1]: 5, [ID2]: 2 },
        digest: OBS_DIGEST,
        coverage: 'complete',
        data: {
          space: 'LOCAL',
          counts: { vertices: 24, edges: 36, faces: 14 },
          bounds: null,
          empty: false,
        },
      },
    ])
    expect(observe.artifacts).toEqual([
      { id: 'obs-' + ID1, kind: 'observation', reference: OBS_DIGEST },
    ])
    expect(observe.summary).toMatchObject({ ok: true, observations: 1, artifacts: 1 })

    const bake = asRecord(receipts.bake)
    expect(bake.op).toBe('modeling_modifier_bake')
    expect(bake.persistence).toBe('bake')
    expect(bake.targets).toEqual([{ ...BASE, revision: 5 }])
    expect(bake.affected).toEqual([{ ...BASE, revision: 6 }])
    expect(bake.artifacts).toEqual([
      { id: 'bake-receipt-1', kind: 'receipt', reference: 'bake-receipt-1' },
    ])

    expect(gateway.actCalls).toHaveLength(5)
    expect(gateway.actCalls.map((call) => payloadOf(call.code).op)).toEqual([
      'modeling_bevel_add',
      'modeling_modifier_list',
      'modeling_bevel_set',
      'modeling_observe',
      'modeling_modifier_bake',
    ])
    for (const call of gateway.actCalls) {
      expect(call.instanceId).toBe(INSTANCE_ID)
      expect(call.code).toContain('with _dsh_modeling_dispatch.bound_call(')
      expect(call.code).toContain('MODELING_RESULT')
    }
    expect(contextLiteralOf(gateway.actCalls[0].code)).toEqual({
      caller: { id: 'root', role: 'main' },
      session: { id: SESSION_ID, active: true, authorized: true },
      scope: { id: SESSION_ID, kind: 'exclusive' },
    })
    expect(contextLiteralOf(gateway.actCalls[1].code)).toEqual({
      caller: { id: 'root', role: 'main' },
      session: { id: SESSION_ID, active: true, authorized: true },
    })
    expect(contextLiteralOf(gateway.actCalls[3].code)).toEqual({
      caller: { id: 'root', role: 'main' },
      session: { id: SESSION_ID, active: true, authorized: true },
    })
    expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeNull()

    const dispatches = host.events.filter((event) => event.type === 'tool/code-dispatch')
    expect(dispatches).toHaveLength(5)
    expect(dispatches.map((event) => asRecord(event.data).name)).toEqual([
      'blender_op',
      'blender_op',
      'blender_op',
      'blender_op',
      'blender_op',
    ])

    expect(JSON.stringify(observe).length).toBeLessThanOrEqual(OBSERVE_RECEIPT_BASELINE)
    expect(JSON.stringify(receipts).length).toBeLessThanOrEqual(FLOW_RECEIPTS_BASELINE)
  })

  it('exposes H and P together when both are enabled and executes both through the same PTC surface', async () => {
    const gateway = await startGateway()
    const host = await createHost(gateway, 'web', rolloutEnv('web', H_P_ENABLE))
    expect(host.toolNames()).toEqual([...SIX_TOOLS].sort())
    const ops = host.opEnum()
    for (const op of H_OPS) expect(ops).toContain(op)
    expectOriginalKernel(ops)
    expect(new Set(ops).size).toBe(ops.length)
    expect(ops.indexOf('modeling_observe')).toBeLessThan(ops.indexOf('modeling_boolean_add'))

    gateway.setActImpl(async (call) => {
      const { op, input } = payloadOf(call.code)
      return markerReply(op, domainFor(op, input))
    })
    const result = await host.runPtc(flowCode())
    const receipts = asRecord(ptcValue(result).result)
    const expectedOps: Record<string, string> = {
      add: 'modeling_bevel_add',
      list: 'modeling_modifier_list',
      tune: 'modeling_bevel_set',
      observe: 'modeling_observe',
      bake: 'modeling_modifier_bake',
    }
    const outputSchema = outputSchemaOf(host)
    for (const [key, op] of Object.entries(expectedOps)) {
      expect(violations(outputSchema, receipts[key]), key).toEqual([])
      expect(asRecord(receipts[key]).ok, key).toBe(true)
      expect(asRecord(receipts[key]).op, key).toBe(op)
    }
    expect(gateway.actCalls).toHaveLength(5)

    const hCode = [
      "const created = await tools.blender_op({ op: 'modeling_task_create', modeling: { requirements: { goal: 'g', constraints: 'c', delivery: 'd', acceptance: 'a', parameters: 'p', budgets: [] } } })",
      "if (!created.ok) throw new Error('task_create failed: ' + JSON.stringify(created.failure))",
      'const taskId = created.affected[0].task_id',
      "const read = await tools.blender_op({ op: 'modeling_task_read', modeling: { task_id: taskId } })",
      "if (!read.ok) throw new Error('task_read failed: ' + JSON.stringify(read.failure))",
      'return { created, read }',
    ].join('\n')
    const hOuter = ptcValue(await host.runPtc(hCode))
    const hReceipts = asRecord(hOuter.result)
    for (const [name, value] of Object.entries(hReceipts)) {
      expect(violations(outputSchemaOf(host), value), name).toEqual([])
      expect(asRecord(value).ok, name).toBe(true)
    }
    expect(asRecord(hReceipts.created).op).toBe('modeling_task_create')
    const createdReceipt = asRecord(hReceipts.created)
    const createdAffected = createdReceipt.affected as unknown[]
    expect(asRecord(createdAffected[0])).toMatchObject({
      task_id: expect.any(String),
      acceptance_version: expect.any(Number),
    })
    expect(asRecord(hReceipts.read).op).toBe('modeling_task_read')
    expect(asRecord(hReceipts.read).affected).toEqual([])
    expect(asRecord(hReceipts.read).targets).toEqual(asRecord(hReceipts.created).targets)
    expect(gateway.actCalls).toHaveLength(5)
  })
})
