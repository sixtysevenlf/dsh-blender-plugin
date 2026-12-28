/**
 * 9.8 DNN 稳定调用面的消费侧适配与跨 change 合流回归。
 *
 * 本文件是 Host 侧集成夹具：使用真实 Cordis Context、真实 @deepseek-ai/dsh-tools
 * ToolRegistry 与真实 plugin.apply(ctx, config) 注册六个工具，经真实 SDK 调用
 * blender_op(action=plan) 访问现行 vision_*，并连接由测试在隔离 home/workdir 上
 * 启动的真实临时 Gateway（lib/runtime/gateway.js）。
 *
 * 边界：不启动 Blender / GUI 会话，不联网、不调用付费服务、不读取用户资料、不下载
 * 模型；Gateway 以 DSH_BLENDER_DNN=off 与隔离 home/sharedRoot 运行，只走不启动
 * worker 的 host-local / 输入校验 / DNN 配置门路径。它不修改 vision 内部、资源锁、
 * 建模开关或生成物；所有临时目录在 temp/test-artifacts/vision-call-boundary 下。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  ToolRegistry,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ToolDefinition,
  type ToolExecutionResult,
} from '@deepseek-ai/dsh-tools'
import * as plugin from '../../../../src/index.js'
import type { HostContext } from '../../../../src/host/context.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import { startBackend, type Backend } from '../../../helpers/backend.js'
import { pkgPath } from '../../../helpers/pkg.js'
import {
  PLAN_HOST_LOCAL,
  PLAN_HOST_LOCAL_OPS,
  PLAN_SESSION_FREE,
  PLAN_SESSION_FREE_OPS,
  isSessionFreePlanOp,
  planGateMode,
} from '../../../../shared/protocol/op-policy.generated.js'
import {
  MODELING_ACTION_ENUM,
  TOOL_OP_PLAN_OPS,
  TOOL_PARAM_SCHEMAS,
} from '../../../../shared/protocol/tool-surface.generated.js'

type Profile = 'web' | 'desktop'
type JsonRecord = Record<string, unknown>

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ENABLE = ['4.1', '4.2', '3.6', '3.7'] as const
const SIX_TOOLS = [
  'blender_session',
  'blender_op',
  'blender_py',
  'blender_see',
  'blender_run',
  'blender_inspect',
] as const
const VISION_OPS = [
  'vision_status',
  'vision_analyze',
  'vision_compare',
  'vision_detect',
  'vision_track',
  'vision_pass',
  'vision_selftest',
  'vision_help',
  'vision_infer',
] as const
const FORBIDDEN_RESULT_KEYS = [
  'handle',
  'loadedHandle',
  'runtimeResolution',
  'runner',
  'blender',
  'lease',
  'session',
] as const
const LOCK_FILE = '.dsh-blender-profile.lock'
const BASE_OP_ENUM = [
  ...(TOOL_PARAM_SCHEMAS.blender_op as unknown as { op: { enum: readonly string[] } }).op.enum,
]
const ENV_KEYS = [
  'DSH_HOME',
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_WORKDIR',
  'DSH_BLENDER_DNN',
  'DSH_HOST_ID',
  'DSH_BLENDER_GATEWAY_PORT',
  KEY,
] as const
const BASELINE = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]))
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'vision-call-boundary')
const roots: string[] = []
const fixtures: HostFixture[] = []
const backends: Backend[] = []
let callSeq = 0

interface FixtureAgent {
  id: string
  options: { subagentDepth: number }
  session: {
    id: string
    header: { id: string; origin: string; delegationDepth: number }
  }
}

interface HostFixture {
  root: Context
  call(args: Record<string, unknown>, agent: FixtureAgent): Promise<ToolExecutionResult>
  opTool(): ToolDefinition
  toolNames(): string[]
  dispose(): Promise<void>
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0).reverse()) {
    try {
      await fixture.dispose()
    } catch {
      /* cleanup must not mask the assertion */
    }
  }
  for (const backend of backends.splice(0).reverse()) {
    try {
      await backend.stop()
    } catch {
      /* best-effort gateway cleanup */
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

function asRecord(value: unknown): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as JsonRecord
}

function isolatedRoot(): string {
  mkdirSync(ARTIFACT_ROOT, { recursive: true })
  const root = mkdtempSync(path.join(ARTIFACT_ROOT, 'v-'))
  roots.push(root)
  return root
}

function configureProfileEnv(
  home: string,
  workDir: string,
  shared: string,
  profile: Profile,
  rollout: string | undefined,
): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  delete process.env.DSH_HOST_ID
  delete process.env.DSH_BLENDER_GATEWAY_PORT
  delete process.env.DSH_BLENDER_DNN
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = profile
  process.env.DSH_BLENDER_SHARED_HOME = shared
  process.env.DSH_BLENDER_WORKDIR = workDir
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  resetDnnHomeCache()
}

