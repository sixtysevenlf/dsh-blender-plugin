import { describe, expect, it, vi } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
  TOOL_PARAM_SCHEMAS,
  TOOL_OUTPUT_SCHEMAS,
} from '../../../../shared/protocol/tool-surface.generated.js'
import {
  createKernelModelingSurface,
  isPureComputeReadOp,
  issueKernelRouteEvidence,
  legalModelingOps,
  revokeKernelRouteEvidence,
  type KernelModelingSurface,
} from '../../../../src/contracts/modeling-op.js'
import {
  vKernelModelingOpTool,
  vModelingOpTool,
  vTool,
  type ModelingOpToolSpec,
} from '../../../../src/contracts/tool.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import { registryKernelFacts } from '../../../../src/modeling/operators/adapters.js'

type JsonRecord = Record<string, unknown>
type Descriptor = (typeof MODELING_ACTION_DESCRIPTORS)[number]

interface ToolView {
  name: string
  description: string
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
  timeoutMs?: number
}

function toolView(tool: unknown): ToolView {
  return tool as ToolView
}

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('expected object')
  return value as JsonRecord
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function violations(schema: unknown, value: unknown): string[] {
  return validateJsonSchemaValue(schema as JsonSchemaNode, value)
}

const descriptors = new Map<string, Descriptor>(
  MODELING_ACTION_DESCRIPTORS.map((entry): [string, Descriptor] => [entry.op, entry]),
)
const H_OPS = MODELING_ACTION_ENUM.filter((op) => {
  const entry = descriptors.get(op)
  return entry?.owner === 'H' && entry.tier === 'host-local'
})
const P_OPS = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'P')
const C_OPS = MODELING_ACTION_ENUM.filter((op) => {
  const entry = descriptors.get(op)
  return entry?.owner === 'C' && entry.tier === 'pure-compute' && entry.effect === 'read'
})
const NEW_P_OPS = MODELING_ACTION_DESCRIPTORS.slice(30)
  .filter((entry) => entry.owner === 'P')
  .map((entry) => entry.op)
const BASE_ENUM = (TOOL_PARAM_SCHEMAS.blender_op as unknown as { op: { enum: readonly string[] } })
  .op.enum
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const RES = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const MOD = { id: ID2, kind: 'modifier', revision: 2, generation: 0 }

function makeSpec(): ModelingOpToolSpec {
  return {
    description: 'migration sdk test tool',
    execute: vi.fn(async () => ({ text: 'ok' })),
    render: vi.fn(() => []),
    isConcurrencySafe: () => false,
    timeoutMs: 4242,
  }
}

function sampleValue(schema: JsonRecord, depth = 0): unknown {
  if (Object.hasOwn(schema, 'const')) return schema.const
  const type = schema.type
  if (type === 'string') {
    return Array.isArray(schema.enum) && schema.enum.length ? schema.enum[0] : 'x'
  }
  if (type === 'number' || type === 'integer') return 1
  if (type === 'boolean') return true
  if (type === 'null') return null
  if (type === 'array') {
    return isRecord(schema.items) && depth < 8 ? [sampleValue(schema.items, depth + 1)] : []
  }
  if (type === 'object') {
    const props = isRecord(schema.properties) ? schema.properties : {}
    const required = Array.isArray(schema.required)
      ? schema.required.filter((key): key is string => typeof key === 'string')
      : []
    const keys = [...required]
    if (Array.isArray(schema.anyOf)) {
      const first = schema.anyOf.find(
        (branch) => isRecord(branch) && Array.isArray(branch.required),
      )
      if (isRecord(first) && Array.isArray(first.required)) {
        for (const key of first.required) {
          if (typeof key === 'string' && !keys.includes(key)) keys.push(key)
        }
      }
    }
    const out: JsonRecord = {}
    for (const key of keys) {
      const child = props[key]
      out[key] = isRecord(child) && depth < 8 ? sampleValue(child, depth + 1) : 'x'
    }
    return out
  }
  return {}
}

function sampleFor(op: string): JsonRecord {
  const schema = (MODELING_ACTION_VALIDATION as unknown as Record<string, JsonRecord>)[op]
  if (!schema) throw new Error('missing validation schema ' + op)
  return sampleValue(schema) as JsonRecord
}

