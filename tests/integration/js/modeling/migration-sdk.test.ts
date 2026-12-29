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

function registeredP(): {
  surface: ReturnType<typeof createKernelModelingSurface>
  evidence: unknown[]
  registry: ReturnType<typeof createOperatorRegistry>
} {
  const registry = createOperatorRegistry()
  for (const op of P_OPS)
    registry.register(
      op,
      vi.fn(async () => ({ ok: true })),
    )
  const evidence = P_OPS.map((op) => issueEvidence(op))
  const surface = createKernelModelingSurface(evidence, registryKernelFacts(registry))
  return { surface, evidence, registry }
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
  const branch = branchFor(tool, op)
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
  if (!branch) throw new Error('missing branch for ' + op)
  return out
}

describe('migrated modeling SDK surface (H + C reads, evidence-issued P)', () => {
  it('selects H host-local and registered C pure-compute reads while P stays evidence-only', () => {
    expect(H_OPS).toHaveLength(8)
    expect(C_OPS).toHaveLength(6)
    expect(P_OPS).toHaveLength(48)
    expect(NEW_P_OPS).toHaveLength(26)
    expect(legalModelingOps(MODELING_ACTION_ENUM)).toEqual([...H_OPS, ...C_OPS])
    expect(legalModelingOps([...P_OPS])).toEqual([])
    expect(legalModelingOps([...NEW_P_OPS])).toEqual([])
    expect(legalModelingOps([...C_OPS].reverse())).toEqual(C_OPS)
    expect(
      legalModelingOps([...C_OPS, 'modeling_unknown', C_OPS[0], 7 as unknown as string]),
    ).toEqual(C_OPS)
    for (const op of C_OPS) expect(isPureComputeReadOp(op)).toBe(true)
    for (const op of [...H_OPS, ...P_OPS]) expect(isPureComputeReadOp(op)).toBe(false)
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
    const { surface, evidence, registry } = registeredP()
    expect(surface.legalOps()).toEqual(P_OPS)
    const plain = createKernelModelingSurface(
      evidence.map((entry) => ({ ...(entry as JsonRecord) })),
      registryKernelFacts(registry),
    )
    expect(plain.legalOps()).toEqual([])
    expect(createKernelModelingSurface(evidence, undefined).legalOps()).toEqual([])
    const forged = P_OPS.map((op) => ({
      ...(evidence[P_OPS.indexOf(op)] as JsonRecord),
      roles: ['main'],
    }))
    expect(createKernelModelingSurface(forged, registryKernelFacts(registry)).legalOps()).toEqual(
      [],
    )
    const first = evidence[0] as object
    expect(revokeKernelRouteEvidence(first)).toBe(true)
    expect(revokeKernelRouteEvidence(first)).toBe(false)
    expect(surface.legalOps()).toEqual(P_OPS.filter((op) => op !== P_OPS[0]))
  })

  it('keeps the original legacy tool unchanged when no H or C feature is enabled', () => {
    const spec = makeSpec()
    const legacy = toolView(vTool('blender_op', spec))
    const empty = toolView(vModelingOpTool([], spec))
    expect(empty.parameters).toEqual(legacy.parameters)
    expect(empty.output.schema).toEqual(legacy.output.schema)
    expect(empty.timeoutMs).toBe(legacy.timeoutMs)
    const onlyP = toolView(vModelingOpTool(P_OPS, spec))
    expect(onlyP.parameters).toEqual(legacy.parameters)
    expect(onlyP.output.schema).toEqual(legacy.output.schema)
    const emptyKernel = createKernelModelingSurface([], undefined)
    const emptyKernelTool = toolView(vKernelModelingOpTool([], emptyKernel, spec))
    expect(emptyKernelTool.parameters).toEqual(legacy.parameters)
    expect(emptyKernelTool.output.schema).toEqual(legacy.output.schema)
    expect(Object.keys(TOOL_PARAM_SCHEMAS)).toHaveLength(6)
    expect(Object.keys(TOOL_OUTPUT_SCHEMAS)).toHaveLength(6)
    expect(Object.keys(TOOL_PARAM_SCHEMAS).some((name) => name.startsWith('modeling_'))).toBe(false)
  })

  it('builds compact disjoint closed branches and validates every new P/C action through the real SDK validator', () => {
    const spec = makeSpec()
    const hostOps = legalModelingOps(MODELING_ACTION_ENUM)
    const noP = toolView(vModelingOpTool(hostOps, spec))
    const noPEnum = asRecord(asRecord(noP.parameters).properties).op as unknown as {
      enum: string[]
    }
    expect(noPEnum.enum).toEqual([...BASE_ENUM, ...H_OPS, ...C_OPS])
    for (const op of P_OPS) expect(noPEnum.enum.includes(op)).toBe(false)
    const noPBranches = branchesOf(noP)
    expect(noPBranches.length).toBeLessThanOrEqual(hostOps.length)
    expect(noPBranches.every((branch) => describedOps(branch).length > 0)).toBe(true)

    const { surface } = registeredP()
    const withP = toolView(vKernelModelingOpTool(hostOps, surface, spec))
    const withPEnum = asRecord(asRecord(withP.parameters).properties).op as unknown as {
      enum: string[]
    }
    expect(withPEnum.enum).toEqual([...BASE_ENUM, ...MODELING_ACTION_ENUM])
    const withPBranches = branchesOf(withP)
    expect(withPBranches.length).toBeLessThanOrEqual(MODELING_ACTION_ENUM.length)
    const described = withPBranches.flatMap(describedOps)
    expect([...described].sort()).toEqual([...MODELING_ACTION_ENUM].sort())
    expect(new Set(described).size).toBe(MODELING_ACTION_ENUM.length)
    const shapes = withPBranches.map((branch) => {
      expect(branch.type).toBe('object')
      expect(branch.additionalProperties).toBe(false)
      expect(Object.hasOwn(asRecord(branch.properties), 'op')).toBe(false)
      return JSON.stringify({ ...branch, description: undefined })
    })
    expect(new Set(shapes).size).toBe(withPBranches.length)

    for (const op of [...NEW_P_OPS, ...C_OPS]) {
      const sample = sampleFor(op)
      expect(violations(withP.parameters, { op, modeling: sample }), op + ' legal').toEqual([])
      expect(
        violations(withP.parameters, { action: 'plan', op, modeling: sample }),
        op + ' legal with plan',
      ).toEqual([])
      const isCompute = C_OPS.includes(op)
      if (isCompute) {
        expect(violations(noP.parameters, { op, modeling: sample }), op + ' no-P legal').toEqual([])
        for (const [name, value] of invalidShapes(op, noP)) {
          expect(
            violations(noP.parameters, { op, modeling: value }).length,
            op + ' ' + name,
          ).toBeGreaterThan(0)
        }
      } else {
        expect(
          violations(noP.parameters, { op, modeling: sample }).length,
          op + ' hidden from no-P',
        ).toBeGreaterThan(0)
      }
      for (const [name, value] of invalidShapes(op, withP)) {
        expect(
          violations(withP.parameters, { op, modeling: value }).length,
          op + ' ' + name,
        ).toBeGreaterThan(0)
      }
      for (const [name, value] of [
        ['modeling string', '{"raw":true}'],
        ['modeling null', null],
        ['modeling array', []],
      ] as const) {
        expect(
          violations(withP.parameters, { op, modeling: value }).length,
          op + ' ' + name,
        ).toBeGreaterThan(0)
      }
      expect(violations(withP.output.schema, receiptSample(op, true)), op + ' ok receipt').toEqual(
        [],
      )
      expect(
        violations(withP.output.schema, receiptSample(op, false)),
        op + ' fail receipt',
      ).toEqual([])
      if (isCompute) {
        expect(violations(noP.output.schema, receiptSample(op, true)), op + ' no-P ok').toEqual([])
        expect(violations(noP.output.schema, receiptSample(op, false)), op + ' no-P fail').toEqual(
          [],
        )
      }
    }
  })

  it('accepts all-optional overlap shapes including empty objects without ambiguous oneOf matches', () => {
    const spec = makeSpec()
    const hostOps = legalModelingOps(MODELING_ACTION_ENUM)
    const noP = toolView(vModelingOpTool(hostOps, spec))
    const { surface } = registeredP()
    const withP = toolView(vKernelModelingOpTool(hostOps, surface, spec))
    for (const tool of [noP, withP]) {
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
    expect(
      violations(withP.parameters, { op: 'modeling_gn_catalog', modeling: {} }),
      'gn catalog empty',
    ).toEqual([])
    expect(
      violations(withP.parameters, { op: 'modeling_gn_catalog', modeling: { query: 'Grid' } }),
      'gn catalog query',
    ).toEqual([])
    expect(
      violations(withP.parameters, { op: 'modeling_gn_catalog', modeling: { query: 123 } }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(noP.parameters, { op: 'modeling_gn_catalog', modeling: {} }).length,
    ).toBeGreaterThan(0)
  })

  it('accepts identical target/persistence and move/enable/bake overlaps with conflicting option unions', () => {
    const spec = makeSpec()
    const { surface } = registeredP()
    const withP = toolView(
      vKernelModelingOpTool(legalModelingOps(MODELING_ACTION_ENUM), surface, spec),
    )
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
      expect(violations(withP.parameters, { op, modeling }), op).toEqual([])
    }
    expect(
      violations(withP.parameters, {
        op: 'modeling_mesh_decimate',
        modeling: { target: RES, persistence: 'bake', mode: 'unknown' },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(withP.parameters, {
        op: 'modeling_shade_flat',
        modeling: { target: RES, persistence: 'keep_live' },
      }).length,
    ).toBeGreaterThan(0)
  })
})
