/**
 * blender_op modeling 参数位置引导测试。
 *
 * 真实 plugin.apply 注册链 + 真实 @deepseek-ai/dsh-tools ToolRegistry
 * （正式 SDK 参数校验、输出 schema 校验与模型可见 content 渲染）。
 * 不启动 Blender、Gateway 或网络服务，只使用隔离的临时 profile home。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  ToolRegistry,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ToolDefinition,
  type ToolExecutionResult,
} from '@deepseek-ai/dsh-tools'
import { resolveGatewayPath } from '../../../../src/constants.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import type { HostContext } from '../../../../src/host/context.js'
import * as plugin from '../../../../src/index.js'
import { freePort } from '../../../helpers/backend.js'
import { pkgPath } from '../../../helpers/pkg.js'

type Profile = 'web' | 'desktop'
type JsonRecord = Record<string, unknown>

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const H_P_ENABLE = ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10'] as const
const GUIDANCE =
  'blender_op 提示：modeling 必须与 op 同级放在顶层参数；若在 args 中，请把 args.modeling 的内容移到顶层 modeling 并保留顶层 op；缺少时按 op 参数 schema 填写顶层 modeling。'
const CANARY = 'PRIVATE_PAYLOAD_CANARY_7f3a'
const CANARY_PATH = 'C:\\Users\\Jane Doe\\secret.blend'
const CANARY_SESSION = 'user-gui:canary-session-9e21'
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
let callSeq = 0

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

function rolloutEnv(profile: Profile, enable: readonly string[]): string {
  return JSON.stringify({ [profile]: { version: ALPHA2, enable: [...enable] } })
}

function configureEnv(home: string, profile: Profile, rollout: string | undefined): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = profile
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  process.env.DSH_HOST_ID = 'host-guidance'
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  resetDnnHomeCache()
}

function provide(root: Context, name: string, value: unknown): void {
  ;(root as unknown as { provide(name: string, value: unknown): unknown }).provide(name, value)
}

async function createHost(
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
  provide(root, 'systemPrompt', { tools() {}, section() {} })
  provide(root, 'agents', { get: (id: string) => (id === 'root' ? agent : undefined) })
  provide(root, 'subagents', { rootOf: (item: FixtureAgent) => item, getProvider: () => undefined })
  ;(root as unknown as HostContext).profileContext = { name: profile }
  const toolsFiber = root.plugin(ToolRegistry as never, { mode: 'native' } as never)
  await toolsFiber
  const port = await freePort()
  const pluginFiber = root.plugin(
    {
      name: 'dsh-blender-plugin-modeling-args-guidance-fixture',
      inject: plugin.inject,
      apply(ctx: unknown) {
        plugin.apply(ctx as HostContext, { autoStart: false, tui: false, port })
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

function successValue(result: ToolExecutionResult): JsonRecord {
  if (result.isError) throw new Error('unexpected SDK error: ' + result.error.message)
  return asRecord(result.value)
}

function visibleText(result: ToolExecutionResult): string {
  return result.content
    .map((block) => (block.type === 'text' ? block.text : '[non-text]'))
    .join('\n')
}

function assertClosedFailureReceipt(value: JsonRecord, op: string): void {
  expect(value.version).toBe(1)
  expect(value.ok).toBe(false)
  expect(value.op).toBe(op)
  expect(value.failure).toEqual({
    code: 'invalid_params',
    scene_changed: false,
    recovery: 'rejected_before_write',
  })
  expect(value.domain).toBeNull()
  expect(value.targets).toEqual([])
  expect(value.affected).toEqual([])
  expect(asRecord(value.summary).ok).toBe(false)
  expect(Object.hasOwn(value, 'envelope')).toBe(false)
  expect(Object.hasOwn(value, 'text')).toBe(false)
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

describe('blender_op modeling arguments guidance', () => {
  it('renders fixed top-level modeling guidance beside a closed invalid_params receipt', async () => {
    const host = await createHost(rolloutEnv('web', H_P_ENABLE))
    const tool = host.opTool()
    const params = asRecord(tool.parameters) as unknown as JsonSchemaNode
    const outputSchema = asRecord(tool.output).schema
    expect(asRecord(asRecord(tool.parameters).properties).modeling).toBeDefined()
    expect(host.opEnum()).toContain('modeling_task_read')
    expect(host.opEnum()).toContain('modeling_observe')
    const cases: Array<[string, JsonRecord]> = [
      [
        'H nested args.modeling',
        { op: 'modeling_task_read', args: { modeling: { task_id: CANARY, note: CANARY_PATH } } },
      ],
      [
        'P nested args.modeling',
        {
          op: 'modeling_observe',
          args: { modeling: { targets: [CANARY], view: 'base' } },
          session_id: CANARY_SESSION,
        },
      ],
      [
        'H nested string args',
        { op: 'modeling_task_read', args: JSON.stringify({ modeling: { task_id: CANARY } }) },
      ],
      ['H missing modeling', { op: 'modeling_task_read' }],
      ['P missing modeling', { op: 'modeling_observe' }],
      [
        'H args without modeling',
        { op: 'modeling_task_read', args: { task_id: CANARY, path: CANARY_PATH } },
      ],
    ]
    for (const [name, args] of cases) {
      expect(violations(params, args), name).toEqual([])
      const result = await host.call(args)
      expect(result.isError, name).toBe(false)
      const value = successValue(result)
      assertClosedFailureReceipt(value, String(args.op))
      expect(violations(outputSchema, value), name).toEqual([])
      const text = visibleText(result)
      expect(text, name).toContain(GUIDANCE)
      expect(text, name).toContain('与 op 同级')
      expect(text, name).toContain('args.modeling')
      expect(text, name).toContain('保留顶层 op')
      const first = result.content[0]
      expect(first?.type, name).toBe('text')
      if (first?.type === 'text') {
        const projected = asRecord(JSON.parse(first.text))
        expect(projected.version, name).toBe(1)
        expect(projected.ok, name).toBe(false)
        expect(projected.op, name).toBe(args.op)
      }
      const raw = text + '\n' + JSON.stringify(value)
      const rendered = JSON.stringify({ content: result.content, value })
      for (const forbidden of [CANARY, CANARY_PATH, CANARY_SESSION, 'Jane Doe']) {
        expect(rendered, name + ' leaked ' + forbidden).not.toContain(forbidden)
        expect(raw, name + ' leaked ' + forbidden).not.toContain(forbidden)
      }
      expect(raw, name + ' leaked home').not.toContain(host.home)
      expect(raw, name + ' leaked payload').not.toContain(JSON.stringify(args))
      expect(raw, name + ' leaked identity').not.toContain('host-guidance')
    }
    expect(dbFiles(host.home)).toEqual([])
  })

  it('keeps valid top-level modeling paths successful and unguided', async () => {
    const host = await createHost(rolloutEnv('web', H_P_ENABLE))
    const tool = host.opTool()
    const params = asRecord(tool.parameters) as unknown as JsonSchemaNode
    const outputSchema = asRecord(tool.output).schema
    const createArgs = {
      op: 'modeling_task_create',
      modeling: {
        requirements: {
          goal: 'g',
          constraints: 'c',
          delivery: 'd',
          acceptance: 'a',
          parameters: 'p',
          budgets: [],
        },
      },
    }
    expect(violations(params, createArgs)).toEqual([])
    const created = await host.call(createArgs)
    expect(created.isError).toBe(false)
    const createdValue = successValue(created)
    expect(createdValue.version).toBe(1)
    expect(createdValue.ok).toBe(true)
    expect(createdValue.op).toBe('modeling_task_create')
    expect(createdValue.failure).toBeNull()
    expect(violations(outputSchema, createdValue)).toEqual([])
    expect(visibleText(created)).not.toContain(GUIDANCE)
    expect(dbFiles(host.home).length).toBeGreaterThan(0)

    const wrongAction = {
      action: 'loop',
      op: 'modeling_task_read',
      modeling: { task_id: CANARY },
    }
    expect(violations(params, wrongAction)).toEqual([])
    const rejected = await host.call(wrongAction)
    expect(rejected.isError).toBe(false)
    const rejectedValue = successValue(rejected)
    assertClosedFailureReceipt(rejectedValue, 'modeling_task_read')
    expect(violations(outputSchema, rejectedValue)).toEqual([])
    expect(visibleText(rejected)).not.toContain(GUIDANCE)
  })

  it('keeps switch-off, mixed legacy modeling and unknown op on original paths', async () => {
    const off = await createHost(undefined)
    const offTool = off.opTool()
    expect(asRecord(asRecord(offTool.parameters).properties).modeling).toBeUndefined()
    expect(off.opEnum()).not.toContain('modeling_task_read')
    expect(visibleText(await off.call({ action: 'help' }))).toContain('blender_op')
    const offRejected = await off.call({
      op: 'modeling_task_read',
      args: { modeling: { task_id: CANARY } },
    })
    expect(offRejected.isError).toBe(true)
    expect(visibleText(offRejected)).not.toContain(GUIDANCE)
    expect(dbFiles(off.home)).toEqual([])
    await off.dispose()

    const on = await createHost(rolloutEnv('web', H_P_ENABLE))
    const onTool = on.opTool()
    const outputSchema = asRecord(onTool.output).schema
    const mixed = await on.call({
      action: 'plan',
      op: 'catalog',
      args: { family: 'audit' },
      modeling: { task_id: CANARY },
    })
    expect(mixed.isError).toBe(false)
    const mixedValue = successValue(mixed)
    expect(mixedValue.version).toBeUndefined()
    expect(asRecord(mixedValue.envelope).code).toBe('invalid_params')
    expect(String(asRecord(mixedValue.envelope).message)).toContain(
      'modeling 只属于已启用的建模动作',
    )
    expect(violations(outputSchema, mixedValue)).toEqual([])
    expect(visibleText(mixed)).not.toContain(GUIDANCE)
    const unknown = await on.call({ op: 'not_an_op', args: { modeling: { task_id: CANARY } } })
    expect(unknown.isError).toBe(true)
    expect(visibleText(unknown)).not.toContain(GUIDANCE)
    expect(dbFiles(on.home)).toEqual([])
  })
})