function wrongValue(schema: JsonRecord): unknown {
  switch (schema.type) {
    case 'string':
      return 123
    case 'number':
    case 'integer':
      return 'not-a-number'
    case 'boolean':
      return 'true'
    case 'array':
      return {}
    case 'object':
      return 'not-an-object'
    case 'null':
      return 'x'
    default:
      return []
  }
}

function branchesOf(tool: ToolView): JsonRecord[] {
  const modeling = asRecord(asRecord(tool.parameters).properties).modeling
  if (!isRecord(modeling)) throw new Error('missing modeling schema')
  return Array.isArray(modeling.oneOf) ? modeling.oneOf.map(asRecord) : [modeling]
}

function describedOps(branch: JsonRecord): string[] {
  const description = typeof branch.description === 'string' ? branch.description : ''
  if (!description) return []
  const out: string[] = []
  for (const match of description.matchAll(/(?:^|；)(modeling_[a-z0-9_]+)：/g)) out.push(match[1])
  return out
}

function branchFor(tool: ToolView, op: string): JsonRecord {
  const branch = branchesOf(tool).find((candidate) => describedOps(candidate).includes(op))
  if (!branch) throw new Error('missing branch for ' + op)
  return branch
}

function opEnumOf(tool: ToolView): string[] {
  const op = asRecord(asRecord(tool.parameters).properties).op
  if (!isRecord(op) || !Array.isArray(op.enum)) throw new Error('missing op enum')
  return op.enum.filter((name): name is string => typeof name === 'string')
}

function issueEvidence(op: string): unknown {
  const descriptor = descriptors.get(op)
  if (!descriptor) throw new Error('missing descriptor ' + op)
  const issued = issueKernelRouteEvidence({
    op,
    route: 'fixture.migration.sdk',
    version: 1,
    owner: descriptor.owner,
    tier: descriptor.tier,
    effect: descriptor.effect,
    roles: [...descriptor.roles],
    receiptVersion: 1,
  })
  if (!issued.ok) throw new Error('evidence rejected for ' + op + ': ' + issued.code)
  return issued.evidence
}

function registryWith(ops: readonly string[]): ReturnType<typeof createOperatorRegistry> {
  const registry = createOperatorRegistry()
  for (const op of ops)
    registry.register(
      op,
      vi.fn(async () => ({ ok: true })),
    )
  return registry
}

function surfaceFor(
  registeredOps: readonly string[],
  evidenceOps: readonly string[],
): KernelModelingSurface {
  const registry = registryWith(registeredOps)
  const evidence = evidenceOps.map((op) => issueEvidence(op))
  return createKernelModelingSurface(evidence, registryKernelFacts(registry))
}

function receiptSample(op: string, ok: boolean): JsonRecord {
  const failure = {
    code: 'invalid_params',
    scene_changed: false,
    recovery: 'rejected_before_write',
  }
  return {
    version: 1,
    ok,
    op,
    targets: [],
    affected: [],
    persistence: null,
    observations: [],
    artifacts: [],
    failure: ok ? null : failure,
    domain: null,
    summary: {
      ok,
      op,
      persistence: null,
      targets: 0,
      affected: 0,
      observations: 0,
      artifacts: 0,
      failure: ok ? null : failure,
    },
  }
}

function invalidShapes(op: string, tool: ToolView): Array<[string, JsonRecord]> {
  const sample = sampleFor(op)
  const source = (MODELING_ACTION_SCHEMAS as unknown as Record<string, JsonRecord>)[op]
  const props = isRecord(source?.properties) ? source.properties : {}
  branchFor(tool, op)
  const out: Array<[string, JsonRecord]> = [
    ['unknown field', { ...sample, __unexpected_field__: true }],
    ['duplicate op', { ...sample, op }],
  ]
  const propKeys = Object.keys(props)
  if (propKeys.length > 0) {
    const key = propKeys[0]
    const propSchema = props[key]
    if (isRecord(propSchema)) {
      out.push(['wrong type ' + key, { ...sample, [key]: wrongValue(propSchema) }])
    }
  }
  return out
}

