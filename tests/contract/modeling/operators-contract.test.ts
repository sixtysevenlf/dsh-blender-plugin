import { describe, expect, it, vi } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { PLUGIN_VERSION, T } from '../../../src/constants.js'
import type { GatewayBinding } from '../../../src/host/gateway-binding.js'
import { createOperatorAdapter } from '../../../src/modeling/operators/adapters.js'
import { createOperatorInvoker } from '../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../src/modeling/operators/registry.js'
import type {
  OperatorContext,
  OperatorDomainResult,
} from '../../../src/modeling/operators/types.js'
import { operatorSelectors } from '../../../src/modeling/rollout.js'
import { TOOL_ACTION_SETS, TOOL_NAMES } from '../../../src/tools/action-sets.js'
import { registerOp, type ModelingOpBinding } from '../../../src/tools/op/index.js'
import { DESCRIPTION } from '../../../src/tools/op/schema.js'
import {
  PLAN_HOST_LOCAL_OPS,
  PLAN_SESSION_FREE_OPS,
} from '../../../shared/protocol/op-policy.generated.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  TOOL_PARAM_SCHEMAS,
} from '../../../shared/protocol/tool-surface.generated.js'
import {
  isPureComputeReadOp,
  issueKernelRouteEvidence,
  legalModelingOps,
} from '../../../src/contracts/modeling-op.js'
import { createFakeContext } from '../../helpers/fake-context.js'

type Profile = 'web' | 'desktop'
type JsonRecord = Record<string, unknown>

interface ToolView {
  name: string
  description: string
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
  isConcurrencySafe?: (args?: unknown) => boolean
  timeoutMs?: number
  presentCall?: (args: unknown) => unknown
  presentResult?: (args: unknown, result: unknown) => unknown
}

function toolView(tool: unknown): ToolView {
  return tool as ToolView
}

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('expected object')
  return value as JsonRecord
}

function violations(schema: unknown, value: unknown): string[] {
  return validateJsonSchemaValue(schema as JsonSchemaNode, value)
}

const ALPHA2 = '0.4.0-alpha.2'
const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const TASK_TARGET = { task_id: 'task-1', acceptance_version: 1 }
const MAIN: OperatorContext = { caller: { id: 'agent-main', role: 'main' } }
const ID1 = '11111111-2222-4333-8444-555555555555'
const SHA = 'a'.repeat(64)
const H_OPS = ['modeling_task_read', 'modeling_task_create'] as const

function envFor(profile: Profile, enable: readonly string[]): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable } }) }
}

function requirements(): JsonRecord {
  return {
    goal: 'g',
    constraints: 'c',
    delivery: 'd',
    acceptance: 'a',
    parameters: 'p',
    budgets: [{ kind: 'hard', metric: 'm', unit: 'u', scope: 's', limit: 1, source: 'user' }],
  }
}

const readDomain: OperatorDomainResult = {
  ok: true,
  complete: true,
  targets: [TASK_TARGET],
  observations: [
    {
      target: { id: ID1, kind: 'object', revision: 3, generation: 0 },
      view: 'evaluated',
      revisions: { [ID1]: 3 },
      digest: SHA,
      coverage: 'complete',
      data: { raw: 'PRIVATE_OBSERVATION_DATA' },
    },
  ],
  artifacts: [{ id: 'art-1', kind: 'receipt', reference: 'ref-1' }],
  private_blob: {
    secret: 'sk-live-secret-1234567890',
    raw_scene: 'PRIVATE_RAW_SCENE',
    big: Array.from({ length: 120 }, (_, index) => 'BIG_' + String(index)),
  },
  task: { note: 'PRIVATE_TASK_NOTE' },
}

const writeDomain: OperatorDomainResult = {
  ok: true,
  committed: true,
  targets: [TASK_TARGET],
  affected: [TASK_TARGET],
}

