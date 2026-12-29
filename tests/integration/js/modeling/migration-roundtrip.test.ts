/**
 * Cross-language contract for the 26 migrated P modeling actions.
 *
 * This suite never runs Blender and never reads probe artifacts. It exercises
 * the real generated descriptors plus the real OperatorRegistry/Invoker:
 * independent negative cases must fail closed, and the real Python kernel
 * receipt shapes for mesh fix must be accepted by the host parser.
 */
import { describe, expect, it, vi } from 'vitest'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import type { OperatorContext, OperatorHandler } from '../../../../src/modeling/operators/types.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'

type JsonRecord = Record<string, unknown>
type Descriptor = (typeof MODELING_ACTION_DESCRIPTORS)[number]

const SESSION = 'wf28-roundtrip-session'
const AGENT = 'wf28-roundtrip-agent'
const DIGEST = 'a'.repeat(64)
const ID_OBJECT = '11111111-1111-4111-8111-111111111111'
const ID_MESH = '22222222-2222-4222-8222-222222222222'
const OBJECT_V1 = { id: ID_OBJECT, kind: 'object', revision: 1, generation: 0 }
const OBJECT_V2 = { ...OBJECT_V1, revision: 2 }
const MESH_V2 = { id: ID_MESH, kind: 'mesh', revision: 2, generation: 0 }

const descriptors = MODELING_ACTION_DESCRIPTORS as readonly Descriptor[]

function categoryOf(op: string): string {
  if (op.startsWith('modeling_effect_')) return 'effect'
  if (op.startsWith('modeling_join_')) return 'join'
  if (op.startsWith('modeling_mesh_')) return 'mesh'
  if (op.startsWith('modeling_sculpt_')) return 'sculpt'
  return 'immediate'
}

function migratedOps(): string[] {
  const boxIndex = descriptors.findIndex((entry) => entry.op === 'modeling_box_create')
  return descriptors
    .filter(
      (entry, index) => index > boxIndex && entry.owner === 'P' && entry.tier === 'blender-session',
    )
    .map((entry) => entry.op)
}

function writeContext(overrides: JsonRecord = {}): OperatorContext {
  return {
    caller: { id: AGENT, role: 'main' },
    session: { id: SESSION, active: true, authorized: true },
    scope: { id: SESSION, kind: 'exclusive' },
    checkpoint: null,
    ...overrides,
  } as unknown as OperatorContext
}

function makeInvoker(op: string | null, domain?: unknown) {
  const handler = vi.fn(async () => structuredClone(domain))
  const registry = createOperatorRegistry()
  if (op !== null)
    registry.register(
      op as Parameters<typeof registry.register>[0],
      handler as unknown as OperatorHandler,
    )
  return { invoker: createOperatorInvoker(registry), handler }
}

function observation(
  target: JsonRecord,
  revisions: Record<string, number>,
  overrides: JsonRecord = {},
): JsonRecord {
  return {
    target,
    view: 'evaluated',
    coverage: 'complete',
    revisions,
    digest: DIGEST,
    data: {
      space: 'world',
      counts: {
        vertices: 8,
        edges: 12,
        faces: 6,
        triangles: 10,
        boundary_edges: 0,
        loose_edges: 0,
      },
      bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
      empty: false,
    },
    ...overrides,
  }
}

function meshFixDomain(
  op: string,
  object: JsonRecord,
  mesh: JsonRecord,
  observationTarget: JsonRecord,
  overrides: JsonRecord = {},
): JsonRecord {
  const obs = observation(observationTarget, {
    [observationTarget.id as string]: observationTarget.revision as number,
    [mesh.id as string]: mesh.revision as number,
  })
  return {
    ok: true,
    committed: true,
    complete: true,
    op,
    targets: [OBJECT_V1],
    affected: [mesh, object],
    mesh: { ref: mesh, previous: { ...mesh, revision: 1 }, revision: mesh.revision, baked: true },
    plan: {
      verb: op,
      validated: true,
      exclusive_scope: true,
      scope: { kind: 'exclusive' },
      reads: [ID_OBJECT, ID_MESH],
      writes: [ID_MESH],
      affected: [ID_OBJECT, ID_MESH],
      consumes: [],
      deletes: [],
      intent: { verb: op, persistence: 'bake', targets: [OBJECT_V1] },
    },
    persistence: 'bake',
    observations: [obs],
    artifacts: [{ id: 'obs-' + observationTarget.id, kind: 'observation', reference: DIGEST }],
    failure: null,
    ...overrides,
  }
}

