/**
 * 1.8 Host→Gateway trusted kernel transport fixture tests.
 *
 * Uses the real plugin.apply registration chain, real in-process createApp
 * Gateway (router, session/lease gates, /plan and /act), real
 * createGatewayClient and a real temporary child IPC fixture for supervised
 * modeling proof. Only the Blender engine is faked. This is an integration
 * fixture, not real Blender or real dual-end evidence.
 */
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import {
  createResourceCoordinator,
  deriveResourcePlan,
} from '../../../../runtime/core/sessions/resource-coordination.js'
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
import * as plugin from '../../../../src/index.js'
import {
  createKernelTransportBinding,
  kernelDispatchPath,
  resolveKernelReadiness,
} from '../../../../src/modeling/operators/kernel-transport.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'
import { createFakeContext } from '../../../helpers/fake-context.js'
import { pkgPath } from '../../../helpers/pkg.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const HOST = '127.0.0.1'
const HOST_ID = 'host-a'
const INSTANCE_ID = 'inst-1'
const SESSION_ID = 'user-gui:inst-1'
const MARKER = 'MODELING_RESULT '
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const RES = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const CUT = { id: ID2, kind: 'object', revision: 1, generation: 0 }
const SHA = 'a'.repeat(64)
const SECRET = 'sk-live-secret-1234567890'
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

const H_OPS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) => entry.owner === 'H' && entry.tier === 'host-local',
).map((entry) => entry.op)
const SIX_TOOLS = [
  'blender_session',
  'blender_op',
  'blender_py',
  'blender_see',
  'blender_run',
  'blender_inspect',
] as const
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
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'kernel-transport')
const roots: string[] = []
const disposers: Array<() => void> = []
const harnesses: GatewayHarness[] = []

type Profile = 'web' | 'desktop'
type ActImpl = (call: {
  code: string
  instanceId: string
}) => Promise<Record<string, unknown>> | Record<string, unknown>

interface Resp {
  status: number
  text: string
  json: any
}

interface GatewayHarness {
  app: ReturnType<typeof createApp>
  sessions: SessionRegistry
  client: GatewayClient
  base: string
  actCalls: Array<{ code: string; instanceId: string }>
  child: ChildProcess
  setActImpl(fn: ActImpl): void
  rawCall(path: string, body: unknown, headers?: Record<string, string>): Promise<Resp>
  close(): Promise<void>
}

interface Surface {
  fake: ReturnType<typeof createFakeContext>
  tool(name: string): Record<string, any>
  run(name: string, args: Record<string, unknown>, exec?: unknown): Promise<Record<string, unknown>>
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected object')
  }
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

function observeDomain(): Record<string, unknown> {
  return {
    ok: true,
    committed: false,
    complete: true,
    targets: [RES],
    affected: [],
    persistence: null,
    observations: [
      {
        target: RES,
        view: 'base',
        revisions: { [ID1]: 3 },
        digest: SHA,
        coverage: 'complete',
        data: { space: 'LOCAL', counts: { vertices: 8 }, bounds: null, empty: false },
      },
    ],
    artifacts: [{ id: 'obs-' + ID1, kind: 'observation', reference: SHA }],
    failure: null,
    private_blob: { secret: SECRET, raw_path: 'C:\\secret\\blender' },
  }
}

function writeDomain(persistence: string | undefined, affected = [RES]): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ok: true,
    committed: true,
    complete: true,
    targets: [RES],
    affected: affected.map((ref) => ({ ...ref, revision: ref.revision + 1 })),
    observations: [],
    artifacts: [],
    failure: null,
  }
  if (persistence === 'keep_live' || persistence === 'bake') out.persistence = persistence
  return out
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
  let actImpl: ActImpl = async () => defaultActReply()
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
    addonGateway: { gatewayId: 'gw-transport', attach: () => {}, close: () => {} } as never,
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