function rolloutEnv(profile: Profile): string {
  return JSON.stringify({ [profile]: { version: ALPHA2, enable: [...ENABLE] } })
}

async function startIsolatedGateway(
  profile: Profile,
  home: string,
  workDir: string,
  shared: string,
): Promise<Backend> {
  const backend = await startBackend({
    home,
    workDir,
    env: {
      DSH_HOME: path.join(home, '.dsh'),
      DSH_BLENDER_HOME: home,
      DSH_BLENDER_PROFILE_HOME: home,
      DSH_BLENDER_PROFILE: profile,
      DSH_BLENDER_SHARED_HOME: shared,
      DSH_BLENDER_WORKDIR: workDir,
      // Deterministic DNN-off lock: no worker spawn, no model download, no user config.
      DSH_BLENDER_DNN: 'off',
    },
  })
  backends.push(backend)
  return backend
}

function provide(root: Context, name: string, value: unknown): void {
  ;(root as unknown as { provide(name: string, value: unknown): unknown }).provide(name, value)
}

async function createHostFixture(profile: Profile, port: number): Promise<HostFixture> {
  const root = new Context()
  provide(root, 'systemPrompt', { tools() {}, section() {} })
  provide(root, 'agents', { get: () => undefined })
  provide(root, 'subagents', {
    rootOf: (agent: FixtureAgent) => agent,
    getProvider: () => undefined,
  })
  ;(root as unknown as HostContext).profileContext = { name: profile }
  const toolsFiber = root.plugin(ToolRegistry as never, { mode: 'native' } as never)
  await toolsFiber
  const pluginFiber = root.plugin(
    {
      name: 'dsh-blender-plugin-vision-call-boundary-fixture',
      inject: plugin.inject,
      apply(ctx: unknown) {
        plugin.apply(ctx as HostContext, { autoStart: false, tui: false, port })
      },
    } as never,
    {} as never,
  )
  await pluginFiber
  let pluginDisposed = false
  let disposed = false
  const fixture: HostFixture = {
    root,
    call(args: Record<string, unknown>, agent: FixtureAgent) {
      callSeq += 1
      return root.tools.execute({
        callId: ('vision-call-boundary-' + String(callSeq)) as never,
        name: 'blender_op',
        arguments: args,
        agent: agent as never,
        signal: new AbortController().signal,
      })
    },
    opTool() {
      const tool = root.tools.get('blender_op')
      if (!tool) throw new Error('blender_op was not registered')
      return tool
    },
    toolNames() {
      return root.tools.schemas().map((schema) => schema.name)
    },
    async dispose() {
      if (disposed) return
      disposed = true
      if (!pluginDisposed) {
        pluginDisposed = true
        await pluginFiber.dispose()
      }
      await toolsFiber.dispose()
    },
  }
  fixtures.push(fixture)
  return fixture
}

function rootAgent(): FixtureAgent {
  return {
    id: 'root-1',
    options: { subagentDepth: 0 },
    session: { id: 'root-1', header: { id: 'root-1', origin: 'main', delegationDepth: 0 } },
  }
}

function parametersOf(tool: ToolDefinition): JsonRecord {
  return asRecord(tool.parameters as unknown as JsonSchemaNode)
}