function meshFixInput(op: string): JsonRecord {
  if (op === 'modeling_mesh_repair') {
    return {
      target: OBJECT_V1,
      actions: ['merge_doubles', 'dissolve_degenerate', 'delete_loose', 'recalc_normals'],
      persistence: 'bake',
    }
  }
  return { target: OBJECT_V1, ratio: 0.25, persistence: 'bake' }
}

function parserShapeDomain(op: string): JsonRecord {
  return meshFixDomain(op, OBJECT_V2, MESH_V2, OBJECT_V2)
}

function kernelShapeDomain(op: string): JsonRecord {
  return meshFixDomain(op, OBJECT_V1, MESH_V2, OBJECT_V1)
}

function bevelDomain(overrides: JsonRecord = {}): JsonRecord {
  const obs = observation(OBJECT_V2, { [ID_OBJECT]: 2, [ID_MESH]: 2 })
  return {
    ok: true,
    committed: true,
    complete: true,
    op: 'modeling_bevel_bake',
    targets: [OBJECT_V1],
    affected: [OBJECT_V2],
    persistence: 'bake',
    observations: [obs],
    artifacts: [{ id: 'obs-' + ID_OBJECT, kind: 'observation', reference: DIGEST }],
    failure: null,
    ...overrides,
  }
}

const BEVEL_INPUT = { target: OBJECT_V1, width_mm: 10, persistence: 'bake' }
const MESH_OPS = ['modeling_mesh_repair', 'modeling_mesh_decimate'] as const

function meshFixTampers(op: string): JsonRecord[] {
  const artifactDomain = kernelShapeDomain(op)
  const artifacts = artifactDomain.artifacts as JsonRecord[]
  artifacts[0].reference = 'b'.repeat(64)
  return [
    parserShapeDomain(op),
    meshFixDomain(op, OBJECT_V1, MESH_V2, OBJECT_V1, { persistence: 'keep_live' }),
    meshFixDomain(op, OBJECT_V1, MESH_V2, OBJECT_V1, { complete: false }),
    meshFixDomain(op, OBJECT_V2, MESH_V2, OBJECT_V1),
    meshFixDomain(op, OBJECT_V1, MESH_V2, OBJECT_V2),
    meshFixDomain(op, OBJECT_V2, { ...MESH_V2, id: ID_OBJECT }, OBJECT_V2),
    meshFixDomain(op, OBJECT_V2, MESH_V2, OBJECT_V2, { persistence: 'keep_live' }),
    meshFixDomain(op, OBJECT_V2, MESH_V2, OBJECT_V2, { complete: false }),
    artifactDomain,
  ]
}

describe('migrated action inventory', () => {
  it('exposes the 26 migrated P actions in the published categories', () => {
    const ops = migratedOps()
    expect(ops).toHaveLength(26)
    const counts: Record<string, number> = {}
    for (const op of ops) counts[categoryOf(op)] = (counts[categoryOf(op)] ?? 0) + 1
    expect(counts).toEqual({ effect: 7, immediate: 13, join: 1, mesh: 2, sculpt: 3 })
  })

  it('keeps effect_list read-only and every other migrated action a write', () => {
    const map = new Map<string, Descriptor>(descriptors.map((entry) => [entry.op, entry]))
    for (const op of migratedOps()) {
      const effect = map.get(op)?.effect
      expect(effect).toBe(op === 'modeling_effect_list' ? 'read' : 'write')
    }
  })
})

