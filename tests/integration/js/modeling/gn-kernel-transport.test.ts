/**
 * 1.19 GN kernel transport fixture tests.
 *
 * Exercises the real rollout selectors, readiness gate, generated descriptors,
 * real dsh-tools defineTool/validateJsonSchemaValue validation, real
 * OperatorRegistry/Invoker, and the existing adapter/invoker contract. It does
 * not start Blender or a Gateway and is not real dual-end or real Blender
 * evidence.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  defineTool,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ParameterSchemaSpec,
  type ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { issueKernelRouteEvidence } from '../../../../src/contracts/modeling-op.js'
import {
  createOperatorAdapter,
  type KernelOperatorContextProvider,
} from '../../../../src/modeling/operators/adapters.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import {
  createKernelTransportBinding,
  kernelDispatchPath,
  mergeModelingOpBindings,
  resolveKernelReadiness,
  type KernelReadinessOptions,
} from '../../../../src/modeling/operators/kernel-transport.js'
import type { OperatorContext, OperatorHandler } from '../../../../src/modeling/operators/types.js'
import {
  modelingMatrix,
  operatorSelectors,
  workflowSelectors,
} from '../../../../src/modeling/rollout.js'
import type { ModelingOpBinding } from '../../../../src/tools/op/index.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'

type JsonRecord = Record<string, unknown>

interface ToolView {
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const TARGET = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const TREE = { id: ID2, kind: 'node_tree', revision: 2, generation: 0 }
const SECRET = 'sk-live-secret-1234567890'
const RAW_PATH = 'C:\\Users\\private\\car.blend'
const FULL_ENABLE = ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10', '5.10']
const GRAPH_PREFIX = 'modeling_gn_'

const descriptors = new Map<string, (typeof MODELING_ACTION_DESCRIPTORS)[number]>(
  MODELING_ACTION_DESCRIPTORS.map((entry) => [entry.op, entry] as const),
)
const CREATION_OP = 'modeling_box_create'
const P_OPS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) =>
    entry.owner === 'P' &&
    entry.tier === 'blender-session' &&
    (entry.effect === 'read' || entry.effect === 'write'),
).map((entry) => entry.op)
const CREATION_OPS = P_OPS.filter((op) => op === CREATION_OP)
const BOX_INDEX = MODELING_ACTION_DESCRIPTORS.findIndex((entry) => entry.op === CREATION_OP)
const NEW_SCENE_OPS: string[] = MODELING_ACTION_DESCRIPTORS.filter(
  (entry, index) => index > BOX_INDEX && entry.owner === 'P' && entry.tier === 'blender-session',
).map((entry): string => entry.op)
const BASE_OPS = P_OPS.filter(
  (op) =>
    !op.startsWith(GRAPH_PREFIX) &&
    op !== 'modeling_evaluate' &&
    op !== CREATION_OP &&
    !NEW_SCENE_OPS.includes(op),
)
const GRAPH_OPS = P_OPS.filter((op) => op.startsWith(GRAPH_PREFIX))
const ALL_OPS = [...BASE_OPS, ...GRAPH_OPS]

const GN_SAMPLES: Record<string, JsonRecord> = {
  catalog: { query: 'Grid' },
  inspect: { target: TREE, node: 'n1' },
  sample: { target: TARGET, tree: TREE },
  create: { target: TREE, name: 'Graph' },
  add: { target: TREE, node_type: 'GeometryNodeMeshGrid' },
  property: { target: TREE, node: 'n1', property: 'operation', choice: 'ADD' },
  default: { target: TREE, node: 'n1', socket: 'Value', value: -0.5 },
  connect: { target: TREE, source: 'n1:output:Mesh', destination: 'n2:input:Geometry' },
  expose: {
    target: TREE,
    name: 'Height',
    socket_type: 'NodeSocketFloat',
    direction: 'INPUT',
    minimum: -1,
    maximum: 2,
  },
  attach: { target: TARGET, tree: TREE },
  value: { target: TARGET, tree: TREE, identifier: 'c1', value: -0.25 },
}

const MINIMAL_GN_SAMPLES: Record<string, JsonRecord> = {
  ...GN_SAMPLES,
  catalog: {},
  inspect: { target: TREE },
  create: { target: TREE },
  expose: {
    target: TREE,
    name: 'Geometry',
    socket_type: 'NodeSocketGeometry',
    direction: 'OUTPUT',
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

function envFor(
  profile: 'web' | 'desktop',
  enable: readonly string[],
  version = ALPHA2,
): NodeJS.ProcessEnv {
  return {
    [KEY]: JSON.stringify({ [profile]: { version, enable: [...enable] } }),
  }
}

function defineTestTool(
  parameters: ParameterSchemaSpec,
  schema: ValueSchemaSpec,
  execute: (args: unknown, exec?: unknown) => Promise<unknown> | unknown,
): ToolView {
  return defineTool({
    name: 'blender_op',
    description: 'gn kernel transport fixture tool',
    parameters,
    output: { schema, render: () => [] },
    execute: async (args: unknown, exec?: unknown) => execute(args, exec),
  } as never) as unknown as ToolView
}

const GATEWAY_MARKERS: Array<[string, string]> = [
  ['delegation-channel.js', 'verifyModeling'],
  ['modeling.js', 'bound_call'],
  ['middleware.js', 'verifiedModelingCall'],
  ['router.js', 'checkModelingProof'],
]

interface FakeKernelOptions {
  readonly missing?: readonly string[]
  readonly implemented?: readonly string[]
  readonly effects?: Record<string, string>
  readonly quote?: '"' | "'"
  readonly includeGraphRoute?: boolean
  readonly includeGraphComment?: boolean
}

function defaultEffects(): Record<string, string> {
  return Object.fromEntries(ALL_OPS.map((op) => [op, descriptors.get(op)?.effect ?? 'read']))
}

function effectsFor(ops: readonly string[]): Record<string, string> {
  return Object.fromEntries(ops.map((op) => [op, descriptors.get(op)?.effect ?? 'read']))
}

function sampleDispatch(options: FakeKernelOptions = {}): string {
  const implemented = options.implemented ?? ALL_OPS
  const effects = options.effects ?? defaultEffects()
  const quote = options.quote ?? '"'
  const tuple = implemented.map((op) => quote + op + quote).join(',\n    ')
  const entries = Object.entries(effects)
    .map(([op, effect]) => quote + op + quote + ': ' + quote + effect + quote)
    .join(',\n    ')
  const lines = [
    '"""Graph dispatch fixture."""',
    'from .. import intents, modifier_stack, observe, resources',
    'from . import guarded_write',
  ]
  if (options.includeGraphComment) {
    lines.push('# "modeling_gn_catalog" "modeling_gn_inspect" "modeling_gn_create"')
  }
  if (options.includeGraphRoute !== false) {
    lines.push('from ..gn import actions', 'from ..gn import guard')
  }
  lines.push(
    'IMPLEMENTED_ACTIONS = (',
    '    ' + tuple + ',',
    ')',
    'EXPECTED_EFFECTS = {',
    '    ' + entries + ',',
    '}',
    'def bound_call(context):',
    '    pass',
    'def execute(op, value):',
  )
  if (options.includeGraphRoute !== false) {
    lines.push(
      '    if effect == "read":',
      '        result = actions.execute_read(op, value)',
      '    else:',
      '        result = guard.execute_write(op, value, trusted)',
    )
  }
  lines.push('    return value')
  return lines.join('\n')
}

function normalizePath(file: string): string {
  return file.replace(/\\/g, '/')
}

function fakeReadiness(options: FakeKernelOptions = {}): KernelReadinessOptions {
  const missing = (options.missing ?? []).map((entry) => normalizePath(entry).replace(/^\/+/, ''))
  const dispatch = sampleDispatch(options)
  const isMissing = (file: string): boolean => {
    const normalized = normalizePath(file)
    return missing.some((entry) => normalized.endsWith('/' + entry) || normalized.endsWith(entry))
  }
  return {
    gatewayPath: '/fake/runtime/gateway.js',
    kernelPath: '/fake/modeling/actions/dispatch.py',
    exists: (file: string) => !isMissing(file),
    readText: (file: string) => {
      const normalized = normalizePath(file)
      for (const [suffix, marker] of GATEWAY_MARKERS) {
        if (normalized.endsWith(suffix)) return marker
      }
      if (normalized.endsWith('actions/dispatch.py')) return dispatch
      if (normalized.endsWith('/gn/actions.py')) {
        return 'def execute_read(op, value):\n    return {"ok": True}\n'
      }
      if (normalized.endsWith('/gn/guard.py')) {
        return 'def execute_write(op, value, trusted):\n    return {"ok": True}\n'
      }
      if (normalized.endsWith('/gn/__init__.py')) return ''
      return ''
    },
  }
}

function issueEvidence(op: string) {
  const descriptor = descriptors.get(op)
  if (!descriptor) throw new Error('missing descriptor ' + op)
  const issued = issueKernelRouteEvidence({
    op,
    route: 'fixture.gn.route',
    version: 1,
    owner: descriptor.owner,
    tier: descriptor.tier,
    effect: descriptor.effect,
    roles: [...descriptor.roles],
    receiptVersion: 1,
  })
  if (!issued.ok) throw new Error('evidence rejected: ' + op + ' ' + issued.code)
  return issued.evidence
}

function contextFor(): OperatorContext {
  return {
    caller: { id: 'agent-main', role: 'main' },
    session: { id: 'sess-1', active: true, authorized: true },
    scope: { id: 'sess-1', kind: 'exclusive' },
    checkpoint: null,
  }
}

function domainFor(op: string, input: JsonRecord): JsonRecord {
  const descriptor = descriptors.get(op)
  const target = input.target && typeof input.target === 'object' ? input.target : null
  if (descriptor?.effect === 'read') {
    return {
      ok: true,
      complete: true,
      targets: target ? [target] : [],
      affected: [],
      observations: [],
      artifacts: [],
      failure: null,
    }
  }
  const primary = asRecord(target)
  return {
    ok: true,
    committed: true,
    complete: true,
    targets: [primary],
    affected: [{ ...primary, revision: Number(primary.revision) + 1 }],
    observations: [],
    artifacts: [],
    failure: null,
  }
}

function buildAdapter(environment: NodeJS.ProcessEnv, profile: 'web' | 'desktop' = 'web') {
  const registry = createOperatorRegistry()
  const handlers: Record<string, ReturnType<typeof vi.fn>> = {}
  for (const op of ALL_OPS) {
    const spy = vi.fn(async (input: JsonRecord) => domainFor(op, input))
    handlers[op] = spy
    registry.register(op, spy as unknown as OperatorHandler)
  }
  const evidence = ALL_OPS.map(issueEvidence)
  const invoker = createOperatorInvoker(registry)
  const provider = (() => contextFor()) as KernelOperatorContextProvider
  const adapter = createOperatorAdapter(
    operatorSelectors(profile, environment),
    registry,
    vi.fn(async () => {
      throw new Error('host-local bridge should not run')
    }),
    {
      workflow: workflowSelectors(profile, environment),
      evidence,
      context: provider,
      invoke: (op, input, context) => invoker.invoke(op, input, context),
    },
  )
  return { adapter, registry, handlers, invoker }
}

describe('graphActions rollout selector', () => {
  const routes = [() => 'legacy', () => 'candidate'] as const
  const required = ['4.1', '4.2', '4.9', '4.10', '5.10'] as const

  it('is an independent exact alpha.2 selector over 5.10 and kernel prerequisites', () => {
    for (const target of ['web', 'desktop'] as const) {
      const selectors = workflowSelectors(target, {})
      expect(Object.isFrozen(selectors)).toBe(true)
      expect(typeof selectors.graphActions).toBe('function')
      expect(selectors.graphActions.length).toBe(2)
      expect(selectors.graphActions(...routes)).toBe('legacy')

      const other = target === 'web' ? 'desktop' : 'web'
      const full = envFor(target, required)
      expect(workflowSelectors(target, full).graphActions(...routes)).toBe('candidate')
      expect(workflowSelectors(other, full).graphActions(...routes)).toBe('legacy')
      for (const omitted of required) {
        const partial = envFor(
          target,
          required.filter((slice) => slice !== omitted),
        )
        expect(workflowSelectors(target, partial).graphActions(...routes), omitted).toBe('legacy')
      }
      for (const version of [
        '0.4.0-alpha.1',
        '0.4.0-alpha.3',
        '0.4.0-alpha.2+local',
        '0.4.0-alpha.2 ',
      ]) {
        expect(
          workflowSelectors(target, envFor(target, required, version)).graphActions(...routes),
          version,
        ).toBe('legacy')
      }
      expect(
        workflowSelectors(target, envFor(target, [...required, '3.1'])).graphActions(...routes),
      ).toBe('legacy')
    }

    const env: NodeJS.ProcessEnv = {}
    const select = workflowSelectors('web', env).graphActions
    expect(select(...routes)).toBe('legacy')
    env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: [...required] } })
    expect(select(...routes)).toBe('candidate')
    delete env[KEY]
    expect(select(...routes)).toBe('legacy')

    const row = modelingMatrix.slices.find((entry) => entry.id === '5.10')
    expect(row?.versions).toEqual({
      web: ['0.4.0-alpha.1', '0.4.0-alpha.2'],
      desktop: ['0.4.0-alpha.1', '0.4.0-alpha.2'],
    })
    expect(row?.defaultEnabled).toBe(false)
  })
})

describe('GN kernel readiness', () => {
  it('does not count generated declarations as ready while python GN files are absent', () => {
    const domain = path.dirname(path.dirname(kernelDispatchPath()))
    const present = ['gn/__init__.py', 'gn/actions.py', 'gn/guard.py'].every((relative) =>
      existsSync(path.resolve(domain, relative)),
    )
    const readiness = resolveKernelReadiness()
    expect(readiness.gateway).toBe(true)
    expect(readiness.kernel).toBe(true)
    expect(readiness.ready).toBe(true)
    expect(readiness.ops.filter((op) => op.startsWith(GRAPH_PREFIX))).toEqual(
      present ? GRAPH_OPS : [],
    )
    const creationPresent = ['actions/create_primitive.py', 'immediate/primitives.py'].every(
      (relative) => existsSync(path.resolve(domain, relative)),
    )
    expect(
      readiness.ops.filter((op) => op !== 'modeling_evaluate' && !NEW_SCENE_OPS.includes(op)),
    ).toEqual([...(present ? ALL_OPS : BASE_OPS), ...(creationPresent ? CREATION_OPS : [])])
  })

  it('requires double-quoted literal tuple/dict entries, routing and GN files', () => {
    expect(GRAPH_OPS).toHaveLength(Object.keys(GN_SAMPLES).length)
    expect(resolveKernelReadiness(fakeReadiness()).ops).toEqual(ALL_OPS)

    const commentSpoof = resolveKernelReadiness(
      fakeReadiness({
        includeGraphComment: true,
        implemented: BASE_OPS,
        effects: effectsFor(BASE_OPS),
      }),
    )
    expect(commentSpoof.kernel).toBe(true)
    expect(commentSpoof.ops).toEqual(BASE_OPS)

    const singleQuoted = resolveKernelReadiness(fakeReadiness({ quote: "'" }))
    expect(singleQuoted.kernel).toBe(true)
    expect(singleQuoted.ops).toEqual(BASE_OPS)

    const tampered = {
      ...defaultEffects(),
      modeling_gn_catalog: 'write',
    }
    expect(resolveKernelReadiness(fakeReadiness({ effects: tampered })).ops).toEqual(BASE_OPS)
    expect(resolveKernelReadiness(fakeReadiness({ includeGraphRoute: false })).ops).toEqual(
      BASE_OPS,
    )

    for (const missing of [
      'gn/actions.py',
      'gn/action_inputs.py',
      'gn/action_results.py',
      'gn/checkpoint_graph.py',
      'gn/guard.py',
      'gn/__init__.py',
      'gn/model.py',
      'gn/edit_nodes.py',
      'gn/evaluate.py',
    ]) {
      const partial = resolveKernelReadiness(fakeReadiness({ missing: [missing] }))
      expect(partial.kernel, missing).toBe(true)
      expect(partial.ops, missing).toEqual(BASE_OPS)
    }

    const legacyFormat = resolveKernelReadiness({
      gatewayPath: '/fake/runtime/gateway.js',
      kernelPath: '/fake/modeling/actions/dispatch.py',
      exists: () => true,
      readText: (file: string) => {
        const normalized = normalizePath(file)
        for (const [suffix, marker] of GATEWAY_MARKERS) {
          if (normalized.endsWith(suffix)) return marker
        }
        if (normalized.endsWith('dispatch.py')) {
          return 'def bound_call(context):\n    pass\ndef execute(op, value):\n    pass\n"modeling_observe"\n"modeling_bevel_add"\n'
        }
        return ''
      },
    })
    expect(legacyFormat.ops).toEqual(['modeling_observe', 'modeling_bevel_add'])
  })
})

describe('GN kernel transport gating and host merge', () => {
  it('rechecks selectors and readiness on every binding construction', () => {
    const environment: NodeJS.ProcessEnv = {}
    const selectors = operatorSelectors('web', environment)
    const workflow = workflowSelectors('web', environment)
    const binding = { client: {} } as unknown as GatewayBinding
    const make = (readiness: KernelReadinessOptions) =>
      createKernelTransportBinding({ binding, selectors, workflow, readiness })

    expect(make(fakeReadiness())).toBeUndefined()

    environment[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: ['4.1', '4.2', '4.9', '4.10'] },
    })
    const baseOnly = make(fakeReadiness())
    expect(baseOnly?.ops).toEqual(BASE_OPS)
    expect(baseOnly?.kernel?.legalOps()).toEqual(BASE_OPS)
    expect(JSON.stringify(baseOnly?.kernel?.parameters())).not.toContain(GRAPH_PREFIX)

    environment[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: FULL_ENABLE } })
    const full = make(fakeReadiness())
    expect(full?.ops).toEqual(ALL_OPS)
    expect(full?.kernel?.legalOps()).toEqual(ALL_OPS)
    expect(JSON.stringify(full?.kernel?.parameters())).toContain('modeling_gn_catalog')

    const missingGuard = make(fakeReadiness({ missing: ['gn/guard.py'] }))
    expect(missingGuard?.ops).toEqual(BASE_OPS)
    expect(missingGuard?.kernel?.legalOps()).toEqual(BASE_OPS)

    const singleQuoted = make(fakeReadiness({ quote: "'" }))
    expect(singleQuoted?.ops).toEqual(BASE_OPS)

    const commentSpoof = make(
      fakeReadiness({
        includeGraphComment: true,
        implemented: BASE_OPS,
        effects: effectsFor(BASE_OPS),
      }),
    )
    expect(commentSpoof?.ops).toEqual(BASE_OPS)

    environment[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: ['4.1', '4.2', '4.9', '4.10'] },
    })
    const gatedOff = make(fakeReadiness())
    expect(gatedOff?.ops).toEqual(BASE_OPS)
    expect(JSON.stringify(gatedOff?.kernel?.parameters())).not.toContain(GRAPH_PREFIX)

    environment[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: FULL_ENABLE } })
    const restored = make(fakeReadiness())
    expect(restored?.ops).toEqual(ALL_OPS)

    const host: ModelingOpBinding = {
      ops: ['modeling_task_read'],
      invoke: vi.fn(async () => ({ ok: true })),
      render: vi.fn(() => [{ type: 'text', text: 'host' }]),
    }
    expect(mergeModelingOpBindings(host, undefined)).toBe(host)
    const merged = mergeModelingOpBindings(host, restored)
    expect(merged?.ops).toEqual(['modeling_task_read', ...ALL_OPS])
    expect(merged?.render(undefined)).toEqual([{ type: 'text', text: 'host' }])
  })
})

describe('GN SDK schema and exact post-validation', () => {
  it('passes every enabled GN action through real SDK validation without cross-operation acceptance', async () => {
    const environment = envFor('web', FULL_ENABLE)
    const { adapter, handlers } = buildAdapter(environment)
    expect(adapter).toBeDefined()
    expect(adapter?.ops).toEqual(ALL_OPS)
    const kernel = adapter?.kernel
    expect(kernel).toBeDefined()
    expect(kernel?.legalOps()).toEqual(ALL_OPS)
    const tool = defineTestTool(kernel!.parameters(), kernel!.outputSchema(), (args, exec) =>
      adapter!.invoke(args as JsonRecord, exec),
    )
    const props = asRecord(asRecord(tool.parameters).properties)
    const enumOps = asRecord(props.op).enum as string[]
    for (const op of ALL_OPS) expect(enumOps).toContain(op)
    const modeling = asRecord(props.modeling)
    const branches = (modeling.oneOf as unknown[]).map(asRecord)
    expect(branches.length).toBeGreaterThan(1)
    for (const branch of branches) {
      expect(branch.additionalProperties).toBe(false)
      expect(Object.hasOwn(asRecord(branch.properties), 'op')).toBe(false)
    }
    const descriptions = branches.map((branch) => String(branch.description))
    for (const op of ALL_OPS) {
      expect(
        descriptions.filter((text) => text.includes(op)),
        op,
      ).toHaveLength(1)
    }

    for (const op of GRAPH_OPS) {
      const name = op.slice(GRAPH_PREFIX.length)
      const sample = GN_SAMPLES[name]
      const minimal = MINIMAL_GN_SAMPLES[name]
      expect(sample, name).toBeDefined()
      expect(minimal, name).toBeDefined()
      expect(violations(tool.parameters, { op, modeling: sample }), op + ' full').toEqual([])
      expect(violations(tool.parameters, { op, modeling: minimal }), op + ' minimal').toEqual([])
      const result = asRecord(
        await tool.execute({ op, modeling: minimal, session_id: 'sess-1' }, {}),
      )
      expect(result.ok, op).toBe(true)
      expect(violations(tool.output.schema, result), op + ' output').toEqual([])
      expect(handlers[op], op).toHaveBeenCalledTimes(1)
    }

    const op = 'modeling_gn_property'
    for (const selection of [
      { node: 'n1', property: 'node_state', choice: 'REMOVED' },
      { node: 'n1', property: 'n1:input:Vertices X', choice: 'DISCONNECTED' },
    ]) {
      const modeling = { target: TREE, shared: true, ...selection }
      const input = { op, modeling, session_id: 'sess-1' }
      expect(violations(tool.parameters, input)).toEqual([])
      expect(asRecord(await tool.execute(input, {})).ok).toBe(true)
      expect(handlers[op].mock.calls.at(-1)?.[0]).toEqual(modeling)
    }

    for (const [op, sample] of [
      ['modeling_gn_inspect', { target: TREE, node: 'n1', name: 'X' }],
      ['modeling_gn_create', { target: TREE, node: 'n1', name: 'X' }],
      ['modeling_gn_sample', { target: TARGET, tree: TREE, extra: 1 }],
    ] as const) {
      expect(violations(tool.parameters, { op, modeling: sample }), op + ' mixed').not.toEqual([])
    }

    handlers.modeling_gn_create.mockClear()
    handlers.modeling_gn_inspect.mockClear()
    const crossCreate = asRecord(
      await tool.execute(
        { op: 'modeling_gn_create', modeling: { target: TREE, node: 'n1' }, session_id: 'sess-1' },
        {},
      ),
    )
    expect(crossCreate.ok).toBe(false)
    expect(asRecord(crossCreate.failure).code).toBe('invalid_params')
    expect(handlers.modeling_gn_create).not.toHaveBeenCalled()
    expect(handlers.modeling_gn_inspect).not.toHaveBeenCalled()

    const crossInspect = asRecord(
      await tool.execute(
        { op: 'modeling_gn_inspect', modeling: { target: TREE, name: 'X' }, session_id: 'sess-1' },
        {},
      ),
    )
    expect(crossInspect.ok).toBe(false)
    expect(asRecord(crossInspect.failure).code).toBe('invalid_params')
    expect(handlers.modeling_gn_create).not.toHaveBeenCalled()
    expect(handlers.modeling_gn_inspect).not.toHaveBeenCalled()
  })

  it('keeps GN hidden when graphActions is off while base P behavior stays unchanged', () => {
    const { adapter } = buildAdapter(envFor('web', ['4.1', '4.2', '4.9', '4.10']))
    expect(adapter?.ops).toEqual(BASE_OPS)
    expect(adapter?.kernel?.legalOps()).toEqual(BASE_OPS)
    expect(JSON.stringify(adapter?.kernel?.parameters())).not.toContain(GRAPH_PREFIX)
    expect(adapter?.kernel?.legalOps()).not.toContain('modeling_gn_catalog')
  })

  it('never exposes primitive creation from 5.10 graph enablement alone', () => {
    for (const enable of [['4.1', '4.2', '4.9', '4.10', '5.10'], FULL_ENABLE]) {
      const { adapter } = buildAdapter(envFor('web', enable))
      expect(CREATION_OPS).toEqual([CREATION_OP])
      expect(adapter?.ops).toEqual(ALL_OPS)
      expect(adapter?.kernel?.legalOps()).toEqual(ALL_OPS)
      expect(adapter?.ops).not.toContain(CREATION_OP)
      expect(JSON.stringify(adapter?.kernel?.parameters())).not.toContain(CREATION_OP)
    }
  })
})

describe('guarded GN input rejections', () => {
  const op = 'modeling_gn_value'
  const modeling = { target: TARGET, tree: TREE, identifier: 'Socket_9', value: -1 }
  const modifier = { ...TARGET, kind: 'modifier', id: 'abcdabcd-1234-4abc-9abc-abcdabcdabcd' }
  const error = {
    code: 'out_of_range',
    input: 'Columns',
    identifier: modeling.identifier,
    value: -1,
    domain: { minimum: 1, maximum: 16 },
  }
  const failure = { code: error.code, recovery: 'rejected_before_write', scene_changed: false }
  const observation = {
    target: TARGET,
    view: 'evaluated',
    coverage: 'complete',
    digest: 'd'.repeat(64),
    data: {},
    revisions: { [TARGET.id]: 3, [TREE.id]: 2, [modifier.id]: 3 },
  }
  const artifact = { id: 'obs-' + TARGET.id, kind: 'observation', reference: observation.digest }
  const rejection = {
    op,
    targets: [TARGET, TREE],
    modifier,
    observations: [observation],
    artifacts: [artifact],
  }
  const domain = {
    ok: false,
    committed: false,
    complete: false,
    persistence: null,
    targets: [],
    affected: [],
    observations: [],
    artifacts: [],
    failure,
    gn: { error, rejection },
  }
  const input = { op, modeling, session_id: 'sess-1' }
  it('renders only request-bound current evidence and a correction while preserving failure', async () => {
    const { adapter, handlers } = buildAdapter(envFor('web', FULL_ENABLE))
    handlers[op].mockResolvedValueOnce({ ...domain, detail: SECRET, private_blob: RAW_PATH })
    const kernel = adapter!.kernel!
    const tool = defineTestTool(kernel.parameters(), kernel.outputSchema(), (args, exec) =>
      adapter!.invoke(args as JsonRecord, exec),
    )
    const receipt = asRecord(await tool.execute(input, {}))
    expect(receipt).toMatchObject({
      ok: false,
      failure,
      targets: rejection.targets,
      affected: [],
      observations: [observation],
      artifacts: [artifact],
      summary: { ok: false, targets: 2, affected: 0, observations: 1, artifacts: 1, failure },
      domain: { committed: false, gn: { error } },
    })
    expect(violations(tool.output.schema, receipt)).toEqual([])
    const blocks = adapter!.render(receipt) as Array<{ text: string }>
    const text = asRecord(JSON.parse(blocks[0].text))
    expect(text.gn).toEqual({ error })
    expect(text.summary).toEqual(receipt.summary)
    expect(text.targets).toEqual(receipt.targets)
    expect(text.artifacts).toEqual([artifact])
    expect(JSON.stringify([text, receipt])).not.toContain(SECRET)
    expect(JSON.stringify([text, receipt])).not.toContain('car.blend')
  })
  it('retains linked defaults and unsafe reconnection constraints only on the requested sockets', async () => {
    const { adapter, handlers } = buildAdapter(envFor('web', FULL_ENABLE))
    const handle = 'n1:input:Vertices X'
    const source = 'group_input:output:Socket_9'
    for (const [name, selection, hint] of [
      [
        'modeling_gn_default',
        { node: 'n1', socket: 'Vertices X', value: 4 },
        {
          code: 'input_is_linked',
          input: 'Vertices X',
          handle,
          expected: 'unlinked_input',
          value: 4,
        },
      ],
      [
        'modeling_gn_connect',
        { source, destination: handle },
        {
          code: 'invalid_params',
          input: 'Columns',
          handle,
          source,
          value: -1,
          domain: { minimum: 1 },
        },
      ],
    ] as const) {
      const result = {
        ...domain,
        failure: { ...failure, code: hint.code },
        gn: { error: hint, rejection: { ...rejection, op: name, targets: [TREE] } },
      }
      handlers[name].mockResolvedValueOnce(result)
      const request = { ...input, op: name, modeling: { target: TREE, shared: true, ...selection } }
      const receipt = asRecord(await adapter!.invoke(request, {}))
      expect(receipt).toMatchObject({
        ok: false,
        targets: [TREE],
        affected: [],
        observations: [observation],
      })
      const blocks = adapter!.render(receipt) as Array<{ text: string }>
      expect(asRecord(JSON.parse(blocks[0].text)).gn).toEqual({ error: hint })
      handlers[name].mockResolvedValueOnce(result)
      const change =
        name === 'modeling_gn_default' ? { socket: 'Size X' } : { destination: 'n1:input:Size X' }
      const wrong = asRecord(
        await adapter!.invoke({ ...request, modeling: { ...request.modeling, ...change } }, {}),
      )
      expect(wrong).toMatchObject({
        ok: false,
        targets: [],
        observations: [],
        artifacts: [],
        domain: null,
      })
    }
  })
  it('withholds caller-injected, incomplete, stale, cross-owner or unsafe evidence', async () => {
    const { adapter, handlers } = buildAdapter(envFor('web', FULL_ENABLE))
    const rejected = await adapter!.invoke({ ...input, modeling: { ...modeling, rejection } }, {})
    expect(asRecord(rejected).ok).toBe(false)
    expect(handlers[op]).not.toHaveBeenCalled()
    handlers[op].mockResolvedValueOnce(domain)
    const mismatch = await adapter!.invoke({ ...input, session_id: 'different-session' }, {})
    expect(mismatch).toMatchObject({
      ok: false,
      targets: [],
      observations: [],
      artifacts: [],
      domain: null,
    })
    for (const patch of [
      { committed: true },
      { complete: true },
      { affected: [TARGET] },
      { compensation: {} },
      { failure: { ...failure, code: 'scope_forbidden' } },
      { failure: { ...failure, recovery: 'compensated' } },
      { failure: { ...failure, scene_changed: 'unknown' } },
      { gn: { rejection, error: { ...error, input: RAW_PATH } } },
      { gn: { rejection, error: { ...error, value: -3 } } },
      { gn: { rejection, error: { ...error, identifier: 'Socket_2' } } },
      { gn: { rejection, error: { ...error, domain: { minimum: -4 } } } },
      ...[
        { op: 'modeling_gn_default' },
        { targets: [TARGET] },
        { artifacts: [] },
        { targets: [TARGET, { ...TREE, generation: 4 }] },
        { modifier: { ...modifier, revision: 2 } },
        { artifacts: [{ ...artifact, reference: 'c'.repeat(64) }] },
        ...[
          { coverage: 'partial' },
          { view: 'base' },
          { revisions: { [TARGET.id]: 3 } },
          { revisions: { ...observation.revisions, [TREE.id]: 1 } },
          { target: { ...TARGET, generation: 2 } },
        ].map((change) => ({ observations: [{ ...observation, ...change }] })),
      ].map((change) => ({ gn: { error, rejection: { ...rejection, ...change } } })),
    ]) {
      handlers[op].mockResolvedValueOnce({ ...domain, ...patch })
      const receipt = asRecord(await adapter!.invoke(input, {}))
      expect(receipt, JSON.stringify(patch)).toMatchObject({
        ok: false,
        targets: [],
        affected: [],
        observations: [],
        artifacts: [],
      })
      expect(JSON.stringify(receipt)).not.toContain(TREE.id)
      expect(JSON.stringify(adapter!.render(receipt))).not.toContain('Columns')
    }
  })
})

describe('GN safe receipt rendering', () => {
  function gnReceipt(domain: JsonRecord, op = 'modeling_gn_inspect'): JsonRecord {
    return {
      version: 1,
      ok: true,
      op,
      targets: [TREE],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      domain,
      summary: {
        ok: true,
        op,
        persistence: null,
        targets: 1,
        affected: 0,
        observations: 0,
        artifacts: 0,
        failure: null,
      },
    }
  }

  it('retains real graph node sockets, control identifiers and search hits', () => {
    const { adapter } = buildAdapter(envFor('web', FULL_ENABLE))
    const gn = {
      node: { handle: 'n1', inputs: [{ handle: 'n1:input:Vertices X', id: 'Vertices X' }] },
      interface: { identifier: 'ctrl1', bpy_identifier: 'Socket_3', min: -0.25 },
      catalog: { available: true },
      search: { hits: [{ id: 'GeometryNodeMeshGrid', label: 'Grid' }], total: 1 },
      raw_path: RAW_PATH,
    }
    const projected = JSON.stringify(adapter?.render(gnReceipt({ ok: true, gn })))
    for (const fact of ['n1:input:Vertices X', 'Socket_3', 'GeometryNodeMeshGrid', '-0.25']) {
      expect(projected).toContain(fact)
    }
    expect(projected).not.toContain(RAW_PATH)
  })

  it('projects whitelisted handles and catalog data without echoing paths, secrets or invalid values', () => {
    const { adapter } = buildAdapter(envFor('web', FULL_ENABLE))
    expect(adapter).toBeDefined()
    const domain: JsonRecord = {
      ok: true,
      complete: true,
      committed: false,
      targets: [TREE],
      affected: [],
      observations: [],
      artifacts: [],
      failure: null,
      private_blob: { secret: SECRET, raw_path: RAW_PATH },
      gn: {
        handles: {
          node: 'n1',
          socket: 'n1:output:Mesh',
          nodes: [
            {
              handle: 'n1',
              type: 'GeometryNodeMeshGrid',
              name: 'Grid',
              inputs: [{ handle: 'n1:input:Size', name: 'Size', enabled: true }],
              outputs: [],
            },
          ],
          bad_path: RAW_PATH,
          bad_secret: SECRET,
          bad_control: 'bad\nvalue',
          bad_relative: '../../escape',
          bad_object: { secret: SECRET },
          bad_array: ['/etc/passwd', 'sk-live-secret-1234567890', { hidden: SECRET }],
        },
        catalog: {
          available: true,
          degraded: false,
          schema_version: 1,
          blender_version: '4.2.0',
          version_identity: '4.2.0|release|abc',
          query: 'Grid',
          total: 1,
          returned: 1,
          truncated: false,
          limit: 20,
          offset: 0,
          validated: {
            available: true,
            degraded: false,
            schema_version: 1,
            blender_version: '4.2.0',
            version_identity: '4.2.0|release|abc',
          },
          hits: [
            {
              id: 'GeometryNodeMeshGrid',
              label: 'Grid',
              description: 'A grid',
              description_missing: false,
              category: 'geometry',
              keywords: ['grid'],
              properties: { operation: ['ADD', 'MULTIPLY'] },
              score: 10,
              matched_fields: ['label', 'keywords'],
            },
            {
              id: 'BadHit',
              label: 'BadHit',
              description: 'read /etc/passwd with sk-live-secret-1234567890',
              description_missing: false,
              category: 'geometry',
              keywords: ['token'],
              score: 1,
              matched_fields: ['label'],
            },
          ],
          bad_secret: SECRET,
          bad_path: RAW_PATH,
          bad_nan: Number.NaN,
          bad_inf: Number.POSITIVE_INFINITY,
          bad_nested: { secret: SECRET },
        },
      },
    }
    const blocks = adapter!.render(gnReceipt(domain)) as Array<{ type: string; text?: string }>
    const payload = JSON.parse(blocks[0]?.text ?? '{}') as JsonRecord
    const gn = asRecord(payload.gn)
    expect(gn).toBeDefined()
    const gnText = JSON.stringify(gn)
    expect(gnText).toContain('n1:output:Mesh')
    expect(gnText).toContain('GeometryNodeMeshGrid')
    expect(gnText).toContain('Grid')
    expect(gnText).toContain('operation')
    for (const forbidden of [
      SECRET,
      'sk-live-secret',
      RAW_PATH,
      'private',
      'car.blend',
      '/etc/passwd',
      'passwd',
      'escape',
      'bad_control',
      'bad_secret',
      'bad_path',
      'bad_nan',
      'bad_inf',
      'bad_object',
      'bad_array',
      'bad_relative',
      'bad_nested',
      'NaN',
      'Infinity',
      'token',
      'private_blob',
    ]) {
      expect(gnText, forbidden).not.toContain(forbidden)
    }
    const handles = asRecord(gn.handles)
    expect(handles.node).toBe('n1')
    expect(handles.socket).toBe('n1:output:Mesh')
    const catalog = asRecord(gn.catalog)
    expect(catalog.query).toBe('Grid')
    expect(catalog.total).toBe(1)
    const hits = catalog.hits as JsonRecord[]
    expect(hits[0]?.id).toBe('GeometryNodeMeshGrid')
    expect(hits[0]?.description).toBe('A grid')
    expect(hits[1]?.description).toBeUndefined()
  })

  it('retains the exact owner-qualified continuation only for valid resource stamps', () => {
    const { adapter } = buildAdapter(envFor('web', FULL_ENABLE))
    const node = `group_input:output:Socket_9@${ID1}:${TARGET.revision}:${TARGET.generation}`
    function rendered(selector: string) {
      const next_inspect = { op: 'modeling_gn_inspect', node: selector }
      const blocks = adapter!.render(gnReceipt({ gn: { tree: TREE, next_inspect } })) as Array<{
        text: string
      }>
      return asRecord(asRecord(JSON.parse(blocks[0].text)).gn).next_inspect
    }
    expect(rendered(node)).toEqual({ op: 'modeling_gn_inspect', node })
    for (const invalid of [node + ':1', node + RAW_PATH, node.replace(ID1, 'owner'), node + '@']) {
      expect(rendered(invalid)).toBeUndefined()
    }
  })

  it('renders bounded instance controls, binding cursors and evaluated samples with closed keys', () => {
    const { adapter } = buildAdapter(envFor('web', FULL_ENABLE))
    function render(op: string, gn: JsonRecord) {
      const blocks = adapter!.render(gnReceipt({ ok: true, gn }, op)) as Array<{ text?: string }>
      return asRecord(asRecord(JSON.parse(blocks[0]?.text ?? '{}')).gn)
    }
    const binding = 'ae1cb551-13ef-4d37-9643-fb86c3562187'
    const users = [4, 5, 6].map((n) => ({ controls: { [binding]: n } }))
    const next_inspect = { op: 'modeling_gn_inspect', node: 'group_input:output:Socket_9' }
    const interfaces = [{ identifier: binding, bpy_identifier: 'Socket_9', binding_changed: true }]
    const inspected = render('modeling_gn_inspect', { users, interfaces, next_inspect })
    expect(inspected.handles).toEqual({ users, interfaces })
    expect(inspected.next_inspect).toEqual(next_inspect)
    const controls = { [binding]: 4, Socket_1: 2.5, 'Socket_3#1': -2 }
    const unsafe = {
      private_key: 1,
      constructor: 2,
      [RAW_PATH]: 3,
      Socket_4: SECRET,
      Socket_5: Number.NaN,
      Socket_6: Number.POSITIVE_INFINITY,
      Socket_7: false,
      Socket_8: { name: 'leak' },
      'Socket_9#x': 42,
      'Socket_10\n': 1,
      'ae1cb551-13ef-1d37-9643-fb86c3562187': 7,
    }
    const report = { realized: { counts: { vertices: 12 } }, totals: { instance_count: 0 } }
    const sample = {
      view: 'evaluated',
      coverage: 'complete',
      digest: 'e'.repeat(64),
      controls,
      report,
    }
    const projected = render('modeling_gn_sample', {
      tree: TREE,
      next_inspect: { ...next_inspect, path: RAW_PATH },
      sample: {
        ...sample,
        controls: { ...controls, ...unsafe },
        report: { ...report, private_blob: SECRET },
        path: RAW_PATH,
      },
    })
    expect(projected.sample).toEqual(sample)
    expect(projected.next_inspect).toEqual(next_inspect)
    const huge = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`Socket_${i}`, i]))
    const bounded = render('modeling_gn_sample', { sample: { ...sample, controls: huge } })
    expect(Object.keys(asRecord(asRecord(bounded.sample).controls))).toHaveLength(24)
    const user = render('modeling_gn_inspect', {
      users: [{ controls: { ...controls, ...unsafe } }],
    })
    expect(asRecord(user.handles).users).toEqual([{ controls }])
  })

  it('renders graph state choices and current interface identifiers without private data', () => {
    const { adapter } = buildAdapter(envFor('web', FULL_ENABLE))
    const properties = [
      { node: 'n1', property: 'node_state', choice: 'REMOVED' },
      { node: 'n1', property: 'n1:input:Vertices X', choice: 'DISCONNECTED' },
    ]
    const gn = {
      edits: { op: 'modeling_gn_property', properties, private_blob: RAW_PATH },
      interfaces: [{ identifier: 'control-id', bpy_identifier: 'Socket_1', private_blob: SECRET }],
    }
    const blocks = adapter!.render(gnReceipt({ ok: true, gn }, 'modeling_gn_inspect')) as Array<{
      text?: string
    }>
    const projected = asRecord(asRecord(JSON.parse(blocks[0]?.text ?? '{}')).gn)
    expect(projected.edits).toEqual({ op: 'modeling_gn_property', properties })
    const edits = {
      op: 'modeling_gn_property',
      inspect: 'modeling_gn_inspect',
      properties: [{ property_from: 'inputs.handle', choice: 'DISCONNECTED' }],
    }
    const catalog = adapter!.render(
      gnReceipt({ ok: true, gn: { edits } }, 'modeling_gn_catalog'),
    ) as Array<{
      text?: string
    }>
    expect(asRecord(asRecord(JSON.parse(catalog[0]?.text ?? '{}')).gn).edits).toEqual(edits)
    expect(asRecord(projected.handles).interfaces).toEqual([
      { identifier: 'control-id', bpy_identifier: 'Socket_1' },
    ])
  })

  it('accepts safe direct domain handles/catalog and leaves non-GN receipts unchanged', () => {
    const { adapter } = buildAdapter(envFor('web', FULL_ENABLE))
    const direct: JsonRecord = {
      ok: true,
      complete: true,
      targets: [TREE],
      handles: { node: 'n1', socket: 'n1:input:Size' },
      catalog: {
        query: 'Grid',
        total: 1,
        hits: [{ id: 'GeometryNodeMeshGrid', label: 'Grid', category: 'geometry' }],
      },
    }
    const directBlocks = adapter!.render(gnReceipt(direct)) as Array<{ text?: string }>
    const directPayload = JSON.parse(directBlocks[0]?.text ?? '{}') as JsonRecord
    const directGn = asRecord(directPayload.gn)
    expect(asRecord(directGn.handles).node).toBe('n1')
    expect((asRecord(directGn.catalog).hits as JsonRecord[])[0]?.id).toBe('GeometryNodeMeshGrid')

    const observeBlocks = adapter!.render(
      gnReceipt({ ...direct, gn: { handles: { node: 'n1' } } }, 'modeling_observe'),
    ) as Array<{ text?: string }>
    const observePayload = JSON.parse(observeBlocks[0]?.text ?? '{}') as JsonRecord
    expect(observePayload.gn).toBeUndefined()
  })
})
