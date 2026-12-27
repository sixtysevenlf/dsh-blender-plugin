/**
 * 1.4 组合根建模接入激活测试。
 *
 * 本文件只是 **Host 服务夹具**：使用真实 Cordis Context 与真实 @deepseek-ai/dsh-tools
 * ToolRegistry，systemPrompt / agents / subagents 为最小宿主服务夹具；经真实
 * plugin.apply(ctx, config) 注册完整六工具，经真实 SDK（ToolRegistry.execute）调用
 * blender_op，走真实 3.7 createTaskInvokerBridge、原生委派与临时 SQLite 账本。
 *
 * 它不是真实 Web / Desktop 双端或真机证据：不启动 Blender、不启动真实 DSH 进程、
 * 不联网、不调用收费 API；所有 profile home 与账本都在 temp/test-artifacts/op-activation
 * 下的隔离目录，autoStart=false。
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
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
import { resolveHostProfile } from '../../../../src/host/profile.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import type { TaskEvent } from '../../../../src/modeling/tasks/types.js'
import { opHelp } from '../../../../src/tools/op/execute.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  TOOL_PARAM_SCHEMAS,
} from '../../../../shared/protocol/tool-surface.generated.js'
import { freePort } from '../../../helpers/backend.js'
import { pkgPath } from '../../../helpers/pkg.js'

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
const EXPECTED_HOST_OPS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) => entry.owner === 'H' && entry.tier === 'host-local',
).map((entry) => entry.op)
const BASE_OP_ENUM = [
  ...(TOOL_PARAM_SCHEMAS.blender_op as unknown as { op: { enum: readonly string[] } }).op.enum,
]
const PLAN_RECEIPT_SAMPLE = {
  text: 'planned',
  envelope: {
    contract: 'receipt.v2',
    op: 'object.create',
    verdict: 'pass',
    summary: 'created',
    top_defects: [],
    next: [],
    images: [],
    provenance: { ms: 1 },
  },
}
const RID1 = '11111111-2222-4333-8444-555555555555'
const SHA = 'a'.repeat(64)
const LOCK_FILE = '.dsh-blender-profile.lock'

type Profile = 'web' | 'desktop'

interface FixtureAgent {
  id: string
  options: { subagentDepth: number }
  session: {
    id: string
    header: {
      id: string
      origin: string
      parentSession?: string
      delegationDepth: number
    }
  }
}

interface HostFixture {
  profile: Profile
  home: string
  root: Context
  agents: Map<string, FixtureAgent>
  roots: WeakMap<object, FixtureAgent>
  registerRoot(id: string): FixtureAgent
  registerChild(id: string, rootId: string): FixtureAgent
  startSub(childId: string, rootId: string, runId?: string): void
  endSub(childId: string, runId?: string): void
  call(args: Record<string, unknown>, agent: FixtureAgent): Promise<ToolExecutionResult>
  opTool(): ToolDefinition
  toolNames(): string[]
  disposePlugin(): Promise<void>
  dispose(): Promise<void>
}

const ENV_KEYS = [
  'DSH_HOME',
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_WORKDIR',
  KEY,
] as const
const BASELINE = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]))
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'op-activation')
const roots: string[] = []
const fixtures: HostFixture[] = []
let callSeq = 0

afterEach(async () => {
  for (const fixture of fixtures.splice(0).reverse()) {
    try {
      await fixture.dispose()
    } catch {
      /* cleanup must not mask the assertion */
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

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as Record<string, unknown>
}

function isolatedHome(): string {
  mkdirSync(ARTIFACT_ROOT, { recursive: true })
  const home = mkdtempSync(path.join(ARTIFACT_ROOT, 'h-'))
  roots.push(home)
  return home
}

function configureProfileEnv(home: string, profile: Profile, rollout: string | undefined): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = profile
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  resetDnnHomeCache()
}

function rolloutEnv(
  profile: Profile,
  enable: readonly string[] = ENABLE,
  version = ALPHA2,
): string {
  return JSON.stringify({ [profile]: { version, enable: [...enable] } })
}

function provide(root: Context, name: string, value: unknown): void {
  ;(root as unknown as { provide(name: string, value: unknown): unknown }).provide(name, value)
}

