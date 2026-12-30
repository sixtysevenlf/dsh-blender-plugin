import { describe, expect, it, vi } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  TOOL_OUTPUT_SCHEMAS,
  TOOL_PARAM_SCHEMAS,
} from '../../../shared/protocol/tool-surface.generated.js'
import { EXEC_CTX } from '../../../src/contracts/exec-context.js'
import { vModelingOpTool, vTool, type ModelingOpToolSpec } from '../../../src/contracts/tool.js'
import { PLUGIN_VERSION } from '../../../src/constants.js'
import type { HostContext } from '../../../src/host/context.js'
import { installNativeDelegation } from '../../../src/host/native-delegation.js'
import { createOperatorInvoker } from '../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../src/modeling/operators/registry.js'
import type {
  OperatorContext,
  OperatorDomainResult,
  OperatorHandler,
  OperatorReceipt,
  OperatorResourceRef,
} from '../../../src/modeling/operators/types.js'

type JsonRecord = Record<string, unknown>
type Descriptor = (typeof MODELING_ACTION_DESCRIPTORS)[number]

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

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function omit(value: JsonRecord, key: string): JsonRecord {
  const out = { ...value }
  delete out[key]
  return out
}

const descriptors = new Map<string, Descriptor>(
  MODELING_ACTION_DESCRIPTORS.map((entry): [string, Descriptor] => [entry.op, entry]),
)
const H_OPS: string[] = MODELING_ACTION_ENUM.filter((op) => {
  const entry = descriptors.get(op)
  return entry?.owner === 'H' && entry.tier === 'host-local'
})
const P_OPS: string[] = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'P')
const ID1 = '11111111-2222-4333-8444-555555555555'
const SHA = 'a'.repeat(64)
const TASK_TARGET = { task_id: 'task-1', acceptance_version: 1 }