function expectLegalAndIllegal(op: string, tool: ToolView, label: string): void {
  const sample = sampleFor(op)
  expect(violations(tool.parameters, { op, modeling: sample }), label + ' legal').toEqual([])
  expect(
    violations(tool.parameters, { action: 'plan', op, modeling: sample }),
    label + ' legal with plan',
  ).toEqual([])
  for (const [name, value] of invalidShapes(op, tool)) {
    expect(
      violations(tool.parameters, { op, modeling: value }).length,
      label + ' ' + name,
    ).toBeGreaterThan(0)
  }
  for (const [name, value] of [
    ['modeling string', '{"raw":true}'],
    ['modeling null', null],
    ['modeling array', []],
  ] as const) {
    expect(
      violations(tool.parameters, { op, modeling: value }).length,
      label + ' ' + name,
    ).toBeGreaterThan(0)
  }
  expect(violations(tool.output.schema, receiptSample(op, true)), label + ' ok receipt').toEqual([])
  expect(violations(tool.output.schema, receiptSample(op, false)), label + ' fail receipt').toEqual(
    [],
  )
}

function expectExposed(tool: ToolView, expected: readonly string[], label: string): void {
  expect(opEnumOf(tool), label + ' op enum').toEqual([...BASE_ENUM, ...expected])
  const branches = branchesOf(tool)
  expect(branches.length, label + ' branch count').toBeLessThanOrEqual(
    Math.max(8, expected.length * 2),
  )
  const described = branches.flatMap(describedOps)
  expect([...described].sort(), label + ' branches').toEqual([...expected].sort())
  expect(new Set(described).size, label + ' unique ops').toBe(expected.length)
  const shapes = branches.map((branch) => {
    expect(branch.type, label).toBe('object')
    expect(branch.additionalProperties, label).toBe(false)
    const properties = branch.properties === undefined ? {} : asRecord(branch.properties)
    expect(Object.hasOwn(properties, 'op'), label).toBe(false)
    return JSON.stringify({ ...branch, description: undefined })
  })
  expect(new Set(shapes).size, label + ' unique shapes').toBe(branches.length)
}