function opEnumOf(tool: ToolDefinition): string[] {
  return asRecord(asRecord(parametersOf(tool).properties).op).enum as string[]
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

function importSpecifiers(source: string): string[] {
  const out: string[] = []
  const pattern = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g
  let match: RegExpExecArray | null = pattern.exec(source)
  while (match) {
    out.push(match[1])
    match = pattern.exec(source)
  }
  return out
}

interface VisionScenario {
  op: (typeof VISION_OPS)[number]
  args: JsonRecord
  expect: JsonRecord
}

function visionScenarios(home: string): VisionScenario[] {
  // vision_selftest 会请求 worker，故这里只经可见枚举与公开策略断言，不触发 worker 启动。
  const missing = path.join(home, 'missing-image.png')
  return [
    {
      op: 'vision_status',
      args: {},
      expect: { ok: true, op: 'vision_status' },
    },
    {
      op: 'vision_help',
      args: {},
      expect: { ok: true, op: 'vision_help' },
    },
    {
      op: 'vision_detect',
      args: { path: missing, model: 'yolo26n' },
      expect: {
        ok: false,
        op: 'vision_detect',
        stage: 'config',
        code: 'dnn_disabled',
        retryable: false,
      },
    },
    {
      op: 'vision_infer',
      args: { path: missing, model: 'yolo26n' },
      expect: {
        ok: false,
        op: 'vision_infer',
        stage: 'config',
        code: 'dnn_disabled',
        retryable: false,
      },
    },
    {
      op: 'vision_analyze',
      args: { path: missing },
      expect: {
        ok: false,
        op: 'vision_analyze',
        stage: 'input',
        code: 'vision_invalid_image',
        retryable: false,
      },
    },
    {
      op: 'vision_compare',
      args: { ref: missing, candidate: missing },
      expect: {
        ok: false,
        op: 'vision_compare',
        stage: 'input',
        code: 'vision_invalid_image',
        retryable: false,
      },
    },
    {
      op: 'vision_track',
      args: { frames: [] },
      expect: {
        ok: false,
        op: 'vision_track',
        stage: 'input',
        code: 'vision_input_invalid',
        retryable: false,
      },
    },
    {
      op: 'vision_pass',
      args: { manifests: [] },
      expect: {
        ok: false,
        op: 'vision_pass',
        stage: 'input',
        code: 'vision_input_invalid',
        retryable: false,
      },
    },
  ]
}

async function callVision(
  fixture: HostFixture,
  agent: FixtureAgent,
  op: string,
  args: JsonRecord,
): Promise<{ value: JsonRecord; raw: JsonRecord }> {
  const result = await fixture.call({ action: 'plan', op, args }, agent)
  if (result.isError) throw new Error('unexpected tool error: ' + result.error.message)
  const value = asRecord(result.value)
  expect(validateJsonSchemaValue(fixture.opTool().output.schema, value), op).toEqual([])
  const text = String(value.text)
  expect(text, op).not.toContain('已截断')
  const newline = text.indexOf('\n')
  expect(newline, op).toBeGreaterThan(0)
  const raw = asRecord(JSON.parse(text.slice(newline + 1)))
  expect(value.envelope, op).toMatchObject({ contract: 'receipt.v2', op })
  return { value, raw }
}

function expectVisionEnvelope(raw: JsonRecord, scenario: VisionScenario): void {
  expect(raw, scenario.op).toMatchObject(scenario.expect)
  for (const key of FORBIDDEN_RESULT_KEYS) expect(raw, scenario.op).not.toHaveProperty(key)
  if (scenario.expect.ok === true) return
  expect(typeof raw.message, scenario.op).toBe('string')
  expect(raw.error, scenario.op).toBe(raw.message)
  expect(raw.root_cause, scenario.op).toBe(raw.message)
  expect(typeof raw.fix, scenario.op).toBe('string')
  if (typeof raw.fallback === 'string') {
    expect(raw.fallback.length, scenario.op).toBeGreaterThan(0)
  } else {
    expect(asRecord(raw.fallback), scenario.op).toMatchObject({ kind: 'unavailable' })
    expect(typeof asRecord(raw.fallback).summary, scenario.op).toBe('string')
  }
  expect(typeof raw.evidence, scenario.op).toBe('object')
  expect(raw.code, scenario.op).not.toBe('session_unavailable')
  expect(raw.code, scenario.op).not.toBe('session_in_use')
}

async function collectVisionMatrix(
  profile: Profile,
  home: string,
  backend: Backend,
  state: 'off' | 'on',
): Promise<{ opEnum: string[]; results: Record<string, JsonRecord> }> {
  const fixture = await createHostFixture(profile, backend.port)
  try {
    expect(fixture.toolNames()).toEqual([...SIX_TOOLS])
    const tool = fixture.opTool()
    const properties = asRecord(parametersOf(tool).properties)
    const opEnum = opEnumOf(tool)
    for (const op of VISION_OPS) {
      expect(
        opEnum.filter((name) => name === op),
        op,
      ).toHaveLength(1)
    }
    if (state === 'off') {
      expect(opEnum).toEqual(BASE_OP_ENUM)
      expect(properties.modeling).toBeUndefined()
    } else {
      expect(opEnum.slice(0, BASE_OP_ENUM.length)).toEqual(BASE_OP_ENUM)
      const added = opEnum.slice(BASE_OP_ENUM.length)
      expect(added.length).toBeGreaterThan(0)
      for (const op of added) expect(op.startsWith('modeling_'), op).toBe(true)
      expect(added.some((op) => op.startsWith('vision_'))).toBe(false)
      expect(properties.modeling).toBeDefined()
      for (const op of VISION_OPS) {
        expect(JSON.stringify(properties.modeling), op).not.toContain(op)
      }
    }
    expect(validateJsonSchemaValue(tool.output.schema, { text: 'legacy' })).toEqual([])

    const agent = rootAgent()
    const results: Record<string, JsonRecord> = {}
    for (const scenario of visionScenarios(home)) {
      const { value, raw } = await callVision(fixture, agent, scenario.op, scenario.args)
      expectVisionEnvelope(raw, scenario)
      expect(asRecord(value.envelope).verdict, scenario.op).toBe(
        scenario.expect.ok === true ? 'pass' : 'fail',
      )
      const direct = await backend.post('/plan', { op: scenario.op, args: scenario.args })
      expect(direct.status, scenario.op).toBe(200)
      expect(direct.json.ok, scenario.op).toBe(true)
      expect(raw, scenario.op).toEqual(direct.json.result)
      results[scenario.op] = raw
    }

    const status = results.vision_status
    const worker = asRecord(status.worker)
    expect(worker).toMatchObject({ state: 'stopped', pid: null, alive: false, inFlight: 0 })
    expect(asRecord(status.dnn).enabled).toBe(false)
    expect(String(asRecord(status.dnn).reason)).toContain('OpenCV DNN CPU')
    const help = results.vision_help
    expect(String(help.text)).toContain('Gateway host-local')
    expect(String(help.text)).toContain('不需要 GUI 会话')

    const who = await backend.get('/who')
    expect(who.status).toBe(200)
    expect(who.json.sessions).toEqual([])
    expect(asRecord(who.json.lease).active).toBe(false)

    // No GUI session, no modeling ledger/lock, no resource writes.
    expect(existsSync(path.join(home, 'modeling'))).toBe(false)
    expect(dbFiles(home)).toEqual([])
    expect(existsSync(path.join(home, LOCK_FILE))).toBe(true)
    return { opEnum, results }
  } finally {
    await fixture.dispose()
  }
}

describe('vision_* stable call boundary policy and adapter imports', () => {
  it('keeps the DNN host-local session-free baseline free of modeling additions', () => {
    expect([...PLAN_HOST_LOCAL_OPS]).toEqual([...VISION_OPS])
    expect([...PLAN_HOST_LOCAL].sort()).toEqual([...VISION_OPS].sort())
    for (const op of VISION_OPS) {
      expect(PLAN_SESSION_FREE.has(op), op).toBe(true)
      expect(isSessionFreePlanOp(op), op).toBe(true)
      expect(planGateMode(op, false), op).toEqual({
        readOnly: true,
        sessionRead: false,
        needsSession: false,
      })
      expect(TOOL_OP_PLAN_OPS, op).toContain(op)
    }
    expect(PLAN_SESSION_FREE_OPS).toEqual(expect.arrayContaining([...VISION_OPS]))
    expect(
      [...PLAN_HOST_LOCAL_OPS, ...PLAN_SESSION_FREE_OPS].some((op) => op.startsWith('modeling_')),
    ).toBe(false)
    expect(TOOL_OP_PLAN_OPS.length).toBeGreaterThan(VISION_OPS.length)
    expect(TOOL_OP_PLAN_OPS.some((op) => op.startsWith('modeling_'))).toBe(false)
    expect(JSON.stringify(TOOL_PARAM_SCHEMAS.blender_op)).not.toContain('modeling_')
    expect(MODELING_ACTION_ENUM.length).toBeGreaterThan(0)
    expect(MODELING_ACTION_ENUM).toContain('modeling_task_read')
    expect(MODELING_ACTION_ENUM.some((op) => op.startsWith('vision_'))).toBe(false)
  })

  it('keeps the modeling operator adapter on its public stable surface without vision or DNN internals', () => {
    const operatorsDir = pkgPath('src', 'modeling', 'operators')
    const files = readdirSync(operatorsDir)
      .filter((name) => name.endsWith('.ts'))
      .sort()
    expect(files.length).toBeGreaterThan(0)
    const allSpecifiers: string[] = []
    for (const name of files) {
      const source = readFileSync(path.join(operatorsDir, name), 'utf8')
      const specifiers = importSpecifiers(source)
      allSpecifiers.push(...specifiers)
      for (const specifier of specifiers) {
        expect(specifier, name + ' imports ' + specifier).not.toMatch(
          /(?:^|\/)(?:runtime\/vision|features\/dnn)(?:\/|$)|(?:^|\/)vision(?:\/|\.js$)/i,
        )
        expect(specifier, name + ' imports ' + specifier).not.toMatch(/\bdnn\b/i)
      }
      expect(source, name).not.toMatch(/\bvision_[a-z_]+/)
      expect(source, name).not.toMatch(/\bDSH_BLENDER_DNN\b/)
    }
    const adapterSource = readFileSync(path.join(operatorsDir, 'adapters.ts'), 'utf8')
    const adapterSpecifiers = importSpecifiers(adapterSource)
    expect(adapterSpecifiers).toContain('../../tools/op/index.js')
    expect(adapterSpecifiers).toContain('../../contracts/modeling-op.js')
    expect(adapterSpecifiers).not.toContain('../../tools/op/execute.js')
    expect(adapterSpecifiers).not.toContain('../../runtime/vision/dispatch.js')
    expect(adapterSource).not.toMatch(/\bimport\s*\(/)
    expect(adapterSource).not.toMatch(/\brequire\s*\(/)
    expect(adapterSource).toContain('legalModelingOps')
    expect(allSpecifiers.some((specifier) => specifier.includes('vision'))).toBe(false)
    expect(allSpecifiers.some((specifier) => specifier.includes('dnn'))).toBe(false)
  })
})

describe('vision_* through real plugin.apply + SDK blender_op plan and isolated Gateway', () => {
  it.each(['web', 'desktop'] as const)(
    'keeps vision_* visible, host-local, session-free, read-only and error-compatible across modeling off/on (%s)',
    async (profile) => {
      const root = isolatedRoot()
      const home = path.join(root, 'home')
      const workDir = path.join(root, 'work')
      const shared = path.join(root, 'shared')
      mkdirSync(home, { recursive: true })
      mkdirSync(workDir, { recursive: true })
      mkdirSync(shared, { recursive: true })

      configureProfileEnv(home, workDir, shared, profile, undefined)
      const backend = await startIsolatedGateway(profile, home, workDir, shared)

      const off = await collectVisionMatrix(profile, home, backend, 'off')
      expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)

      configureProfileEnv(home, workDir, shared, profile, rolloutEnv(profile))
      const on = await collectVisionMatrix(profile, home, backend, 'on')
      expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)

      expect(on.opEnum.slice(0, off.opEnum.length)).toEqual(off.opEnum)
      expect(on.results).toEqual(off.results)
      expect(existsSync(path.join(home, 'modeling'))).toBe(false)
      expect(dbFiles(home)).toEqual([])
    },
  )
})