describe('independent negative cases for migrated receipts', () => {
  it('accepts the observed mesh-only change and rejects forged object revisions and tampering', async () => {
    for (const op of MESH_OPS) {
      const baseline = await makeInvoker(op, kernelShapeDomain(op)).invoker.invoke(
        op,
        meshFixInput(op),
        writeContext(),
      )
      expect(baseline.ok).toBe(true)
      for (const domain of meshFixTampers(op)) {
        const receipt = await makeInvoker(op, domain).invoker.invoke(
          op,
          meshFixInput(op),
          writeContext(),
        )
        expect(receipt.ok).toBe(false)
      }
    }
  })

  it.each([
    [
      'missing caller',
      BEVEL_INPUT,
      {
        session: { id: SESSION, active: true, authorized: true },
        scope: { id: SESSION, kind: 'exclusive' },
      },
      'caller_identity_required',
    ],
    [
      'inactive session',
      BEVEL_INPUT,
      writeContext({ session: { id: SESSION, active: false, authorized: true } }),
      'session_not_ready',
    ],
    [
      'unauthorized session',
      BEVEL_INPUT,
      writeContext({ session: { id: SESSION, active: true, authorized: false } }),
      'scope_forbidden',
    ],
    ['missing scope', BEVEL_INPUT, writeContext({ scope: null }), 'scope_forbidden'],
    [
      'resource scope',
      BEVEL_INPUT,
      writeContext({ scope: { id: SESSION, kind: 'resources', resources: [ID_OBJECT] } }),
      'scope_forbidden',
    ],
    [
      'invalid role',
      BEVEL_INPUT,
      writeContext({ caller: { id: AGENT, role: 'admin' } }),
      'caller_identity_required',
    ],
    ['missing persistence', { target: OBJECT_V1, width_mm: 10 }, writeContext(), 'invalid_params'],
    ['injected caller', { ...BEVEL_INPUT, caller: 'self' }, writeContext(), 'invalid_params'],
    [
      'injected scope',
      { ...BEVEL_INPUT, scope: { id: SESSION, kind: 'exclusive' } },
      writeContext(),
      'invalid_params',
    ],
    [
      'unknown extra field',
      { ...BEVEL_INPUT, algorithm: 'model' },
      writeContext(),
      'invalid_params',
    ],
  ] as Array<[string, unknown, unknown, string]>)(
    'rejects %s without invoking the handler',
    async (_label, input, context, expectedCode) => {
      const { invoker, handler } = makeInvoker('modeling_bevel_bake', bevelDomain())
      const receipt = await invoker.invoke('modeling_bevel_bake', input, context as OperatorContext)
      expect(receipt.ok).toBe(false)
      expect(receipt.failure?.code).toBe(expectedCode)
      expect(handler).not.toHaveBeenCalled()
    },
  )

  it('rejects unknown migrated-looking operators before any handler', async () => {
    const { invoker, handler } = makeInvoker(null)
    const receipt = await invoker.invoke('modeling_unknown_migrated', {}, writeContext())
    expect(receipt.ok).toBe(false)
    expect(receipt.failure?.code).toBe('unsupported')
    expect(handler).not.toHaveBeenCalled()
  })

  it('rejects a tampered bevel receipt and a read receipt claiming affected resources', async () => {
    const tampered = await makeInvoker(
      'modeling_bevel_bake',
      bevelDomain({ affected: [OBJECT_V1] }),
    ).invoker.invoke('modeling_bevel_bake', BEVEL_INPUT, writeContext())
    expect(tampered.ok).toBe(false)
    const readDomain = {
      ok: true,
      committed: false,
      complete: true,
      op: 'modeling_effect_list',
      targets: [OBJECT_V1],
      affected: [OBJECT_V1],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
    }
    const readContext = {
      caller: { id: AGENT, role: 'main' },
      session: { id: SESSION, active: true, authorized: true },
    } as unknown as OperatorContext
    const read = await makeInvoker('modeling_effect_list', readDomain).invoker.invoke(
      'modeling_effect_list',
      { target: OBJECT_V1 },
      readContext,
    )
    expect(read.ok).toBe(false)
  })
})

describe('real kernel receipt shapes', () => {
  it.each(MESH_OPS)('%s kernel receipt with mesh-only revision advance is accepted', async (op) => {
    const input = meshFixInput(op)
    const domain = kernelShapeDomain(op)
    const inputBefore = structuredClone(input)
    const domainBefore = structuredClone(domain)
    const { invoker } = makeInvoker(op, domain)
    const receipt = await invoker.invoke(op, input, writeContext())
    expect(receipt.ok).toBe(true)
    expect(receipt.op).toBe(op)
    expect(receipt.persistence).toBe('bake')
    expect(receipt.domain).toEqual(domainBefore)
    expect(input).toEqual(inputBefore)
  })
})