function resource(revision = 3): OperatorResourceRef {
  return { id: ID1, kind: 'object', revision, generation: 0 }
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

const H_SAMPLES: Record<string, JsonRecord> = {
  modeling_task_read: { task_id: 'task-1' },
  modeling_task_create: { requirements: requirements() },
  modeling_task_assign: { task_id: 'task-1', acceptance_version: 1, assignee: 'agent-sub' },
  modeling_task_progress: {
    task_id: 'task-1',
    acceptance_version: 1,
    state: 'in_progress',
    note: 'working',
  },
  modeling_task_evidence: {
    task_id: 'task-1',
    acceptance_version: 1,
    evidence: {
      id: 'ev-1',
      kind: 'observation',
      reference: 'obs-1',
      content_sha256: SHA,
      revision_vector: [resource()],
      rule_version: 'r1',
      coverage: 'complete',
    },
  },
  modeling_task_complete: { task_id: 'task-1', acceptance_version: 1, evidence_ids: ['ev-1'] },
  modeling_task_reopen: { task_id: 'task-1', acceptance_version: 1, reason: 'regress' },
  modeling_task_revise: {
    task_id: 'task-1',
    acceptance_version: 1,
    requirements: requirements(),
    reason: 'change',
    source: 'user request',
  },
}

function wrongValue(schema: JsonRecord): unknown {
  switch (schema.type) {
    case 'string':
      return 123
    case 'number':
      return 'nope'
    case 'integer':
      return 1.5
    case 'boolean':
      return 'true'
    case 'array':
      return {}
    case 'object':
      return 'object'
    default:
      return null
  }
}

function makeSpec(overrides: Partial<ModelingOpToolSpec> = {}) {
  const execute = vi.fn(async (args: Record<string, unknown>, _exec?: unknown) => ({
    text: 'ok',
    args,
  }))
  const render = vi.fn((_args: unknown, _value: unknown) => [{ type: 'text', text: 'rendered' }])
  const spec: ModelingOpToolSpec = {
    description: 'modeling op test tool',
    execute,
    render,
    isConcurrencySafe: () => false,
    timeoutMs: 4242,
    ...overrides,
  }
  return { spec, execute, render }
}

function failureEnvelope(code: string): JsonRecord {
  return {
    text: 'failed',
    envelope: {
      ok: false,
      code,
      error: code,
      hint: 'fix it',
      stage: 'transport',
      http: 503,
      retryable: true,
      message: 'failed',
      next_action: 'retry',
    },
  }
}

function planReceipt(): JsonRecord {
  return {
    text: 'ok',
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
}

describe('vModelingOpTool SDK contract', () => {
  it('returns the original vTool path when no enabled host-local action is registered', async () => {
    const { spec, execute } = makeSpec()
    const old = toolView(vTool('blender_op', spec))
    for (const ops of [[], [P_OPS[0]], ['modeling_observe', 'modeling_unknown', 'not_an_op']]) {
      const tool = toolView(vModelingOpTool(ops, spec))
      expect(tool.name).toBe('blender_op')
      expect(tool.description).toBe('[v' + PLUGIN_VERSION + '] ' + spec.description)
      expect(tool.parameters).toEqual(old.parameters)
      expect(tool.output.schema).toEqual(old.output.schema)
      expect(tool.timeoutMs).toBe(4242)
      expect(asRecord(asRecord(tool.parameters).properties).modeling).toBeUndefined()
      expect(violations(tool.parameters, { action: 'plan', op: 'catalog' })).toEqual([])
      expect(violations(tool.output.schema, planReceipt())).toEqual([])
      expect(violations(tool.output.schema, failureEnvelope('backend_unreachable'))).toEqual([])
      expect(tool.isConcurrencySafe?.({ action: 'plan', op: 'catalog' })).toBe(false)
      await tool.execute({ action: 'plan', op: 'catalog' }, {})
    }
    expect(execute).toHaveBeenCalledTimes(3)
    expect(execute.mock.calls[0][0]).toEqual({ action: 'plan', op: 'catalog' })
  })

  it('appends only enabled registered H host-local ops in generated order without widening', () => {
    const { spec } = makeSpec()
    const snapshot = JSON.stringify({
      params: TOOL_PARAM_SCHEMAS.blender_op,
      output: TOOL_OUTPUT_SCHEMAS.blender_op,
    })
    const old = toolView(vTool('blender_op', spec))
    const oldProperties = asRecord(asRecord(old.parameters).properties)
    const oldEnum = asRecord(oldProperties.op).enum as string[]

    const tool = toolView(
      vModelingOpTool(
        [
          'modeling_task_assign',
          P_OPS[0],
          'modeling_unknown',
          'modeling_task_read',
          'modeling_task_assign',
        ],
        spec,
      ),
    )
    const properties = asRecord(asRecord(tool.parameters).properties)
    expect(asRecord(properties.op).enum).toEqual([
      ...oldEnum,
      'modeling_task_read',
      'modeling_task_assign',
    ])
    expect(omit(asRecord(properties.op), 'enum')).toEqual(omit(asRecord(oldProperties.op), 'enum'))
    expect(properties.args).toEqual(oldProperties.args)
    expect(properties.action).toEqual(oldProperties.action)
    const gatedEnum = asRecord(properties.op).enum as string[]
    expect(gatedEnum.filter((name) => name === 'modeling_task_read')).toHaveLength(1)
    expect(gatedEnum.includes(P_OPS[0])).toBe(false)

    const all = toolView(vModelingOpTool(MODELING_ACTION_ENUM, spec))
    const allEnum = asRecord(asRecord(asRecord(all.parameters).properties).op).enum as string[]
    expect(allEnum).toEqual([...oldEnum, ...H_OPS])
    for (const p of P_OPS) expect(allEnum.includes(p)).toBe(false)
    expect(
      JSON.stringify({
        params: TOOL_PARAM_SCHEMAS.blender_op,
        output: TOOL_OUTPUT_SCHEMAS.blender_op,
      }),
    ).toBe(snapshot)
  })

  it('exposes closed per-action modeling branches for every H host-local action', () => {
    const { spec } = makeSpec()
    const tool = toolView(vModelingOpTool(MODELING_ACTION_ENUM, spec))
    const params = asRecord(tool.parameters)
    const modeling = asRecord(asRecord(params.properties).modeling)
    expect(modeling.required).toBeUndefined()
    expect(modeling.type).toBeUndefined()
    expect(Array.isArray(modeling.oneOf)).toBe(true)
    const branches = (modeling.oneOf as unknown[]).map(asRecord)
    expect(branches.length).toBeGreaterThan(1)
    const shapes = branches.map((branch) => {
      expect(branch.type).toBe('object')
      expect(branch.additionalProperties).toBe(false)
      expect(branch.properties).toBeDefined()
      expect(Object.hasOwn(asRecord(branch.properties), 'op')).toBe(false)
      expect(typeof branch.description).toBe('string')
      return JSON.stringify(omit(branch, 'description'))
    })
    expect(new Set(shapes).size).toBe(branches.length)

    const schemas = MODELING_ACTION_SCHEMAS as unknown as Record<
      string,
      { properties: Record<string, unknown>; required: string[] }
    >
    expect(Object.keys(H_SAMPLES).sort()).toEqual([...H_OPS].sort())
    for (const op of H_OPS) {
      const entry = descriptors.get(op)
      if (!entry) throw new Error('missing descriptor ' + op)
      const branch = branches.find(
        (candidate) =>
          typeof candidate.description === 'string' && candidate.description.includes(op),
      )
      expect(branch, op).toBeDefined()
      expect(String(branch?.description)).toContain(entry.summary)
      expect(
        branches.filter((candidate) => String(candidate.description).includes(op)),
      ).toHaveLength(1)
      const source = schemas[op]
      expect(Object.keys(asRecord(branch?.properties)).sort()).toEqual(
        Object.keys(source.properties).sort(),
      )
      expect([...(branch?.required as string[])].sort()).toEqual([...source.required].sort())

      const sample = H_SAMPLES[op]
      expect(violations(tool.parameters, { op, modeling: sample }), op + ' valid').toEqual([])
      expect(
        violations(tool.parameters, { action: 'plan', op, modeling: sample }),
        op + ' with old action',
      ).toEqual([])
      for (const key of source.required) {
        expect(
          violations(tool.parameters, { op, modeling: omit(sample, key) }).length,
          op + ' missing ' + key,
        ).toBeGreaterThan(0)
      }
      expect(
        violations(tool.parameters, { op, modeling: { ...sample, unexpected: true } }).length,
        op + ' unknown field',
      ).toBeGreaterThan(0)
      for (const [key, propSchema] of Object.entries(source.properties)) {
        const wrong = { ...sample, [key]: wrongValue(asRecord(propSchema)) }
        expect(
          violations(tool.parameters, { op, modeling: wrong }).length,
          op + ' wrong ' + key,
        ).toBeGreaterThan(0)
      }
    }

    const createSample = H_SAMPLES.modeling_task_create
    const reqs = asRecord(createSample.requirements)
    const budget = asRecord((reqs.budgets as unknown[])[0])
    expect(
      violations(tool.parameters, {
        op: 'modeling_task_create',
        modeling: { requirements: { ...reqs, extra: true } },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: 'modeling_task_create',
        modeling: { requirements: { ...reqs, budgets: [{ ...budget, extra: true }] } },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: 'modeling_task_create',
        modeling: { requirements: { ...reqs, budgets: [{ ...budget, limit: '1' }] } },
      }).length,
    ).toBeGreaterThan(0)
    const evidence = asRecord(H_SAMPLES.modeling_task_evidence.evidence)
    expect(
      violations(tool.parameters, {
        op: 'modeling_task_evidence',
        modeling: { ...H_SAMPLES.modeling_task_evidence, evidence: { ...evidence, extra: true } },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: 'modeling_task_progress',
        modeling: { ...H_SAMPLES.modeling_task_progress, state: 'done' },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: 'modeling_observe',
        modeling: { targets: [], view: 'base' },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: 'modeling_task_read',
        modeling: { task_id: 'task-1', op: 'modeling_task_read' },
      }).length,
    ).toBeGreaterThan(0)
  })

  it('keeps a single enabled action closed without an invalid one-branch union', () => {
    const { spec } = makeSpec()
    const tool = toolView(
      vModelingOpTool(['modeling_task_read', 'modeling_task_read', P_OPS[0]], spec),
    )
    const properties = asRecord(asRecord(tool.parameters).properties)
    const modeling = asRecord(properties.modeling)
    expect(modeling.type).toBe('object')
    expect(modeling.additionalProperties).toBe(false)
    expect(modeling.oneOf).toBeUndefined()
    expect(String(modeling.description)).toContain('modeling_task_read')
    expect(String(modeling.description)).toContain(descriptors.get('modeling_task_read')?.summary)
    expect(Object.keys(asRecord(modeling.properties))).toEqual(['task_id'])
    expect(modeling.required).toEqual(['task_id'])
    expect(
      violations(tool.parameters, { op: 'modeling_task_read', modeling: { task_id: 't' } }),
    ).toEqual([])
    expect(
      violations(tool.parameters, {
        op: 'modeling_task_read',
        modeling: { task_id: 't', extra: 1 },
      }).length,
    ).toBeGreaterThan(0)
    const opEnum = asRecord(properties.op).enum as string[]
    expect(opEnum.filter((name) => name === 'modeling_task_read')).toHaveLength(1)
    expect(opEnum.includes(P_OPS[0])).toBe(false)
  })

  it('accepts real success and failure OperatorReceipt v1 values and rejects malformed ones', async () => {
    const { spec } = makeSpec()
    const tool = toolView(vModelingOpTool(MODELING_ACTION_ENUM, spec))
    const schema = tool.output.schema
    const top = asRecord(schema)
    const branches = (top.oneOf as unknown[]).map(asRecord)
    const oldSchema = asRecord(toolView(vTool('blender_op', spec)).output.schema)
    const oldBranches = oldSchema.oneOf as unknown[]
    expect(branches.slice(0, oldBranches.length)).toEqual(oldBranches)
    expect(branches).toHaveLength(oldBranches.length + 2)
    const receiptBranches = branches.slice(oldBranches.length)
    const keys = [
      'version',
      'ok',
      'op',
      'targets',
      'affected',
      'persistence',
      'observations',
      'artifacts',
      'failure',
      'domain',
      'summary',
    ]
    for (const branch of receiptBranches) {
      expect(branch.type).toBe('object')
      expect(branch.additionalProperties).toBe(false)
      expect(Object.keys(asRecord(branch.properties)).sort()).toEqual([...keys].sort())
      expect([...(branch.required as string[])].sort()).toEqual([...keys].sort())
      expect(asRecord(asRecord(branch.properties).op).enum).toEqual(H_OPS)
    }
    expect(
      receiptBranches.map((branch) => asRecord(asRecord(branch.properties).ok).const).sort(),
    ).toEqual([false, true])

    expect(violations(schema, planReceipt())).toEqual([])
    expect(violations(schema, { text: 'plain' })).toEqual([])
    expect(violations(schema, failureEnvelope('backend_unreachable'))).toEqual([])
    expect(violations(schema, { text: 'x', extra: true }).length).toBeGreaterThan(0)

    const readDomain: OperatorDomainResult = {
      ok: true,
      complete: true,
      targets: [TASK_TARGET],
      observations: [
        {
          target: resource(),
          view: 'evaluated',
          revisions: { [ID1]: 3 },
          digest: SHA,
          coverage: 'complete',
          data: { nested: [1, 'x', null] },
        },
      ],
      artifacts: [{ id: 'art-1', kind: 'observation', reference: 'obs-1' }],
    }
    const registry = createOperatorRegistry()
    const readHandler = vi.fn(async () => readDomain)
    registry.register('modeling_task_read', readHandler)
    const invoker = createOperatorInvoker(registry)
    const main: OperatorContext = { caller: { id: 'agent-main', role: 'main' } }
    const success: OperatorReceipt = await invoker.invoke(
      'modeling_task_read',
      { task_id: 'task-1' },
      main,
    )
    expect(success.ok).toBe(true)
    expect(success.failure).toBeNull()
    expect(success.observations).toHaveLength(1)
    expect(success.artifacts).toHaveLength(1)
    expect(violations(schema, success), 'real success receipt').toEqual([])
    expect(readHandler).toHaveBeenCalledTimes(1)

    const failure: OperatorReceipt = await invoker.invoke(
      'modeling_task_read',
      { task_id: 'task-1', extra: true },
      main,
    )
    expect(failure.ok).toBe(false)
    expect(failure.failure).toMatchObject({
      code: 'invalid_params',
      scene_changed: false,
      recovery: 'rejected_before_write',
    })
    expect(failure.domain).toBeNull()
    expect(violations(schema, failure), 'real failure receipt').toEqual([])
    expect(readHandler).toHaveBeenCalledTimes(1)

    const successRecord = clone(success) as unknown as JsonRecord
    const failureRecord = clone(failure) as unknown as JsonRecord
    const failureShape = {
      code: 'invalid_params',
      scene_changed: false,
      recovery: 'rejected_before_write',
    }
    const successSummary = asRecord(successRecord.summary)
    const failureSummary = asRecord(failureRecord.summary)
    const observation = asRecord((successRecord.observations as unknown[])[0])
    const badReceipts: Array<[string, JsonRecord]> = [
      ['extra top-level key', { ...successRecord, extra: true }],
      ['missing domain', omit(successRecord, 'domain')],
      ['missing summary', omit(successRecord, 'summary')],
      ['version 2', { ...successRecord, version: 2 }],
      ['unknown op', { ...successRecord, op: 'modeling_observe' }],
      ['domain string', { ...successRecord, domain: 'raw' }],
      ['domain array', { ...successRecord, domain: [] }],
      ['domain number', { ...successRecord, domain: 7 }],
      ['success with failure object', { ...successRecord, failure: failureShape }],
      ['summary ok mismatch', { ...successRecord, summary: { ...successSummary, ok: false } }],
      ['summary extra key', { ...successRecord, summary: { ...successSummary, extra: 1 } }],
      ['summary missing field', { ...successRecord, summary: omit(successSummary, 'failure') }],
      [
        'summary failure on success',
        { ...successRecord, summary: { ...successSummary, failure: failureShape } },
      ],
      ['target wrong shape', { ...successRecord, targets: [{ id: ID1 }] }],
      ['observation missing data', { ...successRecord, observations: [omit(observation, 'data')] }],
      [
        'artifact bad kind',
        { ...successRecord, artifacts: [{ id: 'art-1', kind: 'unknown', reference: 'obs-1' }] },
      ],
      ['failure ok true', { ...failureRecord, ok: true }],
      ['failure failure null', { ...failureRecord, failure: null }],
      ['failure summary ok true', { ...failureRecord, summary: { ...failureSummary, ok: true } }],
      ['failure non-null persistence', { ...failureRecord, persistence: 'keep_live' }],
      [
        'failure missing recovery',
        { ...failureRecord, failure: { code: 'invalid_params', scene_changed: false } },
      ],
      [
        'failure bad scene_changed',
        { ...failureRecord, failure: { ...failureShape, scene_changed: 'maybe' } },
      ],
      ['failure domain string', { ...failureRecord, domain: 'raw' }],
      ['receipt with legacy text', { ...successRecord, text: 'legacy' }],
    ]
    for (const [name, value] of badReceipts) {
      expect(violations(schema, value).length, name).toBeGreaterThan(0)
    }
    expect(violations(schema, { ...successRecord, domain: null })).toEqual([])
    expect(
      violations(schema, { ...successRecord, domain: { ok: true, raw_extra: ['x'] } }),
    ).toEqual([])
    expect(violations(schema, { ...failureRecord, domain: { raw: true } })).toEqual([])

    const subset = toolView(vModelingOpTool(['modeling_task_read'], spec))
    expect(violations(subset.output.schema, success)).toEqual([])
    expect(
      violations(subset.output.schema, { ...successRecord, op: 'modeling_task_assign' }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(subset.output.schema, {
        ...successRecord,
        summary: { ...successSummary, op: 'modeling_task_assign' },
      }).length,
    ).toBeGreaterThan(0)
  })

  it('keeps OperatorInvoker as the strict per-action recheck after SDK schema validation', async () => {
    const { spec } = makeSpec()
    const tool = toolView(vModelingOpTool(MODELING_ACTION_ENUM, spec))
    const schema = tool.output.schema
    const registry = createOperatorRegistry()
    const handlers = new Map<string, ReturnType<typeof vi.fn>>()
    const register = (op: string, result: OperatorDomainResult) => {
      const handler = vi.fn<OperatorHandler>(async () => result)
      handlers.set(op, handler)
      registry.register(op, handler)
    }
    register('modeling_task_read', { ok: true, complete: true, targets: [TASK_TARGET] })
    register('modeling_task_assign', {
      ok: true,
      committed: true,
      targets: [TASK_TARGET],
      affected: [TASK_TARGET],
    })
    register('modeling_task_create', {
      ok: true,
      committed: true,
      targets: [TASK_TARGET],
      affected: [TASK_TARGET],
    })
    const invoker = createOperatorInvoker(registry)
    const main: OperatorContext = { caller: { id: 'agent-main', role: 'main' } }
    const sub: OperatorContext = { caller: { id: 'agent-sub', role: 'sub' } }
    const rejected = async (
      op: string,
      args: JsonRecord,
      context: OperatorContext,
      code: string,
    ): Promise<OperatorReceipt> => {
      const receipt = await invoker.invoke(op, args, context)
      expect(receipt.ok).toBe(false)
      expect(receipt.failure?.code).toBe(code)
      expect(receipt.failure?.recovery).toBe('rejected_before_write')
      expect(receipt.domain).toBeNull()
      expect(violations(schema, receipt), op + ' ' + code).toEqual([])
      return receipt
    }

    const emptyId = { task_id: '' }
    expect(violations(tool.parameters, { op: 'modeling_task_read', modeling: emptyId })).toEqual([])
    await rejected('modeling_task_read', emptyId, main, 'invalid_params')

    const badPattern = { task_id: 'bad id!' }
    expect(violations(tool.parameters, { op: 'modeling_task_read', modeling: badPattern })).toEqual(
      [],
    )
    await rejected('modeling_task_read', badPattern, main, 'invalid_params')

    const zeroVersion = { task_id: 'task-1', acceptance_version: 0, assignee: 'agent-sub' }
    expect(
      violations(tool.parameters, { op: 'modeling_task_assign', modeling: zeroVersion }),
    ).toEqual([])
    await rejected('modeling_task_assign', zeroVersion, main, 'invalid_params')

    const negativeBudget = {
      requirements: {
        ...requirements(),
        budgets: [{ kind: 'hard', metric: 'm', unit: 'u', scope: 's', limit: -1, source: 'user' }],
      },
    }
    expect(
      violations(tool.parameters, { op: 'modeling_task_create', modeling: negativeBudget }),
    ).toEqual([])
    await rejected('modeling_task_create', negativeBudget, main, 'invalid_params')

    const validCreate = { requirements: requirements() }
    expect(
      violations(tool.parameters, { op: 'modeling_task_create', modeling: validCreate }),
    ).toEqual([])
    await rejected('modeling_task_create', validCreate, sub, 'scope_forbidden')
    await rejected(
      'modeling_task_read',
      { task_id: 'task-1' },
      { caller: { id: '   ', role: 'main' } },
      'caller_identity_required',
    )
    await rejected('modeling_task_read', { task_id: 'task-1', extra: true }, main, 'invalid_params')
    for (const handler of handlers.values()) expect(handler).not.toHaveBeenCalled()

    const unregistered = await invoker.invoke(
      'modeling_task_progress',
      { task_id: 'task-1', acceptance_version: 1, state: 'in_progress', note: 'w' },
      main,
    )
    expect(unregistered.ok).toBe(false)
    expect(unregistered.failure?.code).toBe('unsupported')
    expect(violations(schema, unregistered)).toEqual([])

    const okRead = await invoker.invoke('modeling_task_read', { task_id: 'task-1' }, main)
    expect(okRead.ok).toBe(true)
    expect(violations(schema, okRead)).toEqual([])
    const okCreate = await invoker.invoke('modeling_task_create', validCreate, main)
    expect(okCreate.ok).toBe(true)
    expect(violations(schema, okCreate)).toEqual([])
    expect(handlers.get('modeling_task_read')).toHaveBeenCalledTimes(1)
    expect(handlers.get('modeling_task_create')).toHaveBeenCalledTimes(1)
    expect(handlers.get('modeling_task_assign')).not.toHaveBeenCalled()
  })

  it('preserves wrapExecute context, signal, proof, presenters, timeout and lossless sanitize', async () => {
    const seen: Array<{
      store: { signal?: AbortSignal; caller?: unknown; proof?: unknown }
      args: Record<string, unknown>
    }> = []
    const sanitizedReceipt = {
      version: 1,
      ok: true,
      op: 'modeling_task_read',
      targets: [TASK_TARGET],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      domain: { raw_metric: Number.NaN },
      summary: {
        ok: true,
        op: 'modeling_task_read',
        persistence: null,
        targets: 1,
        affected: 0,
        observations: 0,
        artifacts: 0,
        failure: null,
      },
    }
    const spec: ModelingOpToolSpec = {
      description: 'exec context',
      execute: (args, _exec) => {
        const store = EXEC_CTX.getStore()
        seen.push({
          store: { signal: store?.signal, caller: store?.caller, proof: store?.proof },
          args,
        })
        return seen.length === 2 ? sanitizedReceipt : { text: 'ok', dropped: undefined }
      },
      render: () => [{ type: 'text', text: 'rendered' }],
      isConcurrencySafe: () => false,
      timeoutMs: 7777,
    }
    const tool = toolView(vModelingOpTool(['modeling_task_read'], spec))
    expect(tool.description).toBe('[v' + PLUGIN_VERSION + '] exec context')
    expect(tool.timeoutMs).toBe(7777)
    const validArgs = { op: 'modeling_task_read', modeling: { task_id: 'task-1' } }
    expect(tool.isConcurrencySafe?.(validArgs)).toBe(false)
    expect(tool.presentCall).toBeTypeOf('function')
    expect(tool.presentResult).toBeTypeOf('function')
    const callView = asRecord(tool.presentCall?.(validArgs))
    expect(JSON.stringify(callView)).toContain('modeling_task_read')
    expect(tool.output.render(validArgs, {})).toEqual([{ type: 'text', text: 'rendered' }])

    const controller = new AbortController()
    const exec = {
      signal: controller.signal,
      agent: { id: 'agent-main', session: { id: 'session-1' } },
      callId: 'call-1',
    }
    const textResult = asRecord(await tool.execute(validArgs, exec))
    expect(seen).toHaveLength(1)
    expect(seen[0].args).toEqual(validArgs)
    expect(seen[0].store.signal).toBe(controller.signal)
    expect(seen[0].store.caller).toMatchObject({
      agentId: 'agent-main',
      role: 'main',
      dshSessionId: 'session-1',
    })
    expect(seen[0].store.proof).toBeUndefined()
    expect(textResult.text).toContain('ok')
    expect(textResult.text).toContain('回执已消毒')
    expect(Object.keys(textResult)).toEqual(['text'])
    expect(violations(tool.output.schema, textResult)).toEqual([])

    const receiptResult = asRecord(await tool.execute(validArgs, exec))
    expect(seen).toHaveLength(2)
    expect(asRecord(receiptResult.domain).raw_metric).toBeNull()
    expect(Object.hasOwn(receiptResult, 'text')).toBe(false)
    expect(violations(tool.output.schema, receiptResult)).toEqual([])
    await expect(
      tool.execute({ op: 'modeling_task_read', modeling: { task_id: 7 } }, exec),
    ).rejects.toThrow()
    expect(seen).toHaveLength(2)

    const handlers = new Map<string, (event: unknown) => void>()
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
        header: { id: 'child', origin: 'subagent', delegationDepth: 1, parentSession: 'root' },
      },
    }
    const agents = new Map<string, unknown>([
      ['root', parent],
      ['child', child],
    ])
    const provider = { name: 'spawn', continuable: true, inheritsParentContext: false }
    const services = {
      agents: { get: (id: string) => agents.get(id) },
      subagents: {
        rootOf: (agent: unknown) => (agent === child ? parent : agent),
        getProvider: (name: string) => (name === 'spawn' ? provider : undefined),
      },
      on: (name: string, receive: (event: unknown) => void) => {
        handlers.set(name, receive)
        return () => {}
      },
      effect: (install: () => () => void) => install(),
    }
    const fakeHost = {
      profileContext: { name: 'web' },
      inject: (_deps: unknown, callback: (scope: unknown) => void) => callback(services),
      effect: (install: () => () => void) => install(),
      on: services.on,
    }
    installNativeDelegation(fakeHost as unknown as HostContext)
    handlers.get('subagent/start')?.({
      id: 'child',
      parentSessionId: 'root',
      runId: 'run-1',
      local: true,
      provider: 'spawn',
    })
    await tool.execute(validArgs, { agent: child, signal: controller.signal })
    expect(seen).toHaveLength(3)
    const childStore = seen[2].store
    expect(childStore.caller).toMatchObject({
      agentId: 'child',
      dshSessionId: 'child',
      parentAgentId: 'root',
      role: 'subagent',
    })
    expect(typeof childStore.proof).toBe('function')
    const proof = childStore.proof as (
      port: number,
      method: string,
      path: string,
      body: string,
    ) => string
    expect(() => proof(0, 'POST', '/lease', '{}')).toThrow()
    handlers.get('subagent/end')?.({ id: 'child', runId: 'run-1' })
  })
})