function createSurface(
  gateway: GatewayHarness,
  profile: Profile,
  rollout: string | undefined,
): Surface {
  const home = isolatedHome()
  configureEnv(home, profile, rollout)
  const fake = createFakeContext()
  ;(fake.ctx as HostContext).profileContext = { name: profile }
  plugin.apply(fake.ctx, { autoStart: false, tui: false, port: gateway.app.port })
  disposers.push(() => fake.dispose())
  return {
    fake,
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
  return {
    agent,
    signal: new AbortController().signal,
    callId: 'call-sub',
  }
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
  const roots = new WeakMap<object, any>([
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
  const spawnProvider = {
    name: 'spawn',
    continuable: true,
    inheritsParentContext: false,
  }
  const services = {
    agents: { get: (id: string) => agents.get(id) },
    subagents: {
      rootOf: (agent: object) => roots.get(agent) ?? agent,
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
    runId: 'run-kernel',
    local: true,
    provider: 'spawn',
  })
  const link = activeDelegation(child)
  if (!link) throw new Error('native delegation fixture did not become live')
  return {
    child,
    link,
    end() {
      emit('subagent/end', { id: 'child', runId: 'run-kernel' })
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

function opEnumOf(tool: Record<string, any>): string[] {
  const props = asRecord(asRecord(tool.parameters).properties)
  return asRecord(props.op).enum as string[]
}

function readArgs(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    op: 'modeling_observe',
    modeling: { targets: [RES], view: 'base' },
    session_id: SESSION_ID,
    ...extra,
  }
}

function writeArgs(input: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    op: 'modeling_bevel_add',
    modeling: {
      target: RES,
      width_mm: 1,
      segments: 2,
      angle_deg: 30,
      persistence: 'keep_live',
      ...input,
    },
    session_id: SESSION_ID,
  }
}

function contextLiteralOf(code: string): Record<string, unknown> {
  const prefix = '_dsh_modeling_context = _dsh_modeling_json.loads('
  const line = code.split('\n').find((entry) => entry.startsWith(prefix))
  if (!line || !line.endsWith(')')) throw new Error('missing context literal')
  const text = JSON.parse(line.slice(prefix.length, -1))
  if (typeof text !== 'string') throw new Error('context literal must be a JSON string')
  return asRecord(JSON.parse(text))
}

beforeAll(() => {
  // The real built runtime must exist for the production readiness gate.
  expect(existsSync(resolveGatewayPath())).toBe(true)
})

afterEach(async () => {
  for (const harness of harnesses.splice(0).reverse()) {
    try {
      await harness.close()
    } catch {
      /* cleanup must not mask assertions */
    }
  }
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      dispose()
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
  // harnesses are closed in afterEach; this is a final drain for safety.
  for (const harness of harnesses.splice(0)) {
    try {
      await harness.close()
    } catch {
      /* ignore */
    }
  }
})

const FULL = [
  '4.1',
  '4.2',
  '3.6',
  '3.7',
  '4.9',
  '4.10',
  '5.10',
  '6.9',
  '8.2',
  '8.3',
  '8.4',
  '8.5',
  '8.6',
  '8.7',
  '8.8',
]
const COMPUTE = ['4.1', '4.2', '8.7']
const RECIPES = ['4.1', '4.2', '4.9', '4.10', '8.2', '8.3', '8.8']
const C_OPS = MODELING_ACTION_DESCRIPTORS.filter((row) => row.owner === 'C').map((row) => row.op)
const DIRECTORY = { op: 'catalog', args: { family: 'modeling' } }
const PREVIEW = { op: 'plan_build', session_id: SESSION_ID, args: { dry_run: true } }

async function directoryOps(surface: Surface) {
  const result = await surface.run('blender_op', DIRECTORY, execMain())
  const body = asRecord(JSON.parse(String(result.text)))
  expect(body.family).toBe('modeling')
  return (body.actions as unknown[]).map((action) => asRecord(action).op)
}

function previewReply() {
  return markerReply('plan_build', {
    op: 'plan_build',
    ok: true,
    committed: false,
    complete: true,
    failure: null,
    persistence: null,
    targets: [],
    affected: [],
    observations: [],
    artifacts: [],
    domain: { ok: true, dry_run: true },
  })
}

describe.each(['web', 'desktop'] as const)(
  'installed modeling composition via plugin.apply (%s)',
  (profile) => {
    it('matches the generated H/P/C surface and removes disabled actions from both directory and execution', async () => {
      const gateway = await startGateway()
      const surface = createSurface(gateway, profile, rolloutEnv(profile, FULL))
      expect(surface.fake.tools.map((tool) => tool.name).sort()).toEqual([...SIX_TOOLS].sort())
      const expected = MODELING_ACTION_DESCRIPTORS.map((row) => row.op)
      expect([H_OPS.length, P_OPS.length, C_OPS.length]).toEqual([8, 48, 6])
      const tool = surface.tool('blender_op')
      expect(tool.description).toContain('args={"family":"modeling"}')
      expect(tool.description).toContain('顶层 modeling')
      expect(tool.description).toContain('session_id')
      expect(tool.description).toContain('cleanup:false')
      expect(tool.description).not.toContain('args.dry_run=true 不需要会话')
      expect(opEnumOf(tool).filter((op) => op.startsWith('modeling_'))).toEqual(expected)
      expect(await directoryOps(surface)).toEqual(expected)
      const help = await surface.run(
        'blender_op',
        { action: 'help', args: DIRECTORY.args },
        execMain(),
      )
      for (const op of expected) expect(help.text).toContain(op)
      process.env[KEY] = rolloutEnv(profile, COMPUTE)
      expect(await directoryOps(surface)).toEqual(C_OPS)
      for (const args of [readArgs(), { op: 'modeling_task_read', modeling: {} }]) {
        const result = await surface.run('blender_op', args, execMain())
        expect(result).toMatchObject({ ok: false, failure: { code: 'unsupported' } })
      }
      process.env[KEY] = rolloutEnv(profile, [])
      expect(await directoryOps(surface)).toEqual([])
      const closed = await surface.run(
        'blender_op',
        { op: 'modeling_shape_help', modeling: {} },
        execMain(),
      )
      expect(closed).toMatchObject({ ok: false, failure: { code: 'unsupported' } })
      expect(gateway.actCalls).toHaveLength(0)
    })

    it('preserves the legacy description with only ledger actions installed', async () => {
      const gateway = await startGateway()
      const original = createSurface(gateway, profile, undefined)
      const ledger = createSurface(
        gateway,
        profile,
        rolloutEnv(profile, ['4.1', '4.2', '3.6', '3.7']),
      )
      expect(ledger.tool('blender_op').description).toBe(original.tool('blender_op').description)
      expect(await directoryOps(ledger)).toEqual(H_OPS)
    })

    it('executes the fixed compute worker with no kernel or ledger slices', async () => {
      const gateway = await startGateway()
      process.env.DSH_BLENDER_GATEWAY_ENTRY = path.join(ARTIFACT_ROOT, 'missing-gateway.js')
      const surface = createSurface(gateway, profile, rolloutEnv(profile, COMPUTE))
      expect(await directoryOps(surface)).toEqual(C_OPS)
      expect(surface.tool('blender_op').description).toContain('args={"family":"modeling"}')
      expect(surface.tool('blender_op').description).not.toContain('cleanup:false')
      const request = { op: 'modeling_shape_help', modeling: {} }
      const result = await surface.run('blender_op', request, execMain())
      const tool = surface.tool('blender_op')
      expect(violations(tool.output.schema, result)).toEqual([])
      expect(result).toMatchObject({ ok: true, op: request.op, persistence: null, affected: [] })
      const blocks = tool.output.render(request, result) as Array<{ text: string }>
      expect(JSON.parse(blocks[0].text)).toMatchObject({
        op: request.op,
        pure: { module: 'shapegen.py' },
      })
      expect(gateway.actCalls).toHaveLength(0)
    })

    it('routes a locked recipe through exclusive proof, then rejects the same name after revocation', async () => {
      const gateway = await startGateway()
      const surface = createSurface(gateway, profile, rolloutEnv(profile, RECIPES))
      gateway.setActImpl(previewReply)
      const result = await surface.run('blender_op', PREVIEW, execMain())
      expect(gateway.actCalls).toHaveLength(1)
      expect(gateway.actCalls[0].code).toContain('_dsh_recipe_entry.execute(')
      expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeFalsy()
      expect(JSON.parse(String(result.text))).toMatchObject({
        ok: true,
        committed: false,
        op: PREVIEW.op,
      })
      expect(violations(surface.tool('blender_op').output.schema, result)).toEqual([])
      process.env[KEY] = rolloutEnv(
        profile,
        RECIPES.filter((id) => id !== '8.8'),
      )
      const closed = await surface.run('blender_op', PREVIEW, execMain())
      expect(JSON.parse(String(closed.text))).toMatchObject({
        ok: false,
        failure: { code: 'unsupported' },
      })
      expect(gateway.actCalls).toHaveLength(1)
    })

    it('does not promote a partial write scope, accept caller fields or infer a missing session', async () => {
      const gateway = await startGateway()
      const surface = createSurface(gateway, profile, rolloutEnv(profile, RECIPES))
      gateway.setActImpl(previewReply)
      for (const extra of [
        { write_scope: 'object:Part' },
        { caller: { role: 'main' } },
        { session_id: '' },
        { args: [] },
      ]) {
        const result = await surface.run('blender_op', { ...PREVIEW, ...extra }, execMain())
        expect(result.envelope).toMatchObject({ ok: false, code: 'invalid_params' })
      }
      expect(gateway.actCalls).toHaveLength(0)
    })

    it('reserves all five names even when no P binding can be built at registration time', async () => {
      const gateway = await startGateway()
      process.env.DSH_BLENDER_GATEWAY_ENTRY = path.join(ARTIFACT_ROOT, 'missing-gateway.js')
      const surface = createSurface(gateway, profile, rolloutEnv(profile, RECIPES))
      expect(opEnumOf(surface.tool('blender_op'))).not.toContain('modeling_observe')
      for (const op of [
        'blockout_base',
        'blockout_batch',
        'shape_revolve',
        'plan_build',
        'pipe_run',
      ]) {
        const result = await surface.run(
          'blender_op',
          { op, args: {}, session_id: SESSION_ID },
          execMain(),
        )
        expect(result.envelope, op).toMatchObject({ op, verdict: 'fail' })
        expect(JSON.parse(String(result.text))).toMatchObject({
          ok: false,
          failure: { code: 'unsupported' },
        })
      }
      expect(gateway.actCalls).toHaveLength(0)
    })
  },
)

describe('kernel transport readiness and registration', () => {
  it('requires the real packaged runtime and kernel implementation before exposing P actions', () => {
    const real = resolveKernelReadiness()
    expect(real.gateway).toBe(true)
    expect(real.kernel).toBe(true)
    expect(real.ready).toBe(true)
    const domain = path.dirname(path.dirname(kernelDispatchPath()))
    const creationFiles = [
      'actions/create_primitive.py',
      'immediate/primitives.py',
      'immediate/common.py',
      'immediate/mesh_ops.py',
    ].every((relative) => existsSync(path.resolve(domain, relative)))
    const dispatchText = existsSync(kernelDispatchPath())
      ? readFileSync(kernelDispatchPath(), 'utf8')
      : ''
    const creationDeclared =
      /^[ \t]*"modeling_box_create",\s*$/m.test(dispatchText) &&
      /^[ \t]*"modeling_box_create":\s*"write",\s*$/m.test(dispatchText)
    const migrationFiles = [
      'actions/migration.py',
      'actions/protected_effects.py',
      'actions/protected_immediate.py',
      'actions/protected_join.py',
      'actions/protected_adapters.py',
      'effects/spec.py',
      'immediate/compensation.py',
      'immediate/join.py',
      'adapters/mesh_fix.py',
      'adapters/sculpt.py',
      '../kernel/kit.py',
    ]
    const migrationInstalled =
      migrationFiles.every((relative) => existsSync(path.resolve(domain, relative))) &&
      dispatchText.includes('from . import migration') &&
      /migration\.execute\(op,\s*value,\s*trusted\)/.test(dispatchText)
    const expectedRealOps = [
      ...P_OPS.filter(
        (op) =>
          !NEW_SCENE_OPS.includes(op) &&
          (op !== CREATION_OP || (creationFiles && creationDeclared)),
      ),
      ...(migrationInstalled ? NEW_SCENE_OPS : []),
    ]
    expect(real.ops).toEqual(expectedRealOps)
    expect(kernelDispatchPath()).toMatch(/modeling[\\/]actions[\\/]dispatch\.py$/)
    expect(existsSync(kernelDispatchPath())).toBe(true)

    const markers: Record<string, string> = {
      'delegation-channel.js': 'verifyModeling',
      'modeling.js': 'bound_call',
      'middleware.js': 'verifiedModelingCall',
      'router.js': 'checkModelingProof',
      'dispatch.py':
        'def bound_call(context):\n    pass\ndef execute(op, value):\n    pass\n' +
        '"modeling_observe"\n"modeling_bevel_add"\n',
    }
    const readMarker = (file: string) => {
      for (const [suffix, text] of Object.entries(markers)) {
        if (file.replace(/\\/g, '/').endsWith(suffix)) return text
      }
      return ''
    }
    const subset = resolveKernelReadiness({
      gatewayPath: '/fake/runtime/gateway.js',
      kernelPath: '/fake/dispatch.py',
      exists: () => true,
      readText: readMarker,
    })
    expect(subset.gateway).toBe(true)
    expect(subset.kernel).toBe(true)
    expect(subset.ready).toBe(true)
    expect(subset.ops).toEqual(['modeling_observe', 'modeling_bevel_add'])

    const stale = resolveKernelReadiness({
      gatewayPath: '/fake/runtime/gateway.js',
      kernelPath: '/fake/dispatch.py',
      exists: () => true,
      readText: (file) =>
        file.replace(/\\/g, '/').endsWith('modeling.js') ? 'stale' : readMarker(file),
    })
    expect(stale.gateway).toBe(false)
    expect(stale.ready).toBe(false)

    const missingGateway = resolveKernelReadiness({
      gatewayPath: '/missing/runtime/gateway.js',
      kernelPath: '/fake/dispatch.py',
      exists: (file) => !file.includes('gateway.js'),
      readText: readMarker,
    })
    expect(missingGateway.gateway).toBe(false)
    expect(missingGateway.ready).toBe(false)

    const missingKernel = resolveKernelReadiness({
      gatewayPath: '/fake/runtime/gateway.js',
      kernelPath: '/missing/dispatch.py',
      exists: (file) => !file.endsWith('dispatch.py'),
      readText: readMarker,
    })
    expect(missingKernel.kernel).toBe(false)
    expect(missingKernel.ops).toEqual([])
    expect(missingKernel.ready).toBe(false)
  })

  it('keeps P hidden by default and exposes it only with exact alpha.2 and H-independent selectors', async () => {
    const gateway = await startGateway()
    const other: Profile = 'desktop'
    const offPlans: Array<[string, string | undefined]> = [
      ['missing', undefined],
      ['invalid', 'not-json'],
      ['4.1+4.2', rolloutEnv('web', ['4.1', '4.2'])],
      ['missing 4.10', rolloutEnv('web', ['4.1', '4.2', '4.9'])],
      ['missing 4.9', rolloutEnv('web', ['4.1', '4.2', '4.10'])],
      ['alpha.1', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10'], '0.4.0-alpha.1')],
      ['alpha.3', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10'], '0.4.0-alpha.3')],
      ['internal slice', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10', '3.1'])],
      ['other profile', rolloutEnv(other, ['4.1', '4.2', '4.9', '4.10'])],
    ]
    for (const [name, plan] of offPlans) {
      const surface = createSurface(gateway, 'web', plan)
      expect(surface.fake.tools.map((tool) => tool.name).sort(), name).toEqual(
        [...SIX_TOOLS].sort(),
      )
      const opTool = surface.tool('blender_op')
      const props = asRecord(asRecord(opTool.parameters).properties)
      expect(props.modeling, name).toBeUndefined()
      expect(opTool.description, name).not.toContain('args={"family":"modeling"}')
      expect(opTool.description, name).toContain('args.dry_run=true 不需要会话')
      const enumOps = opEnumOf(opTool)
      for (const op of P_OPS) expect(enumOps, name).not.toContain(op)
    }

    process.env.DSH_BLENDER_GATEWAY_ENTRY = path.join(ARTIFACT_ROOT, 'missing-gateway.js')
    const unready = createSurface(gateway, 'web', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10']))
    expect(opEnumOf(unready.tool('blender_op'))).not.toContain('modeling_observe')
    delete process.env.DSH_BLENDER_GATEWAY_ENTRY

    const pOnly = createSurface(gateway, 'web', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10']))
    const pTool = pOnly.tool('blender_op')
    const pEnum = opEnumOf(pTool)
    expect(pTool).toBeDefined()
    expectOriginalKernel(pEnum)
    for (const op of H_OPS) expect(pEnum).not.toContain(op)
    expect(asRecord(asRecord(pTool.parameters).properties).modeling).toBeDefined()
    expect(violations(pTool.output.schema, { text: 'legacy' })).toEqual([])

    const both = createSurface(
      gateway,
      'web',
      rolloutEnv('web', ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10']),
    )
    const bothEnum = opEnumOf(both.tool('blender_op'))
    for (const op of H_OPS) expect(bothEnum).toContain(op)
    expectOriginalKernel(bothEnum)

    const graphAndEval = createSurface(
      gateway,
      'web',
      rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10', '5.10', '6.9']),
    )
    const geEnum = opEnumOf(graphAndEval.tool('blender_op'))
    expect(geEnum).not.toContain(CREATION_OP)
    for (const op of ORIGINAL_OPS) expect(geEnum).toContain(op)
    for (const op of NEW_SCENE_OPS) expect(geEnum).not.toContain(op)

    const selectors = operatorSelectors('web')
    const workflow = workflowSelectors('web')
    const fakeReady = {
      gatewayPath: '/fake/runtime/gateway.js',
      kernelPath: '/fake/dispatch.py',
      exists: () => true,
      readText: (file: string) => {
        if (file.endsWith('delegation-channel.js')) return 'verifyModeling'
        if (file.endsWith('modeling.js')) return 'bound_call'
        if (file.endsWith('middleware.js')) return 'verifiedModelingCall'
        if (file.endsWith('router.js')) return 'checkModelingProof'
        if (file.endsWith('dispatch.py'))
          return 'def bound_call(context):\n    pass\ndef execute(op, value):\n    pass\n"modeling_observe"\n'
        return ''
      },
    }
    process.env[KEY] = rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10'])
    const subsetBinding = createKernelTransportBinding({
      binding: gatewayBindingForTest(gateway),
      selectors,
      workflow,
      readiness: fakeReady,
    })
    expect(subsetBinding?.ops).toEqual(['modeling_observe'])
    expect(subsetBinding?.kernel?.legalOps()).toEqual(['modeling_observe'])
  })

  it('does no readiness I/O on an inactive kernel and rejects missing write protection', () => {
    const required = [
      'guarded_write.py',
      'modifier_stack.py',
      'writesets.py',
      'coordination.py',
      'checkpoint.py',
      'recovery.py',
      'resources.py',
      'observe.py',
      'registry.py',
    ]
    for (const missing of required) {
      const partial = resolveKernelReadiness({
        exists: (file) => path.basename(file) !== missing && existsSync(file),
      })
      expect(partial.ready, missing).toBe(false)
      expect(partial.ops, missing).toEqual([])
    }
    let reads = 0
    const disabled = createKernelTransportBinding({
      selectors: operatorSelectors('web', {}),
      workflow: workflowSelectors('web', {}),
      binding: {} as GatewayBinding,
      readiness: {
        exists: () => {
          reads += 1
          return false
        },
      },
    })
    expect(disabled).toBeUndefined()
    expect(reads).toBe(0)
  })

  it('never calls an interrupted or ambiguous write a confirmed preflight refusal', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10']))
    const base = gatewayBindingForTest(gateway)
    const exec = execMain()
    const replies = [
      { ok: false, code: 'py_still_running' },
      { ok: false, code: 'unexpected_failure' },
      { ok: true, op: 'wrong_action', result: { ok: true } },
      { ok: false, code: 'modeling_recovery_required' },
      { ok: false, code: 'unsupported', scene_changed: true },
      null,
    ]
    let count = 0
    let current: unknown
    const client: GatewayClient = {
      ...base.client,
      async requestJson<T>(request: Parameters<GatewayClient['requestJson']>[0]) {
        if (request.path !== '/act') return base.client.requestJson<T>(request)
        count++
        if (current === null) throw new Error('transport interrupted')
        return { ok: true as const, value: current as T }
      },
    }
    const transport = createKernelTransportBinding({
      selectors: operatorSelectors('web'),
      workflow: workflowSelectors('web'),
      binding: { ...base, client },
    })
    expect(transport).toBeDefined()
    for (const [index, reply] of replies.entries()) {
      current = reply
      const result = await EXEC_CTX.run({ caller: MAIN, signal: exec.signal as AbortSignal }, () =>
        transport!.invoke(writeArgs(), exec),
      )
      expect(result).toMatchObject({
        ok: false,
        failure: {
          scene_changed: reply?.scene_changed === true ? true : 'unknown',
          recovery: 'needs_recovery',
        },
      })
      expect(violations(surface.tool('blender_op').output.schema, result)).toEqual([])
      expect(count).toBe(index + 1)
    }
    current = { ok: false, code: 'scope_required' }
    const rejected = await EXEC_CTX.run({ caller: MAIN }, () =>
      transport!.invoke(writeArgs(), exec),
    )
    expect(rejected).toMatchObject({
      ok: false,
      failure: { code: 'scope_forbidden', scene_changed: false, recovery: 'rejected_before_write' },
    })
    expect(count).toBe(replies.length + 1)
  })

  it('executes main reads and writes through the real plugin registration chain, Gateway gates and supervised IPC', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10']))
    const tool = surface.tool('blender_op')
    gateway.setActImpl(async () => markerReply('modeling_observe', observeDomain()))
    const read = await surface.run('blender_op', readArgs(), execMain())
    expect(violations(tool.output.schema, read)).toEqual([])
    expect(read.version).toBe(1)
    expect(read.ok).toBe(true)
    expect(read.op).toBe('modeling_observe')
    expect(read.failure).toBeNull()
    expect(read.domain).toEqual(observeDomain())
    expect(asRecord(read.summary).ok).toBe(true)
    expect(gateway.actCalls).toHaveLength(1)
    expect(gateway.actCalls[0].instanceId).toBe(INSTANCE_ID)
    expect(gateway.actCalls[0].code).toContain('with _dsh_modeling_dispatch.bound_call(')
    expect(gateway.actCalls[0].code).toContain('MODELING_RESULT')
    expect(contextLiteralOf(gateway.actCalls[0].code)).toEqual({
      caller: { id: 'root', role: 'main' },
      session: { id: SESSION_ID, active: true, authorized: true },
    })
    const rendered = JSON.stringify(tool.output.render(readArgs(), read))
    expect(rendered).toContain('modeling_observe')
    expect(rendered).not.toContain(SECRET)
    expect(rendered).not.toContain('private_blob')

    gateway.setActImpl(async () => markerReply('modeling_bevel_add', writeDomain('keep_live')))
    const write = await surface.run('blender_op', writeArgs(), execMain())
    expect(violations(tool.output.schema, write)).toEqual([])
    expect(write.version).toBe(1)
    expect(write.ok).toBe(true)
    expect(write.op).toBe('modeling_bevel_add')
    expect(write.domain).toEqual(writeDomain('keep_live'))
    expect(gateway.actCalls).toHaveLength(2)
    expect(gateway.actCalls[1].code).toContain('with _dsh_modeling_dispatch.bound_call(')
    expect(contextLiteralOf(gateway.actCalls[1].code)).toEqual({
      caller: { id: 'root', role: 'main' },
      session: { id: SESSION_ID, active: true, authorized: true },
      scope: { id: SESSION_ID, kind: 'exclusive' },
    })
    expect(gateway.sessions.getSession(SESSION_ID)?.activePy).toBeNull()
  })

  it('enforces real Gateway session, permission, revocation, lease and consumption boundaries', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10']))
    const tool = surface.tool('blender_op')
    const native = installNativeFixture()
    await attachSub(gateway, native.link)
    gateway.setActImpl(async () => markerReply('modeling_bevel_add', writeDomain('keep_live')))

    const denied = await surface.run('blender_op', writeArgs(), execSub(native.child))
    expect(violations(tool.output.schema, denied)).toEqual([])
    expect(denied.ok).toBe(false)
    expect(asRecord(denied.failure).code).toBe('scope_forbidden')
    expect(gateway.actCalls).toHaveLength(0)

    await grantSub(gateway, native.link)
    const allowed = await surface.run('blender_op', writeArgs(), execSub(native.child))
    expect(violations(tool.output.schema, allowed)).toEqual([])
    expect(allowed.ok).toBe(true)
    expect(gateway.actCalls).toHaveLength(1)
    expect(contextLiteralOf(gateway.actCalls[0].code)).toEqual({
      caller: { id: 'child', role: 'sub' },
      session: { id: SESSION_ID, active: true, authorized: true },
      scope: { id: SESSION_ID, kind: 'exclusive' },
    })

    await revokeSub(gateway, native.link)
    const revoked = await surface.run('blender_op', writeArgs(), execSub(native.child))
    expect(violations(tool.output.schema, revoked)).toEqual([])
    expect(revoked.ok).toBe(false)
    expect(asRecord(revoked.failure).code).toBe('scope_forbidden')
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
    const leased = await surface.run('blender_op', writeArgs(), execMain())
    expect(violations(tool.output.schema, leased)).toEqual([])
    expect(leased.ok).toBe(false)
    expect(asRecord(leased.failure).code).toBe('scope_conflict')
    expect(gateway.actCalls).toHaveLength(1)
    await gateway.rawCall('/release', { holder: 'other' })

    const consume = await surface.run(
      'blender_op',
      {
        op: 'modeling_boolean_add',
        modeling: {
          target: RES,
          cutter: CUT,
          operation: 'difference',
          persistence: 'bake',
          consume_cutter: true,
        },
        session_id: SESSION_ID,
      },
      execMain(),
    )
    expect(violations(tool.output.schema, consume)).toEqual([])
    expect(consume.ok).toBe(false)
    expect(asRecord(consume.failure).code).toBe('unsupported')
    expect(gateway.actCalls).toHaveLength(1)

    const wrongSession = await surface.run(
      'blender_op',
      { ...readArgs(), session_id: 'user-gui:missing' },
      execMain(),
    )
    expect(violations(tool.output.schema, wrongSession)).toEqual([])
    expect(wrongSession.ok).toBe(false)
    expect(asRecord(wrongSession.failure).code).toBe('session_not_ready')
    expect(gateway.actCalls).toHaveLength(1)

    await expect(
      surface.run(
        'blender_op',
        { op: 'modeling_unknown', modeling: {}, session_id: SESSION_ID },
        execMain(),
      ),
    ).rejects.toThrow()
    expect(gateway.actCalls).toHaveLength(1)
  })

  it('keeps the 7.2 TS resource coordinator pluggable without fabricating 7.1 Python write sets', async () => {
    const gateway = await startGateway()
    const surface = createSurface(gateway, 'web', rolloutEnv('web', ['4.1', '4.2', '4.9', '4.10']))
    const coordinator = createResourceCoordinator()
    const plan = deriveResourcePlan('modeling_bevel_add', {
      primary: RES,
      modifier: null,
      cutter: null,
      consuming: false,
      persistence: 'keep_live',
      taskId: null,
      acceptanceVersion: null,
      revises: false,
    })
    const held = await coordinator.acquire(plan, 'other-agent')
    expect(held.ok).toBe(true)
    const selectors = operatorSelectors('web')
    const workflow = workflowSelectors('web')
    const binding = createKernelTransportBinding({
      binding: gatewayBindingForTest(gateway),
      selectors,
      workflow,
      coordination: {
        coordinator,
        plan: ({ op, request }) => deriveResourcePlan(op, request),
      },
    })
    expect(binding).toBeDefined()
    gateway.setActImpl(async () => markerReply('modeling_bevel_add', writeDomain('keep_live')))
    const exec = execMain()
    const conflicted = await EXEC_CTX.run(
      {
        caller: MAIN,
        signal: exec.signal as AbortSignal,
      },
      () => binding!.invoke(writeArgs(), exec),
    )
    const conflictReceipt = asRecord(conflicted)
    expect(violations(surface.tool('blender_op').output.schema, conflictReceipt)).toEqual([])
    expect(conflictReceipt.ok).toBe(false)
    expect(asRecord(conflictReceipt.failure).code).toBe('scope_conflict')
    expect(gateway.actCalls).toHaveLength(0)
    if (held.ok) held.release()

    const allowed = await EXEC_CTX.run(
      {
        caller: MAIN,
        signal: exec.signal as AbortSignal,
      },
      () => binding!.invoke(writeArgs(), exec),
    )
    const allowedReceipt = asRecord(allowed)
    expect(violations(surface.tool('blender_op').output.schema, allowedReceipt)).toEqual([])
    expect(allowedReceipt.ok).toBe(true)
    expect(gateway.actCalls).toHaveLength(1)
  })
})