function gatewayWith(ensureReady: () => Promise<unknown>) {
  const spy = vi.fn(ensureReady)
  const binding = {
    ensureReady: spy,
    endpoint: () => ({ port: 0 }),
  } as unknown as GatewayBinding
  return { binding, ensureReady: spy }
}

const readyGateway = () => gatewayWith(async () => ({ ok: true }))
const failingGateway = () =>
  gatewayWith(async () => ({
    ok: false,
    failure: { code: 'gateway_unreachable', root_cause: 'gateway down', fix: 'start gateway' },
  }))

function buildLegacy(gateway = readyGateway()) {
  const fake = createFakeContext()
  registerOp(fake.ctx, gateway.binding)
  return { fake, gateway, tool: toolView(fake.tools[0]) }
}

function buildRegistered(
  profile: Profile = 'web',
  env: NodeJS.ProcessEnv = envFor(profile, ['4.1', '4.2']),
  gateway = readyGateway(),
) {
  const selectors = operatorSelectors(profile, env)
  const registry = createOperatorRegistry()
  const readHandler = vi.fn(async () => readDomain)
  const writeHandler = vi.fn(async () => writeDomain)
  const pHandler = vi.fn(async () => ({ ok: true, complete: true, targets: [] }))
  registry.register('modeling_task_read', readHandler)
  registry.register('modeling_task_create', writeHandler)
  registry.register('modeling_observe', pHandler)
  const invoker = createOperatorInvoker(registry)
  const invokeCalls: Array<{ op: string; input: unknown; exec: unknown }> = []
  const adapter = createOperatorAdapter(selectors, registry, (op, input, exec) => {
    invokeCalls.push({ op, input, exec })
    return invoker.invoke(op, input, MAIN)
  })
  const fake = createFakeContext()
  registerOp(fake.ctx, gateway.binding, adapter)
  return {
    env,
    selectors,
    registry,
    invoker,
    adapter,
    fake,
    gateway,
    tool: toolView(fake.tools[0]),
    invokeCalls,
    readHandler,
    writeHandler,
    pHandler,
  }
}

