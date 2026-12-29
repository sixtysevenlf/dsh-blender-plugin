/**
 * 1.30 migrated scene-action transport fixture tests.
 *
 * Exercises the real rollout selectors, real packaged-readiness gate, generated
 * descriptors, real dsh-tools defineTool/validateJsonSchemaValue validation,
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
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'

type JsonRecord = Record<string, unknown>

interface ToolView {
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const BOX_OP = 'modeling_box_create'
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const ID3 = '33333333-4444-4555-8666-777777777777'
const RES = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const MOD = { id: ID2, kind: 'modifier', revision: 2, generation: 0 }
const CUT = { id: ID3, kind: 'object', revision: 1, generation: 0 }
const SECRET = 'sk-live-secret-1234567890'
const RAW_PATH = 'C:\\Users\\secret\\car.blend'
const SESSION_ID = 'user-gui:inst-1'
const INSTANCE_ID = 'inst-1'
const KERNEL_ENABLE = ['4.1', '4.2', '4.9', '4.10'] as const

const descriptors = MODELING_ACTION_DESCRIPTORS as readonly {
  op: string
  owner: string
  tier: string
  effect: string
  roles: readonly string[]
}[]
const descriptorMap = new Map(descriptors.map((entry) => [entry.op, entry]))
const BOX_INDEX = descriptors.findIndex((entry) => entry.op === BOX_OP)
const P_OPS = descriptors
  .filter(
    (entry) =>
      entry.owner === 'P' &&
      entry.tier === 'blender-session' &&
      (entry.effect === 'read' || entry.effect === 'write'),
  )
  .map((entry) => entry.op)
const BASE_OPS = descriptors
  .filter(
    (entry, index) =>
      index < BOX_INDEX &&
      entry.owner === 'P' &&
      entry.tier === 'blender-session' &&
      entry.op !== 'modeling_evaluate' &&
      !entry.op.startsWith('modeling_gn_'),
  )
  .map((entry) => entry.op)
const GRAPH_OPS = descriptors
  .filter((entry) => entry.owner === 'P' && entry.op.startsWith('modeling_gn_'))
  .map((entry) => entry.op)
const NEW_SCENE_OPS = descriptors
  .filter(
    (entry, index) => index > BOX_INDEX && entry.owner === 'P' && entry.tier === 'blender-session',
  )
  .map((entry) => entry.op)
const EFFECT_OPS = NEW_SCENE_OPS.filter((op) => op.startsWith('modeling_effect_'))
const JOIN_OPS = NEW_SCENE_OPS.filter((op) => op.startsWith('modeling_join_'))
const MESH_OPS = NEW_SCENE_OPS.filter((op) => op.startsWith('modeling_mesh_'))
const SCULPT_OPS = NEW_SCENE_OPS.filter((op) => op.startsWith('modeling_sculpt_'))
const IMMEDIATE_OPS = NEW_SCENE_OPS.filter(
  (op) =>
    !op.startsWith('modeling_effect_') &&
    !op.startsWith('modeling_join_') &&
    !op.startsWith('modeling_mesh_') &&
    !op.startsWith('modeling_sculpt_'),
)
const PRIMITIVE_OPS = [BOX_OP, ...IMMEDIATE_OPS]
const PURE_OPS = descriptors
  .filter((entry) => entry.owner === 'C' && entry.tier === 'pure-compute')
  .map((entry) => entry.op)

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
    description: 'migration transport fixture tool',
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

const MIGRATION_DEFAULT = `from . import protected_effects, protected_immediate, protected_join, protected_adapters

def execute(op, value, trusted, *, scene=None):
    if op.startswith("modeling_effect_"):
        return protected_effects.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_join_"):
        return protected_join.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_mesh_") or op.startswith("modeling_sculpt_"):
        return protected_adapters.execute(op, value, trusted, scene=scene)
    return protected_immediate.execute(op, value, trusted, scene=scene)
`
const PROTECTED_DEFAULT = `def execute(op, value, trusted, *, scene=None):
    return {}
`
const KIT_DEFAULT = `def api_optional(address):
    return None

def api(value, *args, **kwargs):
    return None
`
const MIGRATION_FILES = [
  'actions/migration.py',
  'actions/protected_effects.py',
  'actions/protected_immediate.py',
  'actions/protected_join.py',
  'actions/protected_adapters.py',
  'effects/__init__.py',
  'effects/spec.py',
  'effects/args.py',
  'effects/handlers.py',
  'immediate/__init__.py',
  'immediate/common.py',
  'immediate/primitives.py',
  'immediate/cut.py',
  'immediate/finish.py',
  'immediate/mesh_ops.py',
  'immediate/compensation.py',
  'immediate/join.py',
  'adapters/mesh_fix.py',
  'adapters/sculpt.py',
  '../kernel/kit.py',
] as const

interface FakeKernelOptions {
  readonly missing?: readonly string[]
  readonly implemented?: readonly string[]
  readonly effects?: Record<string, string>
  readonly quote?: '"' | "'"
  readonly includeMigrationRoute?: boolean
  readonly includeMigrationComment?: boolean
  readonly migrationSource?: string
  readonly sources?: Record<string, string>
}

function defaultEffects(ops: readonly string[]): Record<string, string> {
  return Object.fromEntries(ops.map((op) => [op, descriptorMap.get(op)?.effect ?? 'read']))
}

function sampleDispatch(options: FakeKernelOptions = {}): string {
  const implemented = options.implemented ?? P_OPS
  const effects = options.effects ?? defaultEffects(P_OPS)
  const quote = options.quote ?? '"'
  const tuple = implemented.map((op) => '    ' + quote + op + quote + ',').join('\n')
  const entries = Object.entries(effects)
    .map(([op, effect]) => '    ' + quote + op + quote + ': ' + quote + effect + quote + ',')
    .join('\n')
  const lines = [
    '"""Migration dispatch fixture."""',
    'from .. import intents, modifier_stack, observe, resources',
    'from . import guarded_write',
  ]
  if (options.includeMigrationComment) {
    lines.push('# from . import migration')
    lines.push('# result = migration.execute(op, value, trusted)')
  }
  if (options.includeMigrationRoute !== false) lines.push('from . import migration')
  lines.push(
    'IMPLEMENTED_ACTIONS = (',
    tuple,
    ')',
    'EXPECTED_EFFECTS = {',
    entries,
    '}',
    'def bound_call(context):',
    '    pass',
    'def execute(op, value):',
  )
  if (options.includeMigrationRoute !== false) {
    lines.push('    result = migration.execute(op, value, trusted)')
  }
  lines.push('    return value')
  return lines.join('\n')
}

function normalizePath(file: string): string {
  return file.replace(/\\/g, '/')
}

function fakeReadiness(options: FakeKernelOptions = {}): KernelReadinessOptions {
  const missing = (options.missing ?? []).map((entry) =>
    normalizePath(entry)
      .replace(/^\/+/, '')
      .replace(/^(?:\.\.\/)+/, ''),
  )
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
      if (normalized.endsWith('actions/migration.py')) {
        return options.migrationSource ?? MIGRATION_DEFAULT
      }
      for (const [suffix, source] of Object.entries(options.sources ?? {})) {
        if (normalized.endsWith(suffix)) return source
      }
      if (normalized.includes('actions/protected_')) return PROTECTED_DEFAULT
      if (normalized.endsWith('kernel/kit.py')) return KIT_DEFAULT
      return '# dependency\n'
    },
  }
}

function issueEvidence(op: string) {
  const descriptor = descriptorMap.get(op)
  if (!descriptor) throw new Error('missing descriptor ' + op)
  const issued = issueKernelRouteEvidence({
    op,
    route: 'fixture.migration.route',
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
  const descriptor = descriptorMap.get(op)
  if (descriptor?.effect === 'read') {
    const targets = Array.isArray(input.targets)
      ? input.targets
      : input.target && typeof input.target === 'object'
        ? [input.target]
        : []
    return {
      ok: true,
      committed: false,
      complete: true,
      targets,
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
      complete: false,
      targets: [],
      affected: [],
      failure: { code: 'unsupported', scene_changed: false, recovery: 'rejected_before_write' },
    }
  const result: JsonRecord = {
    ok: true,
    committed: true,
    complete: true,
    targets: [target],
    affected: [{ ...target, revision: Number(target.revision) + 1 }],
    observations: [],
    artifacts: [],
    failure: null,
  }
  if (input.persistence === 'keep_live' || input.persistence === 'bake') {
    result.persistence = input.persistence
  }
  return result
}

function buildAdapter(environment: NodeJS.ProcessEnv, profile: 'web' | 'desktop' = 'web') {
  const registry = createOperatorRegistry()
  const handlers: Record<string, ReturnType<typeof vi.fn>> = {}
  for (const op of P_OPS) {
    const spy = vi.fn(async (input: JsonRecord) => domainFor(op, input))
    handlers[op] = spy
    registry.register(op, spy as unknown as OperatorHandler)
  }
  const evidence = P_OPS.map(issueEvidence)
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

function fakeGatewayBinding(replyFor: (path: string, body: JsonRecord) => JsonRecord) {
  const calls: Array<{ path: string; body: unknown }> = []
  const binding = {
    client: {
      async requestJson(request: { path: string; body?: unknown }) {
        const pathText = request.path
        calls.push({ path: pathText, body: request.body })
        if (pathText === '/lease') {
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
        if (pathText === '/plan' || pathText === '/act') {
          const body = asRecord(request.body)
          const modeling = asRecord(body.modeling)
          const op = String(modeling.op)
          return { ok: true, value: { ok: true, op, result: replyFor(pathText, body) } }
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

describe('migrated scene descriptors and independent selectors', () => {
  it('groups generated descriptors into 7 effects, 13 immediate, 1 join, 2 mesh and 3 sculpt plus 6 pure compute', () => {
    expect(BASE_OPS).toHaveLength(9)
    expect(GRAPH_OPS).toHaveLength(11)
    expect(P_OPS).toHaveLength(48)
    expect(EFFECT_OPS).toHaveLength(7)
    expect(IMMEDIATE_OPS).toHaveLength(13)
    expect(JOIN_OPS).toEqual(['modeling_join_world_space'])
    expect(MESH_OPS).toHaveLength(2)
    expect(SCULPT_OPS).toHaveLength(3)
    expect(NEW_SCENE_OPS).toHaveLength(26)
    expect(PURE_OPS).toHaveLength(6)
    for (const op of NEW_SCENE_OPS) {
      expect(descriptorMap.get(op)?.owner, op).toBe('P')
      expect(descriptorMap.get(op)?.tier, op).toBe('blender-session')
    }
    for (const op of PURE_OPS) {
      expect(descriptorMap.get(op)?.owner, op).toBe('C')
      expect(descriptorMap.get(op)?.tier, op).toBe('pure-compute')
      expect(descriptorMap.get(op)?.effect, op).toBe('read')
    }
  })
})

describe('migrated scene adapter gating', () => {
  const selected = (enable: readonly string[]) => {
    const enabled = new Set<string>([...BASE_OPS, ...enable])
    return P_OPS.filter((op) => enabled.has(op))
  }

  it.each(['web', 'desktop'] as const)(
    'exposes each migrated slice only when its own switch and kernel prerequisites are enabled on %s',
    (profile) => {
      const other = profile === 'web' ? 'desktop' : 'web'
      const cases: Array<[string[], string[]]> = [
        [[...KERNEL_ENABLE], [...BASE_OPS]],
        [[...KERNEL_ENABLE, '8.2'], selected([...EFFECT_OPS])],
        [[...KERNEL_ENABLE, '8.3'], selected([...PRIMITIVE_OPS])],
        [[...KERNEL_ENABLE, '8.4'], selected([...JOIN_OPS])],
        [[...KERNEL_ENABLE, '8.5'], selected([...MESH_OPS])],
        [[...KERNEL_ENABLE, '8.6'], selected([...SCULPT_OPS])],
        [
          [...KERNEL_ENABLE, '8.2', '8.4', '8.6'],
          selected([...EFFECT_OPS, ...JOIN_OPS, ...SCULPT_OPS]),
        ],
        [
          [...KERNEL_ENABLE, '8.2', '8.3', '8.4', '8.5', '8.6'],
          selected([...EFFECT_OPS, ...PRIMITIVE_OPS, ...JOIN_OPS, ...MESH_OPS, ...SCULPT_OPS]),
        ],
      ]
      for (const [enable, expected] of cases) {
        const env = envFor(profile, enable)
        const { adapter, handlers } = buildAdapter(env, profile)
        expect(adapter?.ops, enable.join(',')).toEqual(expected)
        expect(adapter?.kernel?.legalOps(), enable.join(',')).toEqual(expected)
        const parameters = JSON.stringify(adapter?.kernel?.parameters())
        for (const op of NEW_SCENE_OPS) {
          expect(parameters.includes('"' + op + '"'), op).toBe(expected.includes(op))
        }
        for (const op of P_OPS) expect(handlers[op], op).not.toHaveBeenCalled()
        const otherAdapter = buildAdapter(env, other).adapter
        expect(otherAdapter, enable.join(',')).toBeUndefined()
      }
      for (const slice of ['8.2', '8.4', '8.5', '8.6']) {
        for (const omitted of KERNEL_ENABLE) {
          const partial = envFor(
            profile,
            [...KERNEL_ENABLE, slice].filter((id) => id !== omitted),
          )
          expect(buildAdapter(partial, profile).adapter, slice + '/' + omitted).toBeUndefined()
        }
      }
      for (const version of ['0.4.0-alpha.1', '0.4.0-alpha.3', '0.4.0-alpha.2+local']) {
        expect(
          buildAdapter(envFor(profile, [...KERNEL_ENABLE, '8.2'], version), profile).adapter,
          version,
        ).toBeUndefined()
      }
      expect(
        buildAdapter(envFor(profile, [...KERNEL_ENABLE, '8.2', '3.1']), profile).adapter,
      ).toBeUndefined()
    },
  )

  it('rechecks every migrated slice on the next call and revokes without replay', async () => {
    const cases: Array<{
      slice: string
      op: string
      input: JsonRecord
      success: boolean
    }> = [
      { slice: '8.2', op: 'modeling_effect_list', input: { target: RES }, success: true },
      {
        slice: '8.3',
        op: 'modeling_shade_flat',
        input: { target: RES, persistence: 'bake' },
        success: true,
      },
      {
        slice: '8.4',
        op: 'modeling_join_world_space',
        input: { targets: [RES, CUT], consume_sources: true, persistence: 'bake' },
        success: false,
      },
      {
        slice: '8.5',
        op: 'modeling_mesh_repair',
        input: { target: RES, persistence: 'bake' },
        success: true,
      },
      {
        slice: '8.6',
        op: 'modeling_sculpt_multires',
        input: { target: RES, levels: 2, persistence: 'keep_live' },
        success: true,
      },
    ]
    for (const entry of cases) {
      const env = envFor('web', [...KERNEL_ENABLE, entry.slice])
      const { adapter, handlers } = buildAdapter(env)
      const tool = defineTestTool(
        adapter!.kernel!.parameters(),
        adapter!.kernel!.outputSchema(),
        (args, exec) => adapter!.invoke(asRecord(args), exec),
      )
      const args = { op: entry.op, modeling: entry.input, session_id: 'sess-1' }
      expect(
        violations(tool.parameters, { op: entry.op, modeling: entry.input }),
        entry.op,
      ).toEqual([])
      const first = asRecord(await tool.execute(args, {}))
      if (entry.success) {
        expect(first.ok, entry.op).toBe(true)
        expect(first.op, entry.op).toBe(entry.op)
        expect(handlers[entry.op], entry.op).toHaveBeenCalledTimes(1)
      }
      const before = handlers[entry.op].mock.calls.length
      env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: [...KERNEL_ENABLE] } })
      expect(adapter!.kernel!.legalOps(), entry.op).not.toContain(entry.op)
      const closed = asRecord(await tool.execute(args, {}))
      expect(closed.ok, entry.op).toBe(false)
      expect(asRecord(closed.failure).code, entry.op).toBe('unsupported')
      expect(handlers[entry.op], entry.op).toHaveBeenCalledTimes(before)
      env[KEY] = JSON.stringify({
        web: { version: ALPHA2, enable: [...KERNEL_ENABLE, entry.slice] },
      })
      const restored = asRecord(await tool.execute(args, {}))
      expect(restored.ok, entry.op).toBe(entry.success)
      expect(handlers[entry.op], entry.op).toHaveBeenCalledTimes(before + 1)
    }
  })
})

describe('migrated scene readiness', () => {
  it('exposes only real installed modules and never hides existing base actions when migration is absent', () => {
    const readiness = resolveKernelReadiness()
    expect(readiness.gateway).toBe(true)
    expect(readiness.kernel).toBe(true)
    expect(readiness.ready).toBe(true)
    for (const op of BASE_OPS) expect(readiness.ops, op).toContain(op)
    const domain = path.dirname(path.dirname(kernelDispatchPath()))
    const dispatchText = existsSync(kernelDispatchPath())
      ? readFileSync(kernelDispatchPath(), 'utf8')
      : ''
    const filesPresent = MIGRATION_FILES.every((relative) =>
      existsSync(path.resolve(domain, relative)),
    )
    const routed =
      dispatchText.includes('from . import migration') &&
      /migration\.execute\(op,\s*value,\s*trusted\)/.test(dispatchText)
    const expectedNew = filesPresent && routed ? NEW_SCENE_OPS : []
    expect(readiness.ops.filter((op) => NEW_SCENE_OPS.includes(op))).toEqual(expectedNew)
  })

  it('includes all migrated categories only when dispatch, migration routing, protected modules and dependencies exist', () => {
    const ready = resolveKernelReadiness(fakeReadiness())
    expect(ready.gateway).toBe(true)
    expect(ready.kernel).toBe(true)
    expect(ready.ready).toBe(true)
    expect(ready.ops).toEqual([...BASE_OPS, BOX_OP, ...NEW_SCENE_OPS])
    for (const op of NEW_SCENE_OPS) expect(ready.ops).toContain(op)
  })

  it('hides only the category whose module or dependency is missing while keeping base and other categories', () => {
    const cases: Array<[string, string[]]> = [
      ['actions/protected_effects.py', EFFECT_OPS],
      ['effects/spec.py', EFFECT_OPS],
      ['effects/handlers.py', EFFECT_OPS],
      ['actions/protected_immediate.py', IMMEDIATE_OPS],
      ['immediate/compensation.py', IMMEDIATE_OPS],
      ['immediate/primitives.py', IMMEDIATE_OPS],
      ['actions/protected_join.py', JOIN_OPS],
      ['immediate/join.py', JOIN_OPS],
      ['actions/protected_adapters.py', [...MESH_OPS, ...SCULPT_OPS]],
      ['adapters/mesh_fix.py', [...MESH_OPS, ...SCULPT_OPS]],
      ['../kernel/kit.py', [...MESH_OPS, ...SCULPT_OPS]],
      ['actions/migration.py', NEW_SCENE_OPS],
    ]
    for (const [missing, hidden] of cases) {
      const partial = resolveKernelReadiness(fakeReadiness({ missing: [missing] }))
      expect(partial.kernel, missing).toBe(true)
      expect(partial.ready, missing).toBe(true)
      for (const op of BASE_OPS) expect(partial.ops, missing + '/' + op).toContain(op)
      for (const op of hidden) expect(partial.ops, missing + '/' + op).not.toContain(op)
      for (const op of NEW_SCENE_OPS.filter((entry) => !hidden.includes(entry))) {
        expect(partial.ops, missing + '/' + op).toContain(op)
      }
    }
  })

  it('rejects single-quoted or commented dispatch entries and spoofed migration routes conservatively', () => {
    const singleQuoted = resolveKernelReadiness(fakeReadiness({ quote: "'" }))
    expect(singleQuoted.kernel).toBe(true)
    expect(singleQuoted.ops).toEqual(BASE_OPS)

    const commentedRoute = resolveKernelReadiness(
      fakeReadiness({ includeMigrationRoute: false, includeMigrationComment: true }),
    )
    expect(commentedRoute.kernel).toBe(true)
    expect(commentedRoute.ops).not.toContain(EFFECT_OPS[0])
    expect(commentedRoute.ops).not.toContain(IMMEDIATE_OPS[0])
    for (const op of BASE_OPS) expect(commentedRoute.ops, op).toContain(op)

    const missingRoute = resolveKernelReadiness(fakeReadiness({ includeMigrationRoute: false }))
    expect(missingRoute.ops.filter((op) => NEW_SCENE_OPS.includes(op))).toEqual([])
    expect(missingRoute.ops).toContain(BASE_OPS[0])

    const commentOnlyImpl = resolveKernelReadiness(
      fakeReadiness({
        implemented: P_OPS.filter((op) => !EFFECT_OPS.includes(op)),
        effects: defaultEffects(P_OPS.filter((op) => !EFFECT_OPS.includes(op))),
      }),
    )
    for (const op of EFFECT_OPS) expect(commentOnlyImpl.ops, op).not.toContain(op)
    for (const op of IMMEDIATE_OPS) expect(commentOnlyImpl.ops, op).toContain(op)

    const tampered = {
      ...defaultEffects(P_OPS),
      modeling_effect_add: 'read',
    }
    const tamperedReady = resolveKernelReadiness(fakeReadiness({ effects: tampered }))
    expect(tamperedReady.ops).not.toContain('modeling_effect_add')
    expect(tamperedReady.ops).toContain('modeling_effect_list')
  })

  it('requires real execute signatures, migration category routing and a non-stub provider', () => {
    const commentedExecute = resolveKernelReadiness(
      fakeReadiness({
        sources: {
          'actions/protected_effects.py':
            '# def execute(op, value, trusted, *, scene=None):\n"""def execute(op, value, trusted, *, scene=None):"""\n',
        },
      }),
    )
    expect(commentedExecute.ops).not.toContain('modeling_effect_list')
    expect(commentedExecute.ops).toContain('modeling_shade_flat')

    const wrongSignature = resolveKernelReadiness(
      fakeReadiness({
        sources: {
          'actions/protected_immediate.py': 'def execute(op, value, trusted):\n    return {}\n',
        },
      }),
    )
    expect(wrongSignature.ops).not.toContain('modeling_shade_flat')
    expect(wrongSignature.ops).toContain('modeling_effect_list')

    const commentedRouting = resolveKernelReadiness(
      fakeReadiness({
        migrationSource: `from . import protected_effects, protected_immediate, protected_join, protected_adapters

def execute(op, value, trusted, *, scene=None):
    # return protected_effects.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_join_"):
        return protected_join.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_mesh_") or op.startswith("modeling_sculpt_"):
        return protected_adapters.execute(op, value, trusted, scene=scene)
    return protected_immediate.execute(op, value, trusted, scene=scene)
`,
      }),
    )
    expect(commentedRouting.ops).not.toContain('modeling_effect_list')
    expect(commentedRouting.ops).toContain('modeling_join_world_space')
    expect(commentedRouting.ops).toContain('modeling_shade_flat')

    const stubProvider = resolveKernelReadiness(
      fakeReadiness({
        sources: { 'kernel/kit.py': '"""stub"""\n' },
      }),
    )
    const noFixedApi = resolveKernelReadiness(
      fakeReadiness({
        sources: { 'kernel/kit.py': 'def helper():\n    pass\n' },
      }),
    )
    for (const op of [...MESH_OPS, ...SCULPT_OPS]) {
      expect(noFixedApi.ops, op).not.toContain(op)
    }
    expect(noFixedApi.ops).toContain('modeling_effect_list')
    for (const op of [...MESH_OPS, ...SCULPT_OPS]) expect(stubProvider.ops, op).not.toContain(op)
    for (const op of [...EFFECT_OPS, ...IMMEDIATE_OPS, ...JOIN_OPS]) {
      expect(stubProvider.ops, op).toContain(op)
    }
    for (const op of BASE_OPS) expect(stubProvider.ops, op).toContain(op)
  })
})

describe('migrated scene kernel transport wiring', () => {
  it('routes enabled migrated reads and writes through the trusted gateway contract and revokes dynamically', async () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2', '8.3', '8.4', '8.5', '8.6'])
    const gateway = fakeGatewayBinding((_path, body) => {
      const modeling = asRecord(body.modeling)
      return domainFor(String(modeling.op), asRecord(modeling.input))
    })
    const binding = createKernelTransportBinding({
      binding: gateway.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: fakeReadiness(),
    })
    expect(binding?.ops).toEqual([...BASE_OPS, BOX_OP, ...NEW_SCENE_OPS])
    expect(binding?.kernel?.legalOps()).toEqual([...BASE_OPS, BOX_OP, ...NEW_SCENE_OPS])
    const exec = execMain()
    const run = (args: JsonRecord) =>
      EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () => binding!.invoke(args, exec),
      )
    const listed = asRecord(
      await run({ op: 'modeling_effect_list', modeling: { target: RES }, session_id: SESSION_ID }),
    )
    expect(listed.ok).toBe(true)
    expect(listed.op).toBe('modeling_effect_list')
    const planCall = gateway.calls.find((entry) => entry.path === '/plan')
    expect(planCall?.body).toEqual({
      modeling: { version: 1, op: 'modeling_effect_list', input: { target: RES } },
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
    })
    const shaded = asRecord(
      await run({
        op: 'modeling_shade_flat',
        modeling: { target: RES, persistence: 'bake' },
        session_id: SESSION_ID,
      }),
    )
    expect(shaded.ok).toBe(true)
    expect(shaded.persistence).toBe('bake')
    const actCall = gateway.calls.find((entry) => entry.path === '/act')
    expect(actCall?.body).toEqual({
      modeling: {
        version: 1,
        op: 'modeling_shade_flat',
        input: { target: RES, persistence: 'bake' },
      },
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
      py: true,
      write_scope: 'exclusive',
    })
    env[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: [...KERNEL_ENABLE, '8.3'] },
    })
    const before = gateway.calls.length
    const withdrawn = asRecord(
      await run({ op: 'modeling_effect_list', modeling: { target: RES }, session_id: SESSION_ID }),
    )
    expect(withdrawn.ok).toBe(false)
    expect(asRecord(withdrawn.failure).code).toBe('unsupported')
    expect(gateway.calls.length).toBe(before)
    const stillWorks = asRecord(
      await run({
        op: 'modeling_shade_flat',
        modeling: { target: RES, persistence: 'bake' },
        session_id: SESSION_ID,
      }),
    )
    expect(stillWorks.ok).toBe(true)
  })

  it('keeps base transport working when migration modules are absent', async () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2', '8.3'])
    const gateway = fakeGatewayBinding((_path, body) => {
      const modeling = asRecord(body.modeling)
      return domainFor(String(modeling.op), asRecord(modeling.input))
    })
    const binding = createKernelTransportBinding({
      binding: gateway.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: fakeReadiness({ missing: ['actions/migration.py'] }),
    })
    expect(binding?.ops).toEqual([...BASE_OPS, BOX_OP])
    expect(binding?.ops).not.toContain('modeling_effect_list')
    const exec = execMain()
    const result = asRecord(
      await EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () =>
          binding!.invoke(
            { op: 'modeling_effect_list', modeling: { target: RES }, session_id: SESSION_ID },
            exec,
          ),
      ),
    )
    expect(result.ok).toBe(false)
    expect(['invalid_params', 'unsupported']).toContain(asRecord(result.failure).code)
    expect(
      gateway.calls.filter((entry) => entry.path === '/plan' || entry.path === '/act'),
    ).toHaveLength(0)
  })
})

describe('migrated scene safe presentation', () => {
  function receipt(domain: JsonRecord, op = 'modeling_effect_list'): JsonRecord {
    return {
      version: 1,
      ok: true,
      op,
      targets: [RES],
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

  it('projects only bounded safe migration facts and never echoes secrets, paths or raw blobs', () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2'])
    const { adapter } = buildAdapter(env)
    const domain: JsonRecord = {
      ok: true,
      committed: false,
      complete: true,
      targets: [RES],
      affected: [],
      observations: [],
      artifacts: [],
      failure: null,
      effect: 'bevel',
      count: 1,
      modifier: MOD,
      stack: [
        {
          modifier: MOD,
          effect: 'bevel',
          type: 'BEVEL',
          enabled: true,
          supported: true,
          parameters: { secret: SECRET, raw_path: RAW_PATH },
          bad_path: RAW_PATH,
          bad_secret: SECRET,
          bad_control: 'bad\nvalue',
        },
        {
          modifier: { id: 'bad', kind: 'object', revision: 1, generation: 0 },
          effect: 'x'.repeat(300),
        },
      ],
      private_blob: { secret: SECRET, raw_path: RAW_PATH },
      bad_path: RAW_PATH,
      bad_secret: SECRET,
    }
    const blocks = adapter!.render(receipt(domain)) as Array<{ type: string; text?: string }>
    const payload = JSON.parse(blocks[0]?.text ?? '{}') as JsonRecord
    const migration = asRecord(payload.migration)
    expect(migration.effect).toBe('bevel')
    expect(migration.count).toBe(1)
    expect(asRecord(migration.modifier)).toEqual(MOD)
    const stack = migration.stack as JsonRecord[]
    expect(stack).toHaveLength(1)
    expect(stack[0]).toMatchObject({
      modifier: MOD,
      effect: 'bevel',
      type: 'BEVEL',
      enabled: true,
      supported: true,
    })
    const text = JSON.stringify(payload)
    for (const forbidden of [
      SECRET,
      'sk-live-secret',
      RAW_PATH,
      'Users',
      'private_blob',
      'bad_path',
      'bad_secret',
      'bad_control',
      'parameters',
      'bad\nvalue',
    ]) {
      expect(text, forbidden).not.toContain(forbidden)
    }
    expect(text.length).toBeLessThan(4000)
  })

  it('leaves non-migration and malformed receipts unchanged without throwing', () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2'])
    const { adapter } = buildAdapter(env)
    const domain: JsonRecord = {
      ok: true,
      stack: [{ modifier: MOD, effect: 'bevel', enabled: true }],
      private_blob: { secret: SECRET },
    }
    const observeBlocks = adapter!.render(receipt(domain, 'modeling_observe')) as Array<{
      text?: string
    }>
    const observe = JSON.parse(observeBlocks[0]?.text ?? '{}') as JsonRecord
    expect(observe.migration).toBeUndefined()

    const boxBlocks = adapter!.render(
      receipt({ ...domain, created: { object: RES } }, BOX_OP),
    ) as Array<{ text?: string }>
    expect((JSON.parse(boxBlocks[0]?.text ?? '{}') as JsonRecord).migration).toBeUndefined()

    for (const bad of [null, 'text', [], { ok: false, stack: [MOD] }, { ok: true, stack: 'bad' }]) {
      const rendered = adapter!.render(receipt(bad as unknown as JsonRecord)) as Array<{
        text?: string
      }>
      const payload = JSON.parse(rendered[0]?.text ?? '{}') as JsonRecord
      expect(payload.migration === undefined || typeof payload.migration === 'object').toBe(true)
      expect(JSON.stringify(payload)).not.toContain(SECRET)
    }
  })
})