function emit(root: Context, name: string, event: unknown): void {
  ;(root as unknown as { emit(name: string, event: unknown): void }).emit(name, event)
}

async function createHostFixture(profile: Profile, home: string): Promise<HostFixture> {
  const root = new Context()
  const agents = new Map<string, FixtureAgent>()
  const rootsByAgent = new WeakMap<object, FixtureAgent>()
  const spawnProvider = Object.freeze({
    name: 'spawn',
    continuable: true,
    inheritsParentContext: false,
  })
  provide(root, 'systemPrompt', { tools() {}, section() {} })
  provide(root, 'agents', { get: (id: string) => agents.get(id) })
  provide(root, 'subagents', {
    rootOf: (agent: FixtureAgent) => rootsByAgent.get(agent) ?? agent,
    getProvider: (name: string) => (name === 'spawn' ? spawnProvider : undefined),
  })
  ;(root as unknown as HostContext).profileContext = { name: profile }
  const toolsFiber = root.plugin(ToolRegistry as never, { mode: 'native' } as never)
  await toolsFiber
  const port = await freePort()
  const pluginFiber = root.plugin(
    {
      name: 'dsh-blender-plugin-op-activation-host-fixture',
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
    profile,
    home,
    root,
    agents,
    roots: rootsByAgent,
    registerRoot(id: string) {
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 0 },
        session: { id, header: { id, origin: 'main', delegationDepth: 0 } },
      }
      agents.set(id, agent)
      rootsByAgent.set(agent, agent)
      return agent
    },
    registerChild(id: string, rootId: string) {
      const parent = agents.get(rootId)
      if (!parent) throw new Error('missing root ' + rootId)
      const agent: FixtureAgent = {
        id,
        options: { subagentDepth: 1 },
        session: {
          id,
          header: { id, origin: 'subagent', delegationDepth: 1, parentSession: rootId },
        },
      }
      agents.set(id, agent)
      rootsByAgent.set(agent, parent)
      return agent
    },
    startSub(childId: string, rootId: string, runId = 'run-1') {
      emit(root, 'subagent/start', {
        id: childId,
        parentSessionId: rootId,
        runId,
        local: true,
        provider: 'spawn',
      })
    },
    endSub(childId: string, runId = 'run-1') {
      emit(root, 'subagent/end', { id: childId, runId })
    },
    call(args: Record<string, unknown>, agent: FixtureAgent) {
      callSeq += 1
      return root.tools.execute({
        callId: ('op-activation-' + String(callSeq)) as never,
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
    async disposePlugin() {
      if (pluginDisposed) return
      pluginDisposed = true
      await pluginFiber.dispose()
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

function valueOf(result: ToolExecutionResult): Record<string, unknown> {
  if (result.isError) {
    expect(result.error.message).toBe('unexpected tool error')
    throw new Error(result.error.message)
  }
  return asRecord(result.value)
}

function expectOk(value: Record<string, unknown>, op: string): Record<string, unknown> {
  expect(value.version).toBe(1)
  expect(value.ok).toBe(true)
  expect(value.op).toBe(op)
  expect(value.failure).toBeNull()
  expect(asRecord(value.summary).ok).toBe(true)
  return asRecord(value.domain)
}

function expectFailure(value: Record<string, unknown>, op: string, code: string): void {
  expect(value.version).toBe(1)
  expect(value.ok).toBe(false)
  expect(value.op).toBe(op)
  expect(value.failure).toEqual({
    code,
    scene_changed: false,
    recovery: 'rejected_before_write',
  })
  expect(value.targets).toEqual([])
  expect(value.affected).toEqual([])
  expect(asRecord(value.summary).ok).toBe(false)
}

function requirements(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    goal: '制作硬表面汽车',
    constraints: '保持水密',
    delivery: '可编辑交付',
    acceptance: '水密闭合',
    parameters: '单位毫米',
    budgets: [
      {
        kind: 'hard',
        metric: 'triangles',
        unit: 'count',
        scope: 'body',
        limit: 100000,
        source: 'user',
      },
    ],
    ...overrides,
  }
}

function evidenceInput(id = 'ev-1'): Record<string, unknown> {
  return {
    id,
    kind: 'observation',
    reference: 'obs-' + id,
    content_sha256: SHA,
    revision_vector: [{ id: RID1, kind: 'mesh', revision: 1, generation: 0 }],
    rule_version: 'rules-v1',
    coverage: 'complete',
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

function readEvents(home: string): TaskEvent[] {
  const events: TaskEvent[] = []
  for (const file of dbFiles(home)) {
    const store = openLedgerStore(file)
    try {
      events.push(...store.read())
    } finally {
      store.close()
    }
  }
  return events
}

function parametersOf(tool: ToolDefinition): Record<string, unknown> {
  return asRecord(tool.parameters as unknown as JsonSchemaNode)
}

function opEnumOf(tool: ToolDefinition): string[] {
  return asRecord(asRecord(parametersOf(tool).properties).op).enum as string[]
}

describe('modeling op surface activation through real plugin.apply', () => {
  it.each(['web', 'desktop'] as const)(
    'keeps modeling hidden and creates no ledger for off, partial, wrong-version and other-profile plans (%s)',
    async (profile) => {
      const other: Profile = profile === 'web' ? 'desktop' : 'web'
      const plans: Array<string | undefined> = [
        undefined,
        'not-json',
        rolloutEnv(profile, ['4.1', '4.2']),
        rolloutEnv(profile, ['4.1', '4.2', '3.6']),
        rolloutEnv(profile, ['4.2', '3.6', '3.7']),
        rolloutEnv(profile, ENABLE, '0.4.0-alpha.3'),
        rolloutEnv(profile, ENABLE, '0.4.0-alpha.20'),
        rolloutEnv(profile, [...ENABLE, '3.1'], ALPHA2),
        rolloutEnv(other, ENABLE, ALPHA2),
      ]
      for (const plan of plans) {
        const home = isolatedHome()
        configureProfileEnv(home, profile, plan)
        const hostProfile = resolveHostProfile({
          profileContext: { name: profile },
          env: process.env,
        })
        expect(hostProfile.profileMode, JSON.stringify(plan)).toBe(true)
        expect(hostProfile.home, JSON.stringify(plan)).toBe(path.resolve(home))
        const fixture = await createHostFixture(profile, home)
        try {
          expect(fixture.toolNames()).toEqual([...SIX_TOOLS])
          const tool = fixture.opTool()
          const properties = asRecord(parametersOf(tool).properties)
          expect(properties.modeling, JSON.stringify(plan)).toBeUndefined()
          const enumOps = opEnumOf(tool)
          expect(enumOps, JSON.stringify(plan)).toEqual(BASE_OP_ENUM)
          for (const op of EXPECTED_HOST_OPS) expect(enumOps).not.toContain(op)
          expect(validateJsonSchemaValue(tool.output.schema, { text: 'legacy' })).toEqual([])
          expect(validateJsonSchemaValue(tool.output.schema, PLAN_RECEIPT_SAMPLE)).toEqual([])
          const rootAgent = fixture.registerRoot('root-1')
          const help = valueOf(await fixture.call({ action: 'help' }, rootAgent))
          expect(help).toEqual({ text: opHelp() })
          expect(existsSync(path.join(home, 'modeling')), JSON.stringify(plan)).toBe(false)
          expect(dbFiles(home), JSON.stringify(plan)).toEqual([])
          expect(existsSync(path.join(home, LOCK_FILE))).toBe(true)
        } finally {
          await fixture.dispose()
        }
        expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)
      }
    },
  )

  it.each(['web', 'desktop'] as const)(
    'adds exactly the eight H ledger actions and runs the gated ledger flow via real plugin.apply and SDK (%s)',
    async (profile) => {
      const home = isolatedHome()
      configureProfileEnv(home, profile, rolloutEnv(profile, ENABLE, ALPHA2))
      const hostProfile = resolveHostProfile({
        profileContext: { name: profile },
        env: process.env,
      })
      expect(hostProfile.profileMode).toBe(true)
      expect(hostProfile.home).toBe(path.resolve(home))
      const fixture = await createHostFixture(profile, home)
      try {
        expect(fixture.toolNames()).toEqual([...SIX_TOOLS])
        const tool = fixture.opTool()
        const properties = asRecord(parametersOf(tool).properties)
        const enumOps = opEnumOf(tool)
        expect(EXPECTED_HOST_OPS).toHaveLength(8)
        expect(enumOps.slice(0, BASE_OP_ENUM.length)).toEqual(BASE_OP_ENUM)
        expect(enumOps.slice(BASE_OP_ENUM.length)).toEqual([...EXPECTED_HOST_OPS])
        expect(enumOps.filter((op) => op.startsWith('modeling_'))).toEqual([...EXPECTED_HOST_OPS])
        expect(enumOps).not.toContain('modeling_observe')
        expect(properties.modeling).toBeDefined()
        expect(validateJsonSchemaValue(tool.output.schema, { text: 'legacy' })).toEqual([])
        expect(validateJsonSchemaValue(tool.output.schema, PLAN_RECEIPT_SAMPLE)).toEqual([])
        expect(existsSync(path.join(home, LOCK_FILE))).toBe(true)
        expect(existsSync(path.join(home, 'modeling'))).toBe(false)
        expect(dbFiles(home)).toEqual([])

        const rootAgent = fixture.registerRoot('root-1')
        const subAgent = fixture.registerChild('sub-1', 'root-1')
        fixture.startSub('sub-1', 'root-1', 'run-1')

        const help = valueOf(await fixture.call({ action: 'help' }, rootAgent))
        expect(help).toEqual({ text: opHelp() })

        const created = valueOf(
          await fixture.call(
            { op: 'modeling_task_create', modeling: { requirements: requirements() } },
            rootAgent,
          ),
        )
        expect(validateJsonSchemaValue(tool.output.schema, created)).toEqual([])
        const createdDomain = expectOk(created, 'modeling_task_create')
        const rootTaskId = String(asRecord(createdDomain.task).id)
        expect(rootTaskId).toMatch(/^[0-9a-f-]{36}$/)
        const ledgerDir = path.join(home, 'modeling', 'tasks')
        const files = dbFiles(home)
        expect(files).toHaveLength(1)
        expect(path.dirname(files[0])).toBe(ledgerDir)
        expect(path.basename(files[0])).toMatch(/^ledger-[0-9a-f]{64}\.db$/)
        expect(path.basename(files[0])).not.toContain(rootTaskId)
        expect(readEvents(home)[0]).toMatchObject({
          type: 'task/created',
          taskId: rootTaskId,
          actor: { id: 'root-1', role: 'main' },
        })

        const read = valueOf(
          await fixture.call(
            { op: 'modeling_task_read', modeling: { task_id: rootTaskId } },
            rootAgent,
          ),
        )
        expectOk(read, 'modeling_task_read')
        expect(asRecord(asRecord(read.domain).task).id).toBe(rootTaskId)

        const beforeEvidence = readEvents(home)
        const evidence = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_evidence',
              modeling: {
                task_id: rootTaskId,
                acceptance_version: 1,
                evidence: evidenceInput('ev-no-provider'),
              },
            },
            rootAgent,
          ),
        )
        expectFailure(evidence, 'modeling_task_evidence', 'modeling_evidence_missing')
        const complete = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_complete',
              modeling: {
                task_id: rootTaskId,
                acceptance_version: 1,
                evidence_ids: ['ev-no-provider'],
              },
            },
            rootAgent,
          ),
        )
        expectFailure(complete, 'modeling_task_complete', 'modeling_evidence_missing')
        expect(readEvents(home)).toEqual(beforeEvidence)

        const child = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_create',
              modeling: {
                requirements: requirements({ goal: '子任务' }),
                parent_id: rootTaskId,
              },
            },
            rootAgent,
          ),
        )
        expectOk(child, 'modeling_task_create')
        const childId = String(asRecord(asRecord(child.domain).task).id)
        expect(childId).not.toBe(rootTaskId)
        const assigned = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_assign',
              modeling: { task_id: childId, acceptance_version: 1, assignee: 'sub-1' },
            },
            rootAgent,
          ),
        )
        expectOk(assigned, 'modeling_task_assign')
        const progress = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_progress',
              modeling: {
                task_id: childId,
                acceptance_version: 1,
                state: 'in_progress',
                note: '子代理推进',
              },
            },
            subAgent,
          ),
        )
        expectOk(progress, 'modeling_task_progress')
        expect(asRecord(asRecord(asRecord(progress.domain).task).progress)).toMatchObject({
          note: '子代理推进',
          actor: { id: 'sub-1', role: 'sub' },
        })

        const beforeDenied = readEvents(home)
        const denied = valueOf(
          await fixture.call(
            { op: 'modeling_task_read', modeling: { task_id: rootTaskId } },
            subAgent,
          ),
        )
        expectFailure(denied, 'modeling_task_read', 'scope_forbidden')
        const afterDenied = readEvents(home)
        expect(afterDenied).toHaveLength(beforeDenied.length + 1)
        expect(afterDenied.slice(0, -1)).toEqual(beforeDenied)
        expect(afterDenied[afterDenied.length - 1]).toMatchObject({
          type: 'attempt/rejected',
          taskId: rootTaskId,
          attempted: 'read',
          actor: { id: 'sub-1', role: 'sub' },
        })
        const deniedAssign = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_assign',
              modeling: { task_id: childId, acceptance_version: 1, assignee: 'sub-1' },
            },
            subAgent,
          ),
        )
        expectFailure(deniedAssign, 'modeling_task_assign', 'scope_forbidden')
        const ghost = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_assign',
              modeling: { task_id: childId, acceptance_version: 1, assignee: 'ghost-agent' },
            },
            rootAgent,
          ),
        )
        expectFailure(ghost, 'modeling_task_assign', 'scope_forbidden')
        expect(readEvents(home).filter((event) => event.type === 'progress/reported')).toHaveLength(
          1,
        )
      } finally {
        await fixture.dispose()
      }
      expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)
      expect(dbFiles(home)).toHaveLength(1)
    },
  )

  it('isolates web and desktop profile ledgers and rejects cross-profile access without writes', async () => {
    const webHome = isolatedHome()
    const desktopHome = isolatedHome()
    const both = JSON.stringify({
      web: { version: ALPHA2, enable: [...ENABLE] },
      desktop: { version: ALPHA2, enable: [...ENABLE] },
    })
    configureProfileEnv(webHome, 'web', both)
    const web = await createHostFixture('web', webHome)
    try {
      const webRoot = web.registerRoot('root-1')
      const webCreated = valueOf(
        await web.call(
          {
            op: 'modeling_task_create',
            modeling: { requirements: requirements({ goal: 'web 根任务' }) },
          },
          webRoot,
        ),
      )
      expectOk(webCreated, 'modeling_task_create')
      const webTaskId = String(asRecord(asRecord(webCreated.domain).task).id)

      configureProfileEnv(desktopHome, 'desktop', both)
      const desktop = await createHostFixture('desktop', desktopHome)
      try {
        const desktopRoot = desktop.registerRoot('root-1')
        const desktopCreated = valueOf(
          await desktop.call(
            {
              op: 'modeling_task_create',
              modeling: { requirements: requirements({ goal: 'desktop 根任务' }) },
            },
            desktopRoot,
          ),
        )
        expectOk(desktopCreated, 'modeling_task_create')
        const desktopTaskId = String(asRecord(asRecord(desktopCreated.domain).task).id)
        expect(desktopTaskId).not.toBe(webTaskId)
        expect(dbFiles(webHome)).toHaveLength(1)
        expect(dbFiles(desktopHome)).toHaveLength(1)
        expect(readEvents(webHome).some((event) => event.taskId === desktopTaskId)).toBe(false)
        expect(readEvents(desktopHome).some((event) => event.taskId === webTaskId)).toBe(false)
        const cross = valueOf(
          await desktop.call(
            { op: 'modeling_task_read', modeling: { task_id: webTaskId } },
            desktopRoot,
          ),
        )
        expectFailure(cross, 'modeling_task_read', 'modeling_task_missing')

        const beforeSwitch = readEvents(webHome)
        ;(web.root as unknown as HostContext).profileContext!.name = 'desktop'
        const switched = valueOf(
          await web.call({ op: 'modeling_task_read', modeling: { task_id: webTaskId } }, webRoot),
        )
        expectFailure(switched, 'modeling_task_read', 'scope_forbidden')
        ;(web.root as unknown as HostContext).profileContext!.name = 'web'
        expect(readEvents(webHome)).toEqual(beforeSwitch)
      } finally {
        await desktop.dispose()
      }
    } finally {
      await web.dispose()
    }
  })

  it.each(['web', 'desktop'] as const)(
    'stops modeling calls when the switch turns off and removes tools, bridge and lock on dispose (%s)',
    async (profile) => {
      const home = isolatedHome()
      configureProfileEnv(home, profile, rolloutEnv(profile, ENABLE, ALPHA2))
      const fixture = await createHostFixture(profile, home)
      try {
        const rootAgent = fixture.registerRoot('root-1')
        const created = valueOf(
          await fixture.call(
            { op: 'modeling_task_create', modeling: { requirements: requirements() } },
            rootAgent,
          ),
        )
        expectOk(created, 'modeling_task_create')
        const taskId = String(asRecord(asRecord(created.domain).task).id)
        const beforeOff = readEvents(home)
        for (const offPlan of [undefined, rolloutEnv(profile, ['4.1', '4.2'], ALPHA2)]) {
          if (offPlan === undefined) delete process.env[KEY]
          else process.env[KEY] = offPlan
          const off = valueOf(
            await fixture.call(
              {
                op: 'modeling_task_progress',
                modeling: {
                  task_id: taskId,
                  acceptance_version: 1,
                  state: 'in_progress',
                  note: '关闭后',
                },
              },
              rootAgent,
            ),
          )
          expectFailure(off, 'modeling_task_progress', 'unsupported')
          expect(readEvents(home)).toEqual(beforeOff)
        }
        process.env[KEY] = rolloutEnv(profile, ENABLE, ALPHA2)
        const back = valueOf(
          await fixture.call(
            {
              op: 'modeling_task_progress',
              modeling: {
                task_id: taskId,
                acceptance_version: 1,
                state: 'in_progress',
                note: '重新开启',
              },
            },
            rootAgent,
          ),
        )
        expectOk(back, 'modeling_task_progress')
        const beforeDispose = readEvents(home)
        expect(existsSync(path.join(home, LOCK_FILE))).toBe(true)
        await fixture.disposePlugin()
        expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)
        expect(fixture.root.tools.get('blender_op')).toBeUndefined()
        const afterDispose = await fixture.call(
          { op: 'modeling_task_read', modeling: { task_id: taskId } },
          rootAgent,
        )
        expect(afterDispose.isError).toBe(true)
        if (afterDispose.isError) {
          expect(afterDispose.error.info?.code ?? afterDispose.error.message).toContain(
            'UNKNOWN_TOOL',
          )
        }
        expect(readEvents(home)).toEqual(beforeDispose)
        expect(beforeDispose.filter((event) => event.type === 'progress/reported')).toHaveLength(1)
      } finally {
        await fixture.dispose()
      }
    },
  )

  it.each([
    ['web', 'desktop'],
    ['desktop', 'web'],
  ] as const)(
    'does not activate modeling when hostProfile.profile mismatches ctx.profileContext.name (ctx=%s host=%s)',
    async (contextProfile, hostProfileName) => {
      const home = isolatedHome()
      configureProfileEnv(home, contextProfile, rolloutEnv(contextProfile, ENABLE, ALPHA2))
      process.env.DSH_BLENDER_PROFILE = hostProfileName
      const hostProfile = resolveHostProfile({
        profileContext: { name: contextProfile },
        env: process.env,
      })
      expect(hostProfile.profileMode).toBe(true)
      expect(hostProfile.profile).toBe(hostProfileName)
      expect(hostProfile.profile).not.toBe(contextProfile)
      expect(hostProfile.home).toBe(path.resolve(home))
      const fixture = await createHostFixture(contextProfile, home)
      try {
        expect(fixture.toolNames()).toEqual([...SIX_TOOLS])
        const tool = fixture.opTool()
        const properties = asRecord(parametersOf(tool).properties)
        expect(properties.modeling).toBeUndefined()
        expect(opEnumOf(tool)).toEqual(BASE_OP_ENUM)
        for (const op of EXPECTED_HOST_OPS) expect(opEnumOf(tool)).not.toContain(op)
        const rootAgent = fixture.registerRoot('root-1')
        const help = valueOf(await fixture.call({ action: 'help' }, rootAgent))
        expect(help).toEqual({ text: opHelp() })
        const rejected = await fixture.call(
          { op: 'modeling_task_create', modeling: { requirements: requirements() } },
          rootAgent,
        )
        expect(rejected.isError).toBe(true)
        expect(existsSync(path.join(home, 'modeling'))).toBe(false)
        expect(dbFiles(home)).toEqual([])
        expect(existsSync(path.join(home, LOCK_FILE))).toBe(true)
      } finally {
        await fixture.dispose()
      }
      expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)
    },
  )

  it.each(['web', 'desktop'] as const)(
    'does not activate modeling for an explicit shared DSH_BLENDER_HOME without profileMode (%s)',
    async (profile) => {
      const home = isolatedHome()
      configureProfileEnv(home, profile, rolloutEnv(profile, ENABLE, ALPHA2))
      delete process.env.DSH_BLENDER_PROFILE_HOME
      delete process.env.DSH_BLENDER_PROFILE
      process.env.DSH_BLENDER_HOME = home
      resetDnnHomeCache()
      const hostProfile = resolveHostProfile({
        profileContext: { name: profile },
        env: process.env,
      })
      expect(hostProfile.profileMode).toBe(false)
      expect(hostProfile.source).toBe('env')
      expect(hostProfile.profile).toBeNull()
      expect(hostProfile.home).toBe(path.resolve(home))
      const fixture = await createHostFixture(profile, home)
      try {
        expect(fixture.toolNames()).toEqual([...SIX_TOOLS])
        const tool = fixture.opTool()
        const properties = asRecord(parametersOf(tool).properties)
        expect(properties.modeling).toBeUndefined()
        expect(opEnumOf(tool)).toEqual(BASE_OP_ENUM)
        for (const op of EXPECTED_HOST_OPS) expect(opEnumOf(tool)).not.toContain(op)
        const rootAgent = fixture.registerRoot('root-1')
        const help = valueOf(await fixture.call({ action: 'help' }, rootAgent))
        expect(help).toEqual({ text: opHelp() })
        const rejected = await fixture.call(
          { op: 'modeling_task_create', modeling: { requirements: requirements() } },
          rootAgent,
        )
        expect(rejected.isError).toBe(true)
        expect(existsSync(path.join(home, 'modeling'))).toBe(false)
        expect(dbFiles(home)).toEqual([])
        expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)
      } finally {
        await fixture.dispose()
      }
    },
  )

  it('does not activate modeling actions or create a ledger when the profile home layout is unwritable', async () => {
    const base = isolatedHome()
    const home = path.join(base, 'p')
    mkdirSync(home, { recursive: true })
    writeFileSync(path.join(home, 'logs'), 'not a directory')
    configureProfileEnv(home, 'web', rolloutEnv('web', ENABLE, ALPHA2))
    const hostProfile = resolveHostProfile({
      profileContext: { name: 'web' },
      env: process.env,
    })
    expect(hostProfile.profileMode).toBe(true)
    expect(hostProfile.home).toBe(path.resolve(home))
    const fixture = await createHostFixture('web', home)
    try {
      expect(fixture.toolNames()).toEqual([...SIX_TOOLS])
      const tool = fixture.opTool()
      const properties = asRecord(parametersOf(tool).properties)
      expect(properties.modeling).toBeUndefined()
      expect(opEnumOf(tool)).toEqual(BASE_OP_ENUM)
      const rootAgent = fixture.registerRoot('root-1')
      const help = valueOf(await fixture.call({ action: 'help' }, rootAgent))
      expect(help).toEqual({ text: opHelp() })
      expect(existsSync(path.join(home, 'modeling'))).toBe(false)
      expect(dbFiles(home)).toEqual([])
      expect(existsSync(path.join(home, LOCK_FILE))).toBe(true)
    } finally {
      await fixture.dispose()
    }
    expect(existsSync(path.join(home, LOCK_FILE))).toBe(false)
  })
})