describe('blender_op modeling surface contract', () => {
  it('keeps the generated six-tool catalog, legacy op surface and vision policy untouched', () => {
    expect([...TOOL_NAMES].sort()).toEqual([
      'blender_inspect',
      'blender_op',
      'blender_py',
      'blender_run',
      'blender_see',
      'blender_session',
    ])
    expect(TOOL_ACTION_SETS.blender_op).toEqual(['plan', 'loop', 'opt', 'preset', 'help'])
    expect(JSON.stringify(TOOL_PARAM_SCHEMAS.blender_op)).not.toContain('modeling_')
    expect([...PLAN_HOST_LOCAL_OPS]).toEqual([
      'vision_status',
      'vision_analyze',
      'vision_compare',
      'vision_detect',
      'vision_track',
      'vision_pass',
      'vision_selftest',
      'vision_help',
      'vision_infer',
    ])
    expect(
      [...PLAN_HOST_LOCAL_OPS, ...PLAN_SESSION_FREE_OPS].some((op) => op.startsWith('modeling_')),
    ).toBe(false)
    expect(MODELING_ACTION_ENUM.some((op) => op.startsWith('vision_'))).toBe(false)
    expect(MODELING_ACTION_ENUM.filter((op) => (H_OPS as readonly string[]).includes(op))).toEqual([
      ...H_OPS,
    ])
  })

  it.each(['web', 'desktop'] as const)(
    'keeps the legacy tool and old action results unchanged when the opt-in is off or the legal intersection is empty (%s)',
    async (profile) => {
      const old = buildLegacy(failingGateway())
      const offAdapter = createOperatorAdapter(
        operatorSelectors(profile, {}),
        createOperatorRegistry(),
        vi.fn(async () => {
          throw new Error('not invoked')
        }),
      )
      expect(offAdapter).toBeUndefined()
      const offGateway = failingGateway()
      const offFake = createFakeContext()
      registerOp(offFake.ctx, offGateway.binding, offAdapter)
      const offTool = toolView(offFake.tools[0])
      expect(offTool.name).toBe('blender_op')
      expect(offTool.description).toBe(old.tool.description)
      expect(offTool.parameters).toEqual(old.tool.parameters)
      expect(offTool.output.schema).toEqual(old.tool.output.schema)
      expect(offTool.timeoutMs).toBe(old.tool.timeoutMs)

      for (const ops of [[], ['modeling_observe'], ['modeling_unknown', 'not_an_op']]) {
        const binding: ModelingOpBinding = {
          ops,
          invoke: vi.fn(async () => ({ ok: true })),
          render: vi.fn(() => []),
        }
        const fake = createFakeContext()
        registerOp(fake.ctx, failingGateway().binding, binding)
        const tool = toolView(fake.tools[0])
        expect(tool.description, JSON.stringify(ops)).toBe(old.tool.description)
        expect(tool.parameters, JSON.stringify(ops)).toEqual(old.tool.parameters)
        expect(tool.output.schema, JSON.stringify(ops)).toEqual(old.tool.output.schema)
        expect(binding.invoke).not.toHaveBeenCalled()
      }

      for (const args of [
        { action: 'help' },
        { action: 'loop', op: 'audit_mesh' },
        { action: 'plan', op: 'catalog', args: { family: 'audit' } },
      ]) {
        old.gateway.ensureReady.mockClear()
        offGateway.ensureReady.mockClear()
        const oldResult = await old.tool.execute(args, {})
        const offResult = await offTool.execute(args, {})
        expect(offResult, JSON.stringify(args)).toEqual(oldResult)
        expect(offGateway.ensureReady.mock.calls.length, JSON.stringify(args)).toBe(
          old.gateway.ensureReady.mock.calls.length,
        )
        expect(violations(old.tool.output.schema, oldResult)).toEqual([])
      }
    },
  )

  it.each(['web', 'desktop'] as const)(
    'keeps old legitimate calls and error codes unchanged while modeling is enabled (%s)',
    async (profile) => {
      const legacy = buildLegacy(failingGateway())
      const on = buildRegistered(profile, envFor(profile, ['4.1', '4.2']), failingGateway())
      for (const args of [
        { action: 'help' },
        { action: 'loop', op: 'audit_mesh' },
        { action: 'plan', op: 'catalog', args: { family: 'audit' } },
      ]) {
        legacy.gateway.ensureReady.mockClear()
        on.gateway.ensureReady.mockClear()
        const oldResult = await legacy.tool.execute(args, {})
        const newResult = await on.tool.execute(args, {})
        expect(newResult, JSON.stringify(args)).toEqual(oldResult)
        expect(on.gateway.ensureReady.mock.calls.length, JSON.stringify(args)).toBe(
          legacy.gateway.ensureReady.mock.calls.length,
        )
        expect(violations(on.tool.output.schema, newResult)).toEqual([])
      }
      expect(on.invokeCalls).toHaveLength(0)
      expect(on.readHandler).not.toHaveBeenCalled()
      expect(on.writeHandler).not.toHaveBeenCalled()
    },
  )

  it.each(['web', 'desktop'] as const)(
    'routes enabled modeling actions before ensureGateway and preserves description, timeout, safety and call context (%s)',
    async (profile) => {
      const on = buildRegistered(profile)
      const tool = on.tool
      expect(on.fake.tools).toHaveLength(1)
      expect(tool.name).toBe('blender_op')
      expect(tool.description).toBe('[v' + PLUGIN_VERSION + '] ' + DESCRIPTION)
      expect(tool.timeoutMs).toBe(T.opt)
      expect(
        tool.isConcurrencySafe?.({ op: 'modeling_task_read', modeling: { task_id: 'task-1' } }),
      ).toBe(false)
      expect(tool.presentCall).toBeTypeOf('function')
      expect(tool.presentResult).toBeTypeOf('function')

      const props = asRecord(asRecord(tool.parameters).properties)
      const opEnum = asRecord(props.op).enum as string[]
      expect(opEnum).toContain('modeling_task_read')
      expect(opEnum).toContain('modeling_task_create')
      expect(opEnum).not.toContain('modeling_observe')
      expect(opEnum.filter((name) => name === 'modeling_task_read')).toHaveLength(1)
      expect(props.modeling).toBeDefined()
      expect(JSON.stringify(props.modeling)).not.toContain('modeling_observe')

      const exec = {
        signal: new AbortController().signal,
        agent: { id: 'agent-main' },
        callId: 'call-1',
      }
      const readArgs = { op: 'modeling_task_read', modeling: { task_id: 'task-1' } }
      const read = asRecord(await tool.execute(readArgs, exec))
      expect(on.gateway.ensureReady).not.toHaveBeenCalled()
      expect(on.readHandler).toHaveBeenCalledTimes(1)
      expect(on.invokeCalls).toHaveLength(1)
      expect(on.invokeCalls[0].op).toBe('modeling_task_read')
      expect(on.invokeCalls[0].input).toEqual({ task_id: 'task-1' })
      expect(on.invokeCalls[0].exec).toBe(exec)
      expect(read.version).toBe(1)
      expect(read.ok).toBe(true)
      expect(read.op).toBe('modeling_task_read')
      expect(read.failure).toBeNull()
      expect(read.targets).toEqual([TASK_TARGET])
      expect(typeof read.domain).toBe('object')
      expect(read.domain).toEqual(readDomain)
      expect(violations(tool.output.schema, read)).toEqual([])

      const rendered = JSON.stringify(tool.output.render(readArgs, read))
      expect(rendered).toContain('modeling_task_read')
      expect(rendered).toContain('task-1')
      for (const secret of [
        'sk-live-secret-1234567890',
        'PRIVATE_RAW_SCENE',
        'PRIVATE_OBSERVATION_DATA',
        'PRIVATE_TASK_NOTE',
      ]) {
        expect(rendered).not.toContain(secret)
      }

      const createArgs = {
        action: 'plan',
        op: 'modeling_task_create',
        modeling: { requirements: requirements() },
      }
      const write = asRecord(await tool.execute(createArgs, exec))
      expect(on.gateway.ensureReady).not.toHaveBeenCalled()
      expect(on.writeHandler).toHaveBeenCalledTimes(1)
      expect(write.ok).toBe(true)
      expect(write.op).toBe('modeling_task_create')
      expect(write.domain).toEqual(writeDomain)
      expect(violations(tool.output.schema, write)).toEqual([])
    },
  )

  it('fails closed for missing modeling, mixed legacy args, forged identity, wrong action and extra keys without writes or gateway calls', async () => {
    const on = buildRegistered('web')
    const exec = { callId: 'call-1' }
    const cases: Array<[string, JsonRecord]> = [
      ['missing modeling', { op: 'modeling_task_read' }],
      ['legacy args string', { op: 'modeling_task_read', args: '{"task_id":"task-1"}' }],
      [
        'legacy args object mixed',
        {
          action: 'plan',
          op: 'modeling_task_read',
          modeling: { task_id: 'task-1' },
          args: { task_id: 'task-1' },
        },
      ],
      [
        'legacy args string mixed',
        {
          action: 'plan',
          op: 'modeling_task_read',
          modeling: { task_id: 'task-1' },
          args: '{"task_id":"task-1"}',
        },
      ],
      [
        'forged session_id',
        { op: 'modeling_task_read', modeling: { task_id: 'task-1' }, session_id: 'forged' },
      ],
      [
        'forged agentId',
        { op: 'modeling_task_read', modeling: { task_id: 'task-1' }, agentId: 'forged' },
      ],
      [
        'unknown extra key',
        { op: 'modeling_task_read', modeling: { task_id: 'task-1' }, dry_run: true },
      ],
      [
        'wrong action loop',
        { action: 'loop', op: 'modeling_task_read', modeling: { task_id: 'task-1' } },
      ],
      [
        'wrong action opt',
        { action: 'opt', op: 'modeling_task_read', modeling: { task_id: 'task-1' } },
      ],
      [
        'wrong action help',
        { action: 'help', op: 'modeling_task_read', modeling: { task_id: 'task-1' } },
      ],
      [
        'write with forged key',
        {
          op: 'modeling_task_create',
          modeling: { requirements: requirements() },
          session_id: 'forged',
        },
      ],
      [
        'write with wrong action',
        {
          action: 'loop',
          op: 'modeling_task_create',
          modeling: { requirements: requirements() },
        },
      ],
    ]
    for (const [name, args] of cases) {
      const result = asRecord(await on.tool.execute(args, exec))
      expect(result.ok, name).toBe(false)
      expect(result.version, name).toBe(1)
      expect(result.op, name).toBe(args.op)
      expect(result.failure, name).toEqual({
        code: 'invalid_params',
        scene_changed: false,
        recovery: 'rejected_before_write',
      })
      expect(result.domain, name).toBeNull()
      expect(violations(on.tool.output.schema, result), name).toEqual([])
    }
    expect(on.gateway.ensureReady).not.toHaveBeenCalled()
    expect(on.readHandler).not.toHaveBeenCalled()
    expect(on.writeHandler).not.toHaveBeenCalled()
    expect(on.invokeCalls).toHaveLength(0)

    const sdkRejected: Array<[string, JsonRecord]> = [
      ['modeling string', { op: 'modeling_task_read', modeling: '{"task_id":"task-1"}' }],
      ['modeling null', { op: 'modeling_task_read', modeling: null }],
      ['modeling array', { op: 'modeling_task_read', modeling: [] }],
      [
        'duplicate op in modeling',
        { op: 'modeling_task_read', modeling: { task_id: 'task-1', op: 'modeling_task_read' } },
      ],
      [
        'modeling extra field',
        { op: 'modeling_task_read', modeling: { task_id: 'task-1', extra: true } },
      ],
      ['modeling wrong type', { op: 'modeling_task_read', modeling: { task_id: 7 } }],
      ['p-class op', { op: 'modeling_observe', modeling: { targets: [], view: 'base' } }],
      ['unknown op', { op: 'not_an_op', modeling: { task_id: 'task-1' } }],
    ]
    for (const [name, args] of sdkRejected) {
      await expect(on.tool.execute(args, exec), name).rejects.toThrow()
    }
    expect(on.readHandler).not.toHaveBeenCalled()
    expect(on.writeHandler).not.toHaveBeenCalled()
    expect(on.pHandler).not.toHaveBeenCalled()
    expect(on.invokeCalls).toHaveLength(0)
  })

  it('rejects old ops mixed with modeling payloads in the legacy envelope and never reaches legacy writes', async () => {
    const on = buildRegistered('web')
    const exec = { callId: 'call-1' }
    const cases: Array<[string, JsonRecord]> = [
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
      [
        'old op without args with modeling',
        { action: 'plan', op: 'catalog', modeling: { task_id: 'task-1' } },
      ],
      ['omitted action old op with modeling', { op: 'catalog', modeling: { task_id: 'task-1' } }],
      [
        'wrong action old op with modeling',
        { action: 'loop', op: 'catalog', modeling: { task_id: 'task-1' } },
      ],
    ]
    for (const [name, args] of cases) {
      const result = asRecord(await on.tool.execute(args, exec))
      expect(result.version, name).toBeUndefined()
      expect(asRecord(result.envelope).code, name).toBe('invalid_params')
      expect(result.op, name).toBeUndefined()
      expect(violations(on.tool.output.schema, result), name).toEqual([])
    }
    expect(on.gateway.ensureReady).not.toHaveBeenCalled()
    expect(on.readHandler).not.toHaveBeenCalled()
    expect(on.writeHandler).not.toHaveBeenCalled()
    expect(on.invokeCalls).toHaveLength(0)
  })

  it('rejects dynamically disabled modeling actions without invoking handlers or replaying legacy work', async () => {
    const on = buildRegistered('web')
    const args = { op: 'modeling_task_read', modeling: { task_id: 'task-1' } }
    const first = asRecord(await on.tool.execute(args, {}))
    expect(first.ok).toBe(true)
    expect(on.readHandler).toHaveBeenCalledTimes(1)
    on.env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: [] } })
    const withdrawn = asRecord(await on.tool.execute(args, {}))
    expect(withdrawn.ok).toBe(false)
    expect(withdrawn.failure).toEqual({
      code: 'unsupported',
      scene_changed: false,
      recovery: 'rejected_before_write',
    })
    expect(withdrawn.domain).toBeNull()
    expect(violations(on.tool.output.schema, withdrawn)).toEqual([])
    expect(on.readHandler).toHaveBeenCalledTimes(1)
    expect(on.invokeCalls).toHaveLength(1)
    expect(on.gateway.ensureReady).not.toHaveBeenCalled()
    delete on.env[KEY]
    const removed = asRecord(await on.tool.execute(args, {}))
    expect(removed.ok).toBe(false)
    expect(asRecord(removed.failure).code).toBe('unsupported')
    expect(on.readHandler).toHaveBeenCalledTimes(1)
    expect(on.gateway.ensureReady).not.toHaveBeenCalled()
  })

  it('returns H host-local and registered C pure-compute reads while P remains evidence-only', () => {
    const descriptors = new Map(
      MODELING_ACTION_DESCRIPTORS.map((entry) => [entry.op, entry] as const),
    )
    const hOps = MODELING_ACTION_ENUM.filter((op) => {
      const entry = descriptors.get(op)
      return entry?.owner === 'H' && entry.tier === 'host-local'
    })
    const cOps = MODELING_ACTION_ENUM.filter((op) => {
      const entry = descriptors.get(op)
      return entry?.owner === 'C' && entry.tier === 'pure-compute' && entry.effect === 'read'
    })
    const pOps = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'P')
    expect(hOps).toHaveLength(8)
    expect(cOps).toHaveLength(6)
    expect(pOps).toHaveLength(48)
    expect(legalModelingOps(MODELING_ACTION_ENUM)).toEqual([...hOps, ...cOps])
    expect(legalModelingOps(pOps)).toEqual([])
    expect(legalModelingOps([...cOps].reverse())).toEqual(cOps)
    expect(
      legalModelingOps([...cOps, 'modeling_unknown', cOps[0], 7 as unknown as string]),
    ).toEqual(cOps)
    for (const op of cOps) {
      expect(isPureComputeReadOp(op), op).toBe(true)
      const entry = descriptors.get(op)
      const issued = issueKernelRouteEvidence({
        op,
        route: 'fixture.operators.contract',
        version: 1,
        owner: entry?.owner,
        tier: entry?.tier,
        effect: entry?.effect,
        roles: [...(entry?.roles ?? [])],
        receiptVersion: 1,
      })
      expect(issued, op).toEqual({ ok: false, code: 'not_frozen_kernel' })
    }
    for (const op of [...hOps, ...pOps]) expect(isPureComputeReadOp(op), op).toBe(false)
    expect(Object.keys(TOOL_PARAM_SCHEMAS)).toHaveLength(6)
    expect(Object.keys(TOOL_PARAM_SCHEMAS).some((name) => name.startsWith('modeling_'))).toBe(false)
  })
})