describe('migrated modeling SDK surface (H-only names, C via registered pure kernel binding, P via evidence)', () => {
  it.each([
    [
      'modeling_bevel_bake',
      { target: RES, width_mm: 125, segments: 2, angle_deg: 40, persistence: 'bake' },
    ],
    [
      'modeling_boolean_cut',
      { target: RES, cutter: { ...RES, id: ID2 }, operation: 'difference', persistence: 'bake' },
    ],
  ] as const)(
    'accepts the actual baked %s payload exactly once when the live counterpart is present',
    (op, modeling) => {
      const tool = toolView(
        vKernelModelingOpTool(H_OPS, surfaceFor([...P_OPS, ...C_OPS], P_OPS), makeSpec()),
      )
      const matches = branchesOf(tool).filter((branch) => !violations(branch, modeling).length)
      expect(matches).toHaveLength(1)
      expect(violations(tool.parameters, { op, modeling, session_id: 'user-gui:factory' })).toEqual(
        [],
      )
      expect(
        violations(tool.parameters, { op, modeling: { ...modeling, unknown: true } }).length,
      ).toBeGreaterThan(0)
    },
  )

  it('keeps all optional-field combinations of bevel and Boolean inputs disjoint on full and reduced surfaces', () => {
    const related = P_OPS.filter((op) =>
      [
        'modeling_bevel_add',
        'modeling_boolean_add',
        'modeling_bevel_bake',
        'modeling_boolean_cut',
      ].includes(op),
    )
    for (const ops of [related, P_OPS]) {
      const tool = toolView(vKernelModelingOpTool([], surfaceFor(ops, ops), makeSpec()))
      for (const op of related) {
        const schema = asRecord(MODELING_ACTION_SCHEMAS[op])
        const properties = asRecord(schema.properties)
        const optional = Object.keys(properties).filter(
          (key) => !(schema.required as string[]).includes(key),
        )
        const persistence = asRecord(properties.persistence)
        for (let mask = 0; mask < 2 ** optional.length; mask++) {
          const sample = sampleFor(op)
          for (const [index, key] of optional.entries())
            if (mask & (1 << index)) sample[key] = sampleValue(asRecord(properties[key]))
          const values = Array.isArray(persistence.enum) ? persistence.enum : [persistence.const]
          for (const choice of values) {
            const modeling = { ...sample, persistence: choice }
            const detail =
              op + ' fields=' + Object.keys(modeling).join(',') + ' persistence=' + choice
            expect(violations(schema, modeling), detail).toEqual([])
            expect(violations(tool.parameters, { op, modeling }), detail).toEqual([])
          }
        }
      }
    }
  })

  it('keeps legalModelingOps and vModelingOpTool H-only and exposes C classification separately', () => {
    expect(H_OPS).toHaveLength(8)
    expect(C_OPS).toHaveLength(6)
    expect(P_OPS).toHaveLength(48)
    expect(NEW_P_OPS).toHaveLength(26)
    expect(legalModelingOps(MODELING_ACTION_ENUM)).toEqual(H_OPS)
    expect(legalModelingOps([...C_OPS])).toEqual([])
    expect(legalModelingOps([...P_OPS])).toEqual([])
    expect(legalModelingOps([...NEW_P_OPS])).toEqual([])
    expect(legalModelingOps([...C_OPS, ...H_OPS, 'modeling_unknown'])).toEqual(H_OPS)
    for (const op of C_OPS) expect(isPureComputeReadOp(op), op).toBe(true)
    for (const op of [...H_OPS, ...P_OPS]) expect(isPureComputeReadOp(op), op).toBe(false)

    const spec = makeSpec()
    const legacy = toolView(vTool('blender_op', spec))
    const byName = toolView(vModelingOpTool([...C_OPS, ...P_OPS], spec))
    expect(byName.parameters).toEqual(legacy.parameters)
    expect(byName.output.schema).toEqual(legacy.output.schema)
    const all = toolView(vModelingOpTool(MODELING_ACTION_ENUM, spec))
    expectExposed(all, H_OPS, 'vModelingOpTool(all)')
    expect(opEnumOf(all)).toEqual([...BASE_ENUM, ...H_OPS])
    for (const op of [...C_OPS, ...P_OPS]) {
      expect(opEnumOf(all).includes(op), op).toBe(false)
    }
  })

  it('admits C only through a real registered pure binding on KernelModelingSurface.legalOps', () => {
    const cOnly = surfaceFor(C_OPS, [])
    expect(cOnly.legalOps()).toEqual(C_OPS)
    const pOnly = surfaceFor(P_OPS, P_OPS)
    expect(pOnly.legalOps()).toEqual(P_OPS)
    const pAndC = surfaceFor([...P_OPS, ...C_OPS], P_OPS)
    expect(pAndC.legalOps()).toEqual([...P_OPS, ...C_OPS])
    const unregisteredC = surfaceFor(P_OPS, [])
    expect(unregisteredC.legalOps()).toEqual([])
    const forgedCompute = C_OPS.map((op) => ({
      kind: 'kernel-route',
      op,
      route: 'fixture.migration.sdk',
      version: 1,
      owner: 'C',
      tier: 'pure-compute',
      effect: 'read',
      roles: ['main', 'sub'],
      receiptVersion: 1,
    }))
    const forgedSurface = createKernelModelingSurface(
      forgedCompute,
      registryKernelFacts(registryWith(C_OPS)),
    )
    expect(forgedSurface.legalOps()).toEqual(C_OPS)
    expect(
      createKernelModelingSurface(
        forgedCompute,
        registryKernelFacts(registryWith(P_OPS)),
      ).legalOps(),
    ).toEqual([])
    const registry = registryWith([...P_OPS, ...C_OPS])
    const facts = registryKernelFacts(registry)
    const evidence = P_OPS.map((op) => issueEvidence(op))
    const registered = createKernelModelingSurface(evidence, facts)
    expect(registered.legalOps()).toEqual([...P_OPS, ...C_OPS])
    const firstP = evidence[0] as object
    expect(revokeKernelRouteEvidence(firstP)).toBe(true)
    expect(revokeKernelRouteEvidence(firstP)).toBe(false)
    expect(registered.legalOps()).toEqual([...P_OPS.slice(1), ...C_OPS])
    expect(registered.legalOps()).toContain(C_OPS[0])
  })

  it('issues P route evidence only for frozen P actions and never fabricates C or unregistered proof', () => {
    for (const op of NEW_P_OPS) {
      const descriptor = descriptors.get(op)
      expect(descriptor, op).toBeDefined()
      const issued = issueKernelRouteEvidence({
        op,
        route: 'fixture.migration.sdk',
        version: 1,
        owner: descriptor?.owner,
        tier: descriptor?.tier,
        effect: descriptor?.effect,
        roles: [...(descriptor?.roles ?? [])],
        receiptVersion: 1,
      })
      expect(issued.ok, op).toBe(true)
    }
    for (const op of [...C_OPS, ...H_OPS]) {
      const descriptor = descriptors.get(op)
      const issued = issueKernelRouteEvidence({
        op,
        route: 'fixture.migration.sdk',
        version: 1,
        owner: descriptor?.owner,
        tier: descriptor?.tier,
        effect: descriptor?.effect,
        roles: [...(descriptor?.roles ?? [])],
        receiptVersion: 1,
      })
      expect(issued, op).toEqual({ ok: false, code: 'not_frozen_kernel' })
    }
    const { surface, evidence, registry } = (() => {
      const registry = registryWith([...P_OPS, ...C_OPS])
      const evidence = P_OPS.map((op) => issueEvidence(op))
      return {
        surface: createKernelModelingSurface(evidence, registryKernelFacts(registry)),
        evidence,
        registry,
      }
    })()
    expect(surface.legalOps()).toEqual([...P_OPS, ...C_OPS])
    const plain = createKernelModelingSurface(
      evidence.map((entry) => ({ ...(entry as JsonRecord) })),
      registryKernelFacts(registry),
    )
    expect(plain.legalOps()).toEqual(C_OPS)
    expect(createKernelModelingSurface(evidence, undefined).legalOps()).toEqual([])
    const forged = P_OPS.map((op) => ({
      ...(evidence[P_OPS.indexOf(op)] as JsonRecord),
      roles: ['main'],
    }))
    expect(createKernelModelingSurface(forged, registryKernelFacts(registry)).legalOps()).toEqual(
      C_OPS,
    )
  })

  it('keeps the original legacy tool unchanged when no H, P or C feature is enabled', () => {
    const spec = makeSpec()
    const legacy = toolView(vTool('blender_op', spec))
    const empty = toolView(vModelingOpTool([], spec))
    expect(empty.parameters).toEqual(legacy.parameters)
    expect(empty.output.schema).toEqual(legacy.output.schema)
    expect(empty.timeoutMs).toBe(legacy.timeoutMs)
    const onlyC = toolView(vModelingOpTool(C_OPS, spec))
    expect(onlyC.parameters).toEqual(legacy.parameters)
    expect(onlyC.output.schema).toEqual(legacy.output.schema)
    const onlyP = toolView(vModelingOpTool(P_OPS, spec))
    expect(onlyP.parameters).toEqual(legacy.parameters)
    expect(onlyP.output.schema).toEqual(legacy.output.schema)
    const emptyKernel = createKernelModelingSurface([], undefined)
    const emptyKernelTool = toolView(vKernelModelingOpTool([], emptyKernel, spec))
    expect(emptyKernelTool.parameters).toEqual(legacy.parameters)
    expect(emptyKernelTool.output.schema).toEqual(legacy.output.schema)
    const unregistered = surfaceFor(P_OPS, [])
    const noC = toolView(vKernelModelingOpTool([], unregistered, spec))
    expect(noC.parameters).toEqual(legacy.parameters)
    expect(noC.output.schema).toEqual(legacy.output.schema)
    expect(Object.keys(TOOL_PARAM_SCHEMAS)).toHaveLength(6)
    expect(Object.keys(TOOL_OUTPUT_SCHEMAS)).toHaveLength(6)
    expect(Object.keys(TOOL_PARAM_SCHEMAS).some((name) => name.startsWith('modeling_'))).toBe(false)
  })

  it('composes H+P, H+C, P+C, H+P+C and C-only through vKernelModelingOpTool with the real validator', () => {
    const spec = makeSpec()
    const hostH = legalModelingOps(MODELING_ACTION_ENUM)
    const surfaceC = surfaceFor(C_OPS, [])
    const surfaceP = surfaceFor(P_OPS, P_OPS)
    const surfacePC = surfaceFor([...P_OPS, ...C_OPS], P_OPS)
    const tools = {
      hOnly: toolView(vModelingOpTool(MODELING_ACTION_ENUM, spec)),
      hPlusP: toolView(vKernelModelingOpTool(hostH, surfaceP, spec)),
      hPlusC: toolView(vKernelModelingOpTool(hostH, surfaceC, spec)),
      pPlusC: toolView(vKernelModelingOpTool([], surfacePC, spec)),
      cOnly: toolView(vKernelModelingOpTool([], surfaceC, spec)),
      all: toolView(vKernelModelingOpTool(hostH, surfacePC, spec)),
    }
    expectExposed(tools.hOnly, H_OPS, 'H')
    expectExposed(tools.hPlusP, [...H_OPS, ...P_OPS], 'H+P')
    expectExposed(tools.hPlusC, [...H_OPS, ...C_OPS], 'H+C')
    expectExposed(tools.pPlusC, [...P_OPS, ...C_OPS], 'P+C')
    expectExposed(tools.cOnly, C_OPS, 'C')
    expectExposed(tools.all, [...MODELING_ACTION_ENUM], 'H+P+C')
    expect(opEnumOf(tools.all)).toEqual([...BASE_ENUM, ...MODELING_ACTION_ENUM])

    for (const op of H_OPS) {
      for (const [label, tool] of [
        ['hOnly', tools.hOnly],
        ['hPlusP', tools.hPlusP],
        ['hPlusC', tools.hPlusC],
        ['all', tools.all],
      ] as const) {
        expectLegalAndIllegal(op, tool, label + ' ' + op)
      }
      for (const [label, tool] of [
        ['pPlusC', tools.pPlusC],
        ['cOnly', tools.cOnly],
      ] as const) {
        expect(
          violations(tool.parameters, { op, modeling: sampleFor(op) }).length,
          label,
        ).toBeGreaterThan(0)
      }
    }
    for (const op of NEW_P_OPS) {
      for (const [label, tool] of [
        ['hPlusP', tools.hPlusP],
        ['pPlusC', tools.pPlusC],
        ['all', tools.all],
      ] as const) {
        expectLegalAndIllegal(op, tool, label + ' ' + op)
      }
      for (const [label, tool] of [
        ['hOnly', tools.hOnly],
        ['hPlusC', tools.hPlusC],
        ['cOnly', tools.cOnly],
      ] as const) {
        expect(
          violations(tool.parameters, { op, modeling: sampleFor(op) }).length,
          label + ' ' + op,
        ).toBeGreaterThan(0)
      }
    }
    for (const op of C_OPS) {
      for (const [label, tool] of [
        ['hPlusC', tools.hPlusC],
        ['pPlusC', tools.pPlusC],
        ['cOnly', tools.cOnly],
        ['all', tools.all],
      ] as const) {
        expectLegalAndIllegal(op, tool, label + ' ' + op)
      }
      for (const [label, tool] of [
        ['hOnly', tools.hOnly],
        ['hPlusP', tools.hPlusP],
      ] as const) {
        expect(
          violations(tool.parameters, { op, modeling: sampleFor(op) }).length,
          label + ' ' + op,
        ).toBeGreaterThan(0)
      }
    }
  })

  it('accepts all-optional overlap shapes including empty objects only on surfaces exposing C/P', () => {
    const spec = makeSpec()
    const hostH = legalModelingOps(MODELING_ACTION_ENUM)
    const surfaceC = surfaceFor(C_OPS, [])
    const surfaceP = surfaceFor(P_OPS, P_OPS)
    const surfacePC = surfaceFor([...P_OPS, ...C_OPS], P_OPS)
    const hPlusP = toolView(vKernelModelingOpTool(hostH, surfaceP, spec))
    const hPlusC = toolView(vKernelModelingOpTool(hostH, surfaceC, spec))
    const pPlusC = toolView(vKernelModelingOpTool([], surfacePC, spec))
    const cOnly = toolView(vKernelModelingOpTool([], surfaceC, spec))
    const all = toolView(vKernelModelingOpTool(hostH, surfacePC, spec))

    for (const tool of [hPlusC, pPlusC, cOnly, all]) {
      for (const op of ['modeling_shape_help', 'modeling_shape_plan', 'modeling_shape_draft']) {
        expect(violations(tool.parameters, { op, modeling: {} }), op + ' empty').toEqual([])
      }
      expect(
        violations(tool.parameters, {
          op: 'modeling_shape_plan',
          modeling: { object_class: 'sphere', family: 'round' },
        }),
      ).toEqual([])
      expect(
        violations(tool.parameters, {
          op: 'modeling_shape_draft',
          modeling: { object_class: 'sphere', hint: 'x' },
        }),
      ).toEqual([])
      expect(
        violations(tool.parameters, { op: 'modeling_shape_help', modeling: { unknown: true } })
          .length,
      ).toBeGreaterThan(0)
      expect(
        violations(tool.parameters, { op: 'modeling_shape_plan', modeling: { object_class: 123 } })
          .length,
      ).toBeGreaterThan(0)
    }
    for (const tool of [hPlusC, cOnly]) {
      expect(
        violations(tool.parameters, { op: 'modeling_gn_catalog', modeling: {} }).length,
      ).toBeGreaterThan(0)
    }
    for (const tool of [hPlusP]) {
      for (const op of ['modeling_shape_help', 'modeling_shape_plan', 'modeling_shape_draft']) {
        expect(
          violations(tool.parameters, { op, modeling: {} }).length,
          op + ' hidden',
        ).toBeGreaterThan(0)
      }
      expect(
        violations(tool.parameters, { op: 'modeling_gn_catalog', modeling: {} }),
        'gn catalog empty',
      ).toEqual([])
      expect(
        violations(tool.parameters, { op: 'modeling_gn_catalog', modeling: { query: 'Grid' } }),
        'gn catalog query',
      ).toEqual([])
      expect(
        violations(tool.parameters, { op: 'modeling_gn_catalog', modeling: { query: 123 } }).length,
      ).toBeGreaterThan(0)
    }
    for (const tool of [pPlusC, all]) {
      expect(
        violations(tool.parameters, { op: 'modeling_gn_catalog', modeling: {} }),
        'gn catalog empty',
      ).toEqual([])
      expect(
        violations(tool.parameters, { op: 'modeling_gn_catalog', modeling: { query: 'Grid' } }),
        'gn catalog query',
      ).toEqual([])
      expect(
        violations(tool.parameters, { op: 'modeling_gn_catalog', modeling: { query: 123 } }).length,
      ).toBeGreaterThan(0)
    }
  })

  it('accepts identical target/persistence and move/enable/bake overlaps with conflicting option unions', () => {
    const spec = makeSpec()
    const hostH = legalModelingOps(MODELING_ACTION_ENUM)
    const surfacePC = surfaceFor([...P_OPS, ...C_OPS], P_OPS)
    const all = toolView(vKernelModelingOpTool(hostH, surfacePC, spec))
    const cases: Array<[string, JsonRecord]> = [
      ['modeling_shade_flat', { target: RES, persistence: 'bake' }],
      ['modeling_normals_recalc', { target: RES, persistence: 'bake' }],
      ['modeling_shade_auto', { target: RES, persistence: 'bake', angle_deg: 30 }],
      ['modeling_mirror_create', { target: RES, persistence: 'bake', axis: 'X' }],
      ['modeling_mesh_repair', { target: RES, persistence: 'bake', actions: ['merge_doubles'] }],
      [
        'modeling_mesh_decimate',
        { target: RES, persistence: 'bake', ratio: 0.5, mode: 'COLLAPSE' },
      ],
      ['modeling_sculpt_remesh', { target: RES, persistence: 'bake', mode: 'voxel' }],
      ['modeling_effect_move', { target: RES, modifier: MOD, index: 0 }],
      ['modeling_modifier_move', { target: RES, modifier: MOD, index: 0 }],
      ['modeling_effect_enable', { target: RES, modifier: MOD, enabled: true }],
      ['modeling_modifier_enable', { target: RES, modifier: MOD, enabled: true }],
      ['modeling_effect_bake', { target: RES, modifier: MOD, persistence: 'bake' }],
      ['modeling_modifier_bake', { target: RES, modifier: MOD, persistence: 'bake' }],
      ['modeling_effect_remove', { target: RES, modifier: MOD }],
      ['modeling_modifier_remove', { target: RES, modifier: MOD }],
      ['modeling_effect_set', { target: RES, modifier: MOD, parameters: {} }],
      ['modeling_bevel_set', { target: RES, modifier: MOD, width_mm: 1.5 }],
    ]
    for (const [op, modeling] of cases) {
      expect(violations(all.parameters, { op, modeling }), op).toEqual([])
    }
    expect(
      violations(all.parameters, {
        op: 'modeling_mesh_decimate',
        modeling: { target: RES, persistence: 'bake', mode: 'unknown' },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(all.parameters, {
        op: 'modeling_shade_flat',
        modeling: { target: RES, persistence: 'keep_live' },
      }).length,
    ).toBeGreaterThan(0)
  })
})
