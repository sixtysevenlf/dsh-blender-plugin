/**
 * 1.26 protected base-primitive creation transport fixture tests.
 *
 * Exercises the real rollout selectors, real packaged-readiness gate, generated
 * descriptor, real dsh-tools defineTool/validateJsonSchemaValue validation,
 * real OperatorRegistry/Invoker and the existing adapter/kernel transport
 * wiring with a fake gateway client. It does not start Blender or a real
 * Gateway and is not real dual-end or real Blender evidence.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  defineTool,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ParameterSchemaSpec,
  type ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import { EXEC_CTX } from '../../../../src/contracts/exec-context.js'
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
  resolveKernelReadiness,
  type KernelReadinessOptions,
} from '../../../../src/modeling/operators/kernel-transport.js'
import type { OperatorContext, OperatorHandler } from '../../../../src/modeling/operators/types.js'
import {
  modelingMatrix,
  operatorSelectors,
  workflowSelectors,
} from '../../../../src/modeling/rollout.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'

type JsonRecord = Record<string, unknown>

interface ToolView {
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const OP = 'modeling_box_create'
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const OBJECT = { id: ID1, kind: 'object', revision: 1, generation: 0 }
const MESH = { id: ID2, kind: 'mesh', revision: 1, generation: 0 }
const OBS_DIGEST = 'a'.repeat(64)
const GRAPH_PREFIX = 'modeling_gn_'
const SESSION_ID = 'user-gui:inst-1'
const INSTANCE_ID = 'inst-1'
const BOX_INPUT: JsonRecord = {
  length_mm: 2300,
  width_mm: 1050,
  height_mm: 360,
  persistence: 'bake',
}
const PLACED_BOX: JsonRecord = { ...BOX_INPUT, x_mm: -250, y_mm: 10, z_mm: 12.5, name: 'Body' }
const FULL_ENABLE = ['4.1', '4.2', '4.9', '4.10', '8.3']
const KERNEL_ENABLE = ['4.1', '4.2', '4.9', '4.10']

const descriptors = new Map<string, (typeof MODELING_ACTION_DESCRIPTORS)[number]>(
  MODELING_ACTION_DESCRIPTORS.map((entry) => [entry.op, entry] as const),
)
const P_OPS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) =>
    entry.owner === 'P' &&
    entry.tier === 'blender-session' &&
    (entry.effect === 'read' || entry.effect === 'write'),
).map((entry) => entry.op)
const BOX_INDEX = MODELING_ACTION_DESCRIPTORS.findIndex((entry) => entry.op === OP)
const NEW_SCENE_OPS: string[] = MODELING_ACTION_DESCRIPTORS.filter(
  (entry, index) => index > BOX_INDEX && entry.owner === 'P' && entry.tier === 'blender-session',
).map((entry) => entry.op)
const BASE_OPS = P_OPS.filter(
  (op) =>
    !op.startsWith(GRAPH_PREFIX) &&
    op !== 'modeling_evaluate' &&
    op !== OP &&
    !NEW_SCENE_OPS.includes(op),
)
const GRAPH_OPS = P_OPS.filter((op) => op.startsWith(GRAPH_PREFIX))
const IMMEDIATE_OPS = NEW_SCENE_OPS.filter(
  (op) =>
    !op.startsWith('modeling_effect_') &&
    !op.startsWith('modeling_join_') &&
    !op.startsWith('modeling_mesh_') &&
    !op.startsWith('modeling_sculpt_'),
)
const PRIMITIVE_OPS = [OP, ...IMMEDIATE_OPS]
const WITHOUT_BOX = P_OPS.filter((op) => op !== OP)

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
  version: unknown = ALPHA2,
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
    description: 'primitive transport fixture tool',
    parameters,
    output: { schema, render: () => [] },
    execute: async (args: unknown, exec?: unknown) => execute(args, exec),
  } as never) as unknown as ToolView
}

function creationDomain(input: JsonRecord = BOX_INPUT): JsonRecord {
  const length = Number(input.length_mm ?? 2300) / 1000
  const width = Number(input.width_mm ?? 1050) / 1000
  const height = Number(input.height_mm ?? 360) / 1000
  const center = [
    Number(input.x_mm ?? 0) / 1000,
    Number(input.y_mm ?? 0) / 1000,
    Number(input.z_mm ?? 0) / 1000,
  ]
  const half = [length / 2, width / 2, height / 2]
  const bounds = {
    min: center.map((value, axis) => value - half[axis]),
    max: center.map((value, axis) => value + half[axis]),
    size: [length, width, height],
  }
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence: 'bake',
    targets: [],
    affected: [OBJECT, MESH],
    observations: [
      {
        target: OBJECT,
        view: 'evaluated',
        revisions: { [ID1]: 1, [ID2]: 1 },
        digest: OBS_DIGEST,
        coverage: 'complete',
        data: {
          space: 'world',
          counts: { vertices: 8, edges: 12, faces: 6, triangles: 12 },
          bounds,
          empty: false,
        },
      },
    ],
    artifacts: [{ id: 'obs-' + ID1, kind: 'observation', reference: OBS_DIGEST }],
    failure: null,
    created: {
      kind: 'box',
      object: OBJECT,
      mesh: MESH,
      name: typeof input.name === 'string' ? input.name : null,
      parameters: { length, width, height, location: center },
    },
  }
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
  readonly includeComment?: boolean
  readonly includeGraphRoute?: boolean
  readonly boxEffect?: string
}

function defaultEffects(ops: readonly string[]): Record<string, string> {
  return Object.fromEntries(ops.map((op) => [op, descriptors.get(op)?.effect ?? 'read']))
}

function sampleDispatch(options: FakeKernelOptions = {}): string {
  const implemented = options.implemented ?? P_OPS
  const effects = options.effects ?? defaultEffects(P_OPS)
  if (options.boxEffect !== undefined) effects[OP] = options.boxEffect
  const quote = options.quote ?? '"'
  const tuple = implemented.map((op) => '    ' + quote + op + quote + ',').join('\n')
  const entries = Object.entries(effects)
    .map(([op, effect]) => '    ' + quote + op + quote + ': ' + quote + effect + quote + ',')
    .join('\n')
  const lines = [
    '"""Primitive dispatch fixture."""',
    'from .. import intents, modifier_stack, observe, resources',
    'from . import guarded_write',
    'from . import migration',
  ]
  if (options.includeComment) lines.push('# "modeling_box_create"')
  if (options.includeGraphRoute !== false) {
    lines.push('from ..gn import actions', 'from ..gn import guard')
  }
  lines.push(
    'IMPLEMENTED_ACTIONS = (',
    tuple,
    ')',
    'EXPECTED_EFFECTS = {',
    entries,
    '}',
    'def bound_call(context, *, evaluation=None):',
    '    pass',
    'def execute(op, value):',
    '    if effect == "read":',
    '        result = actions.execute_read(op, value)',
    '    else:',
    '        result = guard.execute_write(op, value, trusted)',
    '    if op == "modeling_evaluate":',
    '        result = action.execute_read(value, evaluation_context=bound)',
    '    result = migration.execute(op, value, trusted)',
    '    return value',
  )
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
      if (normalized.endsWith('actions/create_primitive.py')) {
        return 'def handle_box(args, context=None, *, scene=None):\n    return {}\n'
      }
      if (normalized.endsWith('/gn/actions.py')) {
        return 'def execute_read(op, value):\n    return {"ok": True}\n'
      }
      if (normalized.endsWith('/gn/guard.py')) {
        return 'def execute_write(op, value, trusted):\n    return {"ok": True}\n'
      }
      if (normalized.endsWith('/evaluation/action.py')) {
        return 'def execute_read(value, *, scene=None, evaluation_context=None):\n    return {}\n'
      }
      if (normalized.endsWith('actions/migration.py')) {
        return [
          'from . import protected_effects, protected_immediate, protected_join, protected_adapters',
          'def execute(op, value, trusted, *, scene=None):',
          '    if op.startswith("modeling_effect_"):',
          '        return protected_effects.execute(op, value, trusted, scene=scene)',
          '    if op.startswith("modeling_join_"):',
          '        return protected_join.execute(op, value, trusted, scene=scene)',
          '    if op.startswith("modeling_mesh_") or op.startswith("modeling_sculpt_"):',
          '        return protected_adapters.execute(op, value, trusted, scene=scene)',
          '    return protected_immediate.execute(op, value, trusted, scene=scene)',
          '',
        ].join('\n')
      }
      if (normalized.includes('actions/protected_')) {
        return 'def execute(op, value, trusted, *, scene=None):\n    return {}\n'
      }
      if (normalized.endsWith('kernel/kit.py')) {
        return 'def api_optional(address):\n    return None\ndef api(value, *args, **kwargs):\n    return None\n'
      }
      return ''
    },
  }
}

function issueEvidence(op: string) {
  const descriptor = descriptors.get(op)
  if (!descriptor) throw new Error('missing descriptor ' + op)
  const issued = issueKernelRouteEvidence({
    op,
    route: 'fixture.primitive.route',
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

function contextFor(role: 'main' | 'sub' = 'main'): OperatorContext {
  return {
    caller: { id: role === 'main' ? 'agent-main' : 'agent-sub', role },
    session: { id: 'sess-1', active: true, authorized: true },
    scope: { id: 'sess-1', kind: 'exclusive' },
    checkpoint: null,
  }
}

function domainFor(op: string, input: JsonRecord): JsonRecord {
  if (op === OP) return creationDomain(input)
  const descriptor = descriptors.get(op)
  if (descriptor?.effect === 'read') {
    const target = input.target && typeof input.target === 'object' ? input.target : null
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
  const target = input.target && typeof input.target === 'object' ? asRecord(input.target) : null
  if (!target)
    return {
      ok: false,
      committed: false,
      failure: { code: 'unsupported', scene_changed: false, recovery: 'rejected_before_write' },
    }
  return {
    ok: true,
    committed: true,
    complete: true,
    targets: [target],
    affected: [{ ...target, revision: Number(target.revision) + 1 }],
    observations: [],
    artifacts: [],
    failure: null,
  }
}

function buildAdapter(
  environment: NodeJS.ProcessEnv,
  profile: 'web' | 'desktop' = 'web',
  role: 'main' | 'sub' = 'main',
) {
  const registry = createOperatorRegistry()
  const handlers: Record<string, ReturnType<typeof vi.fn>> = {}
  for (const op of P_OPS) {
    const spy = vi.fn(async (input: JsonRecord) => domainFor(op, input))
    handlers[op] = spy
    registry.register(op, spy as unknown as OperatorHandler)
  }
  const evidence = P_OPS.map(issueEvidence)
  const invoker = createOperatorInvoker(registry)
  const provider = (() => contextFor(role)) as KernelOperatorContextProvider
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

function execMain(): JsonRecord {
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

function fakeGatewayBinding(actImpl: (body: JsonRecord) => JsonRecord) {
  const calls: Array<{ path: string; body: unknown }> = []
  const binding = {
    client: {
      async requestJson(request: { path: string; body?: unknown }) {
        calls.push({ path: request.path, body: request.body })
        if (request.path === '/lease') {
          return {
            ok: true,
            value: {
              ok: true,
              sessions: [
                { id: SESSION_ID, kind: 'user-gui', status: 'ready', instanceId: INSTANCE_ID },
              ],
            },
          }
        }
        if (request.path === '/act') {
          return { ok: true, value: { ok: true, op: OP, result: actImpl(asRecord(request.body)) } }
        }
        return { ok: false, failure: { code: 'unexpected_path' } }
      },
    },
    ensureReady: async () => ({ ok: true }),
    endpoint: () => ({
      port: 29877,
      host: '127.0.0.1',
      baseUrl: 'http://127.0.0.1:29877',
      protocol: 'http:',
    }),
    supervisor: {} as never,
  } as unknown as GatewayBinding
  return { binding, calls }
}

describe('primitiveActions rollout selector', () => {
  const routes = [() => 'legacy', () => 'candidate'] as const

  it('is an independent frozen exact alpha.2 selector over 8.3 and kernel prerequisites', () => {
    for (const target of ['web', 'desktop'] as const) {
      const selectors = workflowSelectors(target, {})
      expect(Object.isFrozen(selectors)).toBe(true)
      expect(typeof selectors.primitiveActions).toBe('function')
      expect(selectors.primitiveActions.length).toBe(2)
      expect(selectors.primitiveActions(...routes)).toBe('legacy')
      const other = target === 'web' ? 'desktop' : 'web'
      const full = envFor(target, FULL_ENABLE)
      expect(workflowSelectors(target, full).primitiveActions(...routes)).toBe('candidate')
      expect(workflowSelectors(other, full).primitiveActions(...routes)).toBe('legacy')
      for (const omitted of FULL_ENABLE) {
        const partial = envFor(
          target,
          FULL_ENABLE.filter((slice) => slice !== omitted),
        )
        expect(workflowSelectors(target, partial).primitiveActions(...routes), omitted).toBe(
          'legacy',
        )
      }
      for (const version of [
        '0.4.0-alpha.1',
        '0.4.0-alpha.3',
        '0.4.0-alpha.2+local',
        '0.4.0-alpha.2 ',
      ]) {
        expect(
          workflowSelectors(target, envFor(target, FULL_ENABLE, version)).primitiveActions(
            ...routes,
          ),
          version,
        ).toBe('legacy')
      }
      expect(
        workflowSelectors(target, envFor(target, [...FULL_ENABLE, '3.1'])).primitiveActions(
          ...routes,
        ),
      ).toBe('legacy')
    }
    const env: NodeJS.ProcessEnv = {}
    const select = workflowSelectors('web', env).primitiveActions
    expect(select(...routes)).toBe('legacy')
    env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: [...FULL_ENABLE] } })
    expect(select(...routes)).toBe('candidate')
    delete env[KEY]
    expect(select(...routes)).toBe('legacy')
    const row = modelingMatrix.slices.find((entry) => entry.id === '8.3')
    expect(row?.versions).toEqual({
      web: ['0.4.0-alpha.1', '0.4.0-alpha.2'],
      desktop: ['0.4.0-alpha.1', '0.4.0-alpha.2'],
    })
    expect(row?.defaultEnabled).toBe(false)
  })

  it('never opens primitive creation from 5.10, 6.9 or 4.10 alone', () => {
    const routes2 = [() => 'legacy', () => 'candidate'] as const
    for (const enable of [
      KERNEL_ENABLE,
      [...KERNEL_ENABLE, '5.10'],
      [...KERNEL_ENABLE, '3.6', '3.7', '6.9'],
      [...KERNEL_ENABLE, '5.10', '6.9'],
    ]) {
      const s = workflowSelectors('web', envFor('web', enable))
      expect(s.primitiveActions(...routes2), enable.join(',')).toBe('legacy')
    }
    const kernelOnly = workflowSelectors('web', envFor('web', KERNEL_ENABLE))
    expect(kernelOnly.kernelActions(...routes2)).toBe('candidate')
    const graph = workflowSelectors('web', envFor('web', [...KERNEL_ENABLE, '5.10']))
    expect(graph.graphActions(...routes2)).toBe('candidate')
    expect(graph.primitiveActions(...routes2)).toBe('legacy')
    const evaluation = workflowSelectors(
      'web',
      envFor('web', [...KERNEL_ENABLE, '3.6', '3.7', '6.9']),
    )
    expect(evaluation.evaluationEvidence(...routes2)).toBe('candidate')
    expect(evaluation.primitiveActions(...routes2)).toBe('legacy')
  })
})

describe('primitive creation readiness', () => {
  it('includes modeling_box_create from the real packaged install only when its files and dispatch are complete', () => {
    const readiness = resolveKernelReadiness()
    expect(readiness.gateway).toBe(true)
    expect(readiness.kernel).toBe(true)
    expect(readiness.ready).toBe(true)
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
    const migrationInstalled =
      [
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
      ].every((relative) => existsSync(path.resolve(domain, relative))) &&
      dispatchText.includes('from . import migration') &&
      /migration\.execute\(op,\s*value,\s*trusted\)/.test(dispatchText)
    const expected = [
      ...P_OPS.filter(
        (op) => !NEW_SCENE_OPS.includes(op) && (op !== OP || (creationFiles && creationDeclared)),
      ),
      ...(migrationInstalled ? NEW_SCENE_OPS : []),
    ]
    expect(readiness.ops).toEqual(expected)
  })

  it('requires every creation file and strict double-quoted dispatch declarations', () => {
    expect(resolveKernelReadiness(fakeReadiness()).ops).toEqual(P_OPS)
    for (const component of ['decision_context', 'decision_grants', 'assess', 'action']) {
      const missing = `evaluation/${component}.py`
      expect(resolveKernelReadiness(fakeReadiness({ missing: [missing] })).ops, missing).toEqual(
        P_OPS.filter((name) => name !== 'modeling_evaluate'),
      )
    }
    for (const missing of [
      'actions/create_primitive.py',
      'immediate/primitives.py',
      'immediate/common.py',
      'immediate/mesh_ops.py',
    ]) {
      const partial = resolveKernelReadiness(fakeReadiness({ missing: [missing] }))
      expect(partial.kernel, missing).toBe(true)
      expect(partial.ready, missing).toBe(true)
      const hiddenImmediate = [
        'immediate/primitives.py',
        'immediate/common.py',
        'immediate/mesh_ops.py',
      ].includes(missing)
        ? IMMEDIATE_OPS
        : []
      expect(partial.ops, missing).toEqual(
        WITHOUT_BOX.filter((op) => !hiddenImmediate.includes(op)),
      )
      expect(partial.ops, missing).not.toContain(OP)
    }
    expect(resolveKernelReadiness(fakeReadiness({ boxEffect: 'read' })).ops).not.toContain(OP)
    expect(
      resolveKernelReadiness(
        fakeReadiness({ implemented: WITHOUT_BOX, effects: defaultEffects(WITHOUT_BOX) }),
      ).ops,
    ).not.toContain(OP)
    const singleQuoted = resolveKernelReadiness(fakeReadiness({ quote: "'" }))
    expect(singleQuoted.kernel).toBe(true)
    expect(singleQuoted.ops).not.toContain(OP)
    expect(singleQuoted.ops).toEqual(BASE_OPS)
    const commentSpoof = resolveKernelReadiness(
      fakeReadiness({
        includeComment: true,
        implemented: WITHOUT_BOX,
        effects: defaultEffects(WITHOUT_BOX),
      }),
    )
    expect(commentSpoof.ops).not.toContain(OP)
    expect(commentSpoof.ops).toContain('modeling_observe')
    const missingBase = resolveKernelReadiness(
      fakeReadiness({ missing: ['actions/guarded_write.py'] }),
    )
    expect(missingBase.kernel).toBe(false)
    expect(missingBase.ops).toEqual([])
  })
})

describe('primitive creation exposure and rechecks', () => {
  it('exposes modeling_box_create only with exact alpha.2, cumulative 8.3 and kernel prerequisites', () => {
    const cases: Array<[readonly string[], string[], boolean]> = [
      [KERNEL_ENABLE, BASE_OPS, false],
      [[...KERNEL_ENABLE, '5.10'], [...BASE_OPS, ...GRAPH_OPS], false],
      [[...KERNEL_ENABLE, '3.6', '3.7', '6.9'], [...BASE_OPS, 'modeling_evaluate'], false],
      [FULL_ENABLE, [...BASE_OPS, ...PRIMITIVE_OPS], true],
      [
        [...KERNEL_ENABLE, '3.6', '3.7', '5.10', '6.9', '8.3'],
        [...BASE_OPS, ...GRAPH_OPS, 'modeling_evaluate', ...PRIMITIVE_OPS],
        true,
      ],
    ]
    for (const [enable, expectedOps, exposed] of cases) {
      const { adapter, handlers } = buildAdapter(envFor('web', enable))
      expect(adapter?.ops, enable.join(',')).toEqual(expectedOps)
      expect(adapter?.kernel?.legalOps(), enable.join(',')).toEqual(expectedOps)
      const parameters = JSON.stringify(adapter?.kernel?.parameters())
      expect(parameters.includes('"' + OP + '"'), enable.join(',')).toBe(exposed)
      expect(handlers[OP], enable.join(',')).not.toHaveBeenCalled()
    }
    const desktopOff = buildAdapter(envFor('web', FULL_ENABLE), 'desktop')
    expect(desktopOff.adapter).toBeUndefined()
    const desktopOn = buildAdapter(envFor('desktop', FULL_ENABLE), 'desktop')
    expect(desktopOn.adapter?.ops).toContain(OP)
    const legacy = buildAdapter(envFor('web', FULL_ENABLE, '0.4.0-alpha.1'))
    expect(legacy.adapter).toBeUndefined()
    const alpha3 = buildAdapter(envFor('web', FULL_ENABLE, '0.4.0-alpha.3'))
    expect(alpha3.adapter).toBeUndefined()
  })

  it('rechecks the switch on the next call and never calls the handler after closing', async () => {
    const env = envFor('web', FULL_ENABLE)
    const { adapter, handlers } = buildAdapter(env)
    const tool = defineTestTool(
      adapter!.kernel!.parameters(),
      adapter!.kernel!.outputSchema(),
      (args, exec) => adapter!.invoke(asRecord(args), exec),
    )
    const call = (modeling: JsonRecord = BOX_INPUT, session_id: unknown = 'sess-1') =>
      tool.execute({ op: OP, modeling, session_id }, {})
    const first = asRecord(await call())
    expect(first.ok).toBe(true)
    expect(handlers[OP]).toHaveBeenCalledTimes(1)
    env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: KERNEL_ENABLE } })
    const closed = asRecord(await call())
    expect(closed.ok).toBe(false)
    expect(asRecord(closed.failure).code).toBe('unsupported')
    expect(handlers[OP]).toHaveBeenCalledTimes(1)
    env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: FULL_ENABLE } })
    const restored = asRecord(await call(PLACED_BOX))
    expect(restored.ok).toBe(true)
    expect(handlers[OP]).toHaveBeenCalledTimes(2)
  })

  it('passes exact SDK validation and executes creation receipts for main and sub callers', async () => {
    for (const role of ['main', 'sub'] as const) {
      const env = envFor('web', FULL_ENABLE)
      const { adapter, handlers } = buildAdapter(env, 'web', role)
      const tool = defineTestTool(
        adapter!.kernel!.parameters(),
        adapter!.kernel!.outputSchema(),
        (args, exec) => adapter!.invoke(asRecord(args), exec),
      )
      const props = asRecord(asRecord(tool.parameters).properties)
      const enumOps = asRecord(props.op).enum as string[]
      expect(enumOps).toContain(OP)
      const modeling = asRecord(props.modeling)
      const branches = (modeling.oneOf as unknown[]).map(asRecord)
      const boxBranch = branches.find((branch) => String(branch.description).includes(OP))
      expect(boxBranch, role).toBeDefined()
      expect(boxBranch?.additionalProperties).toBe(false)
      expect(violations(tool.parameters, { op: OP, modeling: BOX_INPUT }), role).toEqual([])
      expect(violations(tool.parameters, { op: OP, modeling: PLACED_BOX }), role).toEqual([])
      for (const bad of [
        { length_mm: 10, width_mm: 10, height_mm: 10, persistence: 'keep_live' },
        { length_mm: 10, width_mm: 10, height_mm: 10 },
        { ...BOX_INPUT, target: OBJECT },
        { ...BOX_INPUT, owner: 'main' },
        { ...BOX_INPUT, scope: 'exclusive' },
        { ...BOX_INPUT, caller: 'self' },
        { ...BOX_INPUT, x_mm: '1' },
      ]) {
        expect(violations(tool.parameters, { op: OP, modeling: bad }), role).not.toEqual([])
      }
      for (const bad of [
        { length_mm: 0, width_mm: 10, height_mm: 10, persistence: 'bake' },
        { length_mm: -1, width_mm: 10, height_mm: 10, persistence: 'bake' },
        { length_mm: 10, width_mm: 10, height_mm: 0, persistence: 'bake' },
      ]) {
        const rejected = asRecord(
          await tool.execute({ op: OP, modeling: bad, session_id: 'sess-1' }, {}),
        )
        expect(rejected.ok, role).toBe(false)
        expect(asRecord(rejected.failure).code, role).toBe('invalid_params')
      }
      expect(handlers[OP], role).not.toHaveBeenCalled()
      expect(
        violations(tool.parameters, {
          op: 'modeling_bevel_add',
          modeling: { target: OBJECT, width_mm: 1, persistence: 'keep_live' },
        }),
      ).not.toEqual([])
      const result = asRecord(
        await tool.execute({ op: OP, modeling: PLACED_BOX, session_id: 'sess-1' }, {}),
      )
      expect(result.ok, role).toBe(true)
      expect(result.persistence, role).toBe('bake')
      expect(result.targets, role).toEqual([])
      expect(result.affected, role).toEqual([OBJECT, MESH])
      expect(result.summary, role).toEqual({
        ok: true,
        op: OP,
        persistence: 'bake',
        targets: 0,
        affected: 2,
        observations: 1,
        artifacts: 1,
        failure: null,
      })
      expect(violations(tool.output.schema, result), role).toEqual([])
      expect(handlers[OP], role).toHaveBeenCalledTimes(1)
    }
  })

  it('requires an explicit session_id for creation before dispatch', async () => {
    const env = envFor('web', FULL_ENABLE)
    const { adapter, handlers } = buildAdapter(env)
    const tool = defineTestTool(
      adapter!.kernel!.parameters(),
      adapter!.kernel!.outputSchema(),
      (args, exec) => adapter!.invoke(asRecord(args), exec),
    )
    const missing = asRecord(await tool.execute({ op: OP, modeling: BOX_INPUT }, {}))
    expect(missing.ok).toBe(false)
    expect(asRecord(missing.failure).code).toBe('session_required')
    const malformed = asRecord(
      await tool.execute({ op: OP, modeling: BOX_INPUT, session_id: 'bad session!' }, {}),
    )
    expect(malformed.ok).toBe(false)
    expect(asRecord(malformed.failure).code).toBe('invalid_params')
    expect(handlers[OP]).not.toHaveBeenCalled()
  })
})

describe('primitive kernel transport wiring', () => {
  it('routes creation through /act with session_id, exclusive write scope and bake intent', async () => {
    const env = envFor('web', FULL_ENABLE)
    const gateway = fakeGatewayBinding((body) =>
      creationDomain(asRecord(asRecord(body.modeling).input)),
    )
    const binding = createKernelTransportBinding({
      binding: gateway.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: fakeReadiness(),
    })
    expect(binding?.ops).toContain(OP)
    expect(binding?.kernel?.legalOps()).toContain(OP)
    const exec = execMain()
    const result = await EXEC_CTX.run(
      {
        caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
        signal: new AbortController().signal,
      },
      () => binding!.invoke({ op: OP, modeling: PLACED_BOX, session_id: SESSION_ID }, exec),
    )
    const receipt = asRecord(result)
    expect(receipt.ok).toBe(true)
    expect(receipt.targets).toEqual([])
    expect(receipt.affected).toEqual([OBJECT, MESH])
    expect(receipt.persistence).toBe('bake')
    const act = gateway.calls.find((entry) => entry.path === '/act')
    expect(act).toBeDefined()
    expect(act?.body).toEqual({
      modeling: { version: 1, op: OP, input: PLACED_BOX },
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
      py: true,
      write_scope: 'exclusive',
    })
  })

  it('hides creation when install is incomplete or the switch closes on the next call', async () => {
    const env = envFor('web', FULL_ENABLE)
    const incomplete = fakeGatewayBinding(() => creationDomain())
    const missingBinding = createKernelTransportBinding({
      binding: incomplete.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: fakeReadiness({
        missing: ['actions/create_primitive.py', 'immediate/mesh_ops.py'],
      }),
    })
    expect(missingBinding?.ops).not.toContain(OP)
    const missingCall = asRecord(
      await missingBinding!.invoke(
        { op: OP, modeling: BOX_INPUT, session_id: SESSION_ID },
        execMain(),
      ),
    )
    expect(missingCall.ok).toBe(false)
    expect(incomplete.calls.filter((entry) => entry.path === '/act')).toHaveLength(0)

    const complete = fakeGatewayBinding(() => creationDomain())
    const binding = createKernelTransportBinding({
      binding: complete.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: fakeReadiness(),
    })
    const exec = execMain()
    const run = (args: JsonRecord) =>
      EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () => binding!.invoke(args, exec),
      )
    const missingSession = asRecord(await run({ op: OP, modeling: BOX_INPUT }))
    expect(missingSession.ok).toBe(false)
    expect(asRecord(missingSession.failure).code).toBe('session_required')
    expect(complete.calls.filter((entry) => entry.path === '/act')).toHaveLength(0)
    const ok = asRecord(await run({ op: OP, modeling: BOX_INPUT, session_id: SESSION_ID }))
    expect(ok.ok).toBe(true)
    expect(complete.calls.filter((entry) => entry.path === '/act')).toHaveLength(1)
    env[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: [...KERNEL_ENABLE, '5.10', '6.9'] },
    })
    const closed = asRecord(await run({ op: OP, modeling: BOX_INPUT, session_id: SESSION_ID }))
    expect(closed.ok).toBe(false)
    expect(asRecord(closed.failure).code).toBe('unsupported')
    expect(complete.calls.filter((entry) => entry.path === '/act')).toHaveLength(1)
    const wrongSession = asRecord(
      await run({ op: OP, modeling: BOX_INPUT, session_id: 'user-gui:missing' }),
    )
    expect(wrongSession.ok).toBe(false)
    expect(complete.calls.filter((entry) => entry.path === '/act')).toHaveLength(1)
  })
})
