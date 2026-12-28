/**
 * 1.4 kernel P SDK authorization fixture.
 *
 * This file is an integration host fixture only: it uses the real dsh-tools
 * defineTool validation, the real 4.1 OperatorRegistry/Invoker and the real
 * adapter/selector code with a minimal trusted context provider. It does not
 * start Blender, a Gateway, a real DSH process, or a real Web/Desktop host;
 * no claim of real dual-end or real Blender evidence is made here.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  defineTool,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ParameterSchemaSpec,
  type ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import { createFakeContext } from '../../../helpers/fake-context.js'
import { pkgPath } from '../../../helpers/pkg.js'
import {
  revokeKernelRouteEvidence,
  issueKernelRouteEvidence,
} from '../../../../src/contracts/modeling-op.js'
import type { HostContext } from '../../../../src/host/context.js'
import {
  createOperatorAdapter,
  type KernelContextRequest,
  type KernelOperatorContextProvider,
} from '../../../../src/modeling/operators/adapters.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import type { OperatorContext, OperatorHandler } from '../../../../src/modeling/operators/types.js'
import {
  operatorSelectors,
  workflowSelectors,
  type WorkflowSelectors,
} from '../../../../src/modeling/rollout.js'
import { createTaskInvokerBridge } from '../../../../src/modeling/tasks/invoker-bridge.js'
import type { ModelingOpBinding } from '../../../../src/tools/op/index.js'
import { renderOpValue } from '../../../../src/tools/op/present.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  TOOL_PARAM_SCHEMAS,
} from '../../../../shared/protocol/tool-surface.generated.js'

type Profile = 'web' | 'desktop'
type JsonRecord = Record<string, unknown>
type HandlerSpy = ReturnType<typeof vi.fn>

interface ToolView {
  name: string
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

interface TrustedFixture {
  profile: Profile
  caller: { id: string; role: 'main' | 'sub' }
  sessions: Record<string, { id: string; active: boolean; authorized: boolean }>
  scope: OperatorContext['scope']
  checkpoint: OperatorContext['checkpoint']
}

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const P_OPS = [
  'modeling_observe',
  'modeling_modifier_list',
  'modeling_bevel_add',
  'modeling_bevel_set',
  'modeling_modifier_move',
  'modeling_modifier_enable',
  'modeling_modifier_remove',
  'modeling_modifier_bake',
  'modeling_boolean_add',
] as const
const HOST_OPS = [
  'modeling_task_read',
  'modeling_task_create',
  'modeling_task_assign',
  'modeling_task_progress',
  'modeling_task_evidence',
  'modeling_task_complete',
  'modeling_task_reopen',
  'modeling_task_revise',
] as const
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const ID3 = '33333333-4444-4555-8666-777777777777'
const RES = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const MOD = { id: ID2, kind: 'modifier', revision: 2, generation: 0 }
const CUT = { id: ID3, kind: 'object', revision: 1, generation: 0 }
const SHA = 'a'.repeat(64)
const SECRET = 'sk-live-secret-1234567890'
const RAW_PATH = 'C:\\Users\\secret\\car.blend'
const BASE_ENUM = (TOOL_PARAM_SCHEMAS.blender_op as unknown as { op: { enum: readonly string[] } })
  .op.enum
const descriptors = new Map<string, (typeof MODELING_ACTION_DESCRIPTORS)[number]>(
  MODELING_ACTION_DESCRIPTORS.map((entry) => [entry.op, entry]),
)
const VALID_CHECKPOINT = {
  id: 'cp-1',
  verified: true,
  identity: 'identity-1',
  digest: SHA,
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

function envFor(profile: Profile, enable: readonly string[], version = ALPHA2): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version, enable: [...enable] } }) }
}

function issueEvidence(op: string, route = 'fixture.kernel.route') {
  const descriptor = descriptors.get(op)
  if (!descriptor) throw new Error('missing descriptor ' + op)
  const result = issueKernelRouteEvidence({
    op,
    route,
    version: 1,
    owner: descriptor.owner,
    tier: descriptor.tier,
    effect: descriptor.effect,
    roles: [...descriptor.roles],
    receiptVersion: 1,
  })
  if (!result.ok) throw new Error('evidence rejected: ' + op + ' ' + result.code)
  return result.evidence
}

function fixtureFor(profile: Profile, overrides: Partial<TrustedFixture> = {}): TrustedFixture {
  return {
    profile,
    caller: { id: 'agent-main', role: 'main' },
    sessions: {
      'sess-1': { id: 'sess-1', active: true, authorized: true },
      'sess-inactive': { id: 'sess-inactive', active: false, authorized: true },
      'sess-unauthorized': { id: 'sess-unauthorized', active: true, authorized: false },
    },
    scope: { id: 'scope-1', kind: 'exclusive' },
    checkpoint: null,
    ...overrides,
  }
}

function providerFor(fixture: TrustedFixture): KernelOperatorContextProvider {
  const requests: KernelContextRequest[] = []
  const provider = ((request: KernelContextRequest) => {
    requests.push(request)
    const exec = request.exec as { fixture?: TrustedFixture } | undefined
    const trusted = exec?.fixture
    if (!trusted || trusted.profile !== fixture.profile) return null
    if (request.sessionId === null) {
      return {
        caller: trusted.caller,
        session: null,
        scope: trusted.scope,
        checkpoint: trusted.checkpoint,
      }
    }
    const session = trusted.sessions[request.sessionId]
    if (!session) return null
    return {
      caller: trusted.caller,
      session,
      scope: trusted.scope,
      checkpoint: trusted.checkpoint,
    }
  }) as KernelOperatorContextProvider & { requests: KernelContextRequest[] }
  provider.requests = requests
  return provider
}

function domainFor(op: string, input: JsonRecord): JsonRecord {
  if (op === 'modeling_observe') {
    const targets = input.targets as JsonRecord[]
    const view = String(input.view)
    return {
      ok: true,
      complete: true,
      targets,
      observations: targets.map((target) => ({
        target,
        view,
        revisions: { [String(target.id)]: Number(target.revision) },
        digest: SHA,
        coverage: 'complete',
        data: { raw: 'PRIVATE_OBSERVATION_DATA' },
      })),
      artifacts: [{ id: 'art-1', kind: 'receipt', reference: 'ref-1' }],
      private_blob: { secret: SECRET, raw_path: RAW_PATH },
    }
  }
  if (op === 'modeling_modifier_list') {
    const target = input.target as JsonRecord
    return { ok: true, complete: true, targets: [target], modifiers: [] }
  }
  const target = input.target as JsonRecord
  const affected: JsonRecord[] = [{ ...target, revision: Number(target.revision) + 1 }]
  if (op === 'modeling_boolean_add' && input.consume_cutter === true) {
    const cutter = input.cutter as JsonRecord
    affected.push({ ...cutter, revision: Number(cutter.revision) + 1 })
  }
  const persistence = input.persistence
  const result: JsonRecord = { ok: true, committed: true, targets: [target], affected }
  if (persistence === 'keep_live' || persistence === 'bake') result.persistence = persistence
  return result
}

function registryWithHandlers(): {
  registry: ReturnType<typeof createOperatorRegistry>
  handlers: Record<string, HandlerSpy>
} {
  const registry = createOperatorRegistry()
  const handlers: Record<string, HandlerSpy> = {}
  for (const op of P_OPS) {
    const spy = vi.fn(async (input: JsonRecord) => domainFor(op, input))
    handlers[op] = spy
    registry.register(op, spy as unknown as OperatorHandler)
  }
  return { registry, handlers }
}

function defineTestTool(
  parameters: ParameterSchemaSpec,
  schema: ValueSchemaSpec,
  execute: (args: unknown, exec?: unknown) => Promise<unknown> | unknown,
): ToolView {
  return defineTool({
    name: 'blender_op',
    description: 'kernel authorization fixture tool',
    parameters,
    output: { schema, render: () => [] },
    execute: async (args: unknown, exec?: unknown) => execute(args, exec),
  } as never) as unknown as ToolView
}

function sampleArgs(op: string, sessionId: string | null = 'sess-1'): JsonRecord {
  const modeling: JsonRecord =
    op === 'modeling_observe'
      ? { targets: [RES], view: 'base' }
      : op === 'modeling_modifier_list'
        ? { target: RES }
        : op === 'modeling_bevel_add'
          ? { target: RES, width_mm: 1.5, segments: 2, angle_deg: 30, persistence: 'keep_live' }
          : op === 'modeling_bevel_set'
            ? { target: RES, modifier: MOD, width_mm: 1.5 }
            : op === 'modeling_modifier_move'
              ? { target: RES, modifier: MOD, index: 0 }
              : op === 'modeling_modifier_enable'
                ? { target: RES, modifier: MOD, enabled: true }
                : op === 'modeling_modifier_remove'
                  ? { target: RES, modifier: MOD }
                  : op === 'modeling_modifier_bake'
                    ? { target: RES, modifier: MOD, persistence: 'bake' }
                    : {
                        target: RES,
                        cutter: CUT,
                        operation: 'difference',
                        persistence: 'keep_live',
                      }
  const args: JsonRecord = { op, modeling }
  if (sessionId !== null) args.session_id = sessionId
  return args
}

function buildKernelTool(
  profile: Profile,
  env: NodeJS.ProcessEnv,
  evidence: readonly unknown[],
  fixture: TrustedFixture,
): {
  registry: ReturnType<typeof createOperatorRegistry>
  handlers: Record<string, HandlerSpy>
  adapter: ModelingOpBinding
  tool: ToolView
  fixture: TrustedFixture
  provider: KernelOperatorContextProvider
  invokeH: ReturnType<typeof vi.fn>
  kernelInvoke: ReturnType<typeof vi.fn>
} {
  const { registry, handlers } = registryWithHandlers()
  const invoker = createOperatorInvoker(registry)
  const kernelInvoke = vi.fn(async (op: string, input: unknown, context: OperatorContext) =>
    invoker.invoke(op, input, context),
  )
  const invokeH = vi.fn(async (op: string, _input: unknown, _exec: unknown) =>
    invoker.invoke(op, {}, { caller: { id: 'agent-main', role: 'main' } }),
  )
  const provider = providerFor(fixture)
  const adapter = createOperatorAdapter(
    operatorSelectors(profile, env),
    registry,
    invokeH as never,
    {
      workflow: workflowSelectors(profile, env) as WorkflowSelectors,
      evidence,
      context: provider,
      invoke: kernelInvoke as never,
    },
  )
  if (!adapter) throw new Error('kernel adapter was not created')
  const kernel = adapter.kernel
  if (!kernel) throw new Error('kernel binding surface missing')
  const tool = defineTestTool(kernel.parameters(), kernel.outputSchema(), (args, exec) =>
    adapter.invoke(args as JsonRecord, exec),
  )
  return { registry, handlers, adapter, tool, fixture, provider, invokeH, kernelInvoke }
}

describe('kernel P action authorization fixture', () => {
  it.each(['web', 'desktop'] as const)(
    'keeps kernel actions closed by default and never registers P in production wiring (%s)',
    async (profile) => {
      const other: Profile = profile === 'web' ? 'desktop' : 'web'
      const evidence = P_OPS.map((op) => issueEvidence(op))
      const fixture = fixtureFor(profile)
      const { registry, handlers } = registryWithHandlers()
      const invoker = createOperatorInvoker(registry)
      const kernelInvoke = vi.fn(async (op: string, input: unknown, context: OperatorContext) =>
        invoker.invoke(op, input, context),
      )
      const plans: NodeJS.ProcessEnv[] = [
        {},
        { [KEY]: 'not-json' },
        envFor(profile, ['4.1', '4.2']),
        envFor(profile, ['4.1', '4.2', '4.9']),
        envFor(profile, ['4.1', '4.2', '4.10']),
        envFor(profile, ['4.1', '4.2', '4.9', '4.10'], '0.4.0-alpha.1'),
        envFor(profile, ['4.1', '4.2', '4.9', '4.10'], '0.4.0-alpha.3'),
        envFor(profile, ['4.1', '4.2', '4.9', '4.10', '3.1']),
        envFor(other, ['4.1', '4.2', '4.9', '4.10']),
      ]
      for (const env of plans) {
        const adapter = createOperatorAdapter(operatorSelectors(profile, env), registry, vi.fn(), {
          workflow: workflowSelectors(profile, env),
          evidence,
          context: providerFor(fixture),
          invoke: kernelInvoke as never,
        })
        expect(adapter, JSON.stringify(env)).toBeUndefined()
      }
      const enabled = envFor(profile, ['4.1', '4.2', '4.9', '4.10'])
      expect(
        createOperatorAdapter(operatorSelectors(profile, enabled), registry, vi.fn()),
      ).toBeUndefined()

      const partialRegistry = createOperatorRegistry()
      for (const op of P_OPS) {
        if (op === 'modeling_observe') continue
        partialRegistry.register(op, handlers[op] as unknown as OperatorHandler)
      }
      const partial = createOperatorAdapter(
        operatorSelectors(profile, enabled),
        partialRegistry,
        vi.fn(),
        {
          workflow: workflowSelectors(profile, enabled),
          evidence,
          context: providerFor(fixture),
          invoke: kernelInvoke as never,
        },
      )
      expect(partial?.ops).toEqual(P_OPS.filter((op) => op !== 'modeling_observe'))
      expect(partial?.kernel?.legalOps()).not.toContain('modeling_observe')
      expect(JSON.stringify(partial?.kernel?.parameters())).not.toContain('"modeling_observe"')
      expect(handlers.modeling_observe).not.toHaveBeenCalled()

      const fake = createFakeContext()
      Object.assign(fake.ctx, { profileContext: { name: profile } })
      const home = pkgPath('temp', 'test-artifacts', 'kernel-authorization-home')
      const bridge = createTaskInvokerBridge(
        fake.ctx as unknown as HostContext,
        home,
        operatorSelectors(profile, envFor(profile, ['4.1', '4.2', '3.6', '3.7', '4.9', '4.10'])),
      )
      expect(bridge?.ops).toEqual([...HOST_OPS])
      expect(bridge?.ops.some((op) => (P_OPS as readonly string[]).includes(op))).toBe(false)
      expect(fake.events.filter((event) => event.startsWith('tool:'))).toEqual([])
      expect(kernelInvoke).not.toHaveBeenCalled()
    },
  )

  it.each(['web', 'desktop'] as const)(
    'allows only trusted test-route evidence through real defineTool validation and Invoker context (%s)',
    async (profile) => {
      const env = envFor(profile, ['4.1', '4.2', '4.9', '4.10'])
      const evidence = P_OPS.map((op) => issueEvidence(op))
      const fixture = fixtureFor(profile)
      const setup = buildKernelTool(profile, env, evidence, fixture)
      const props = asRecord(asRecord(setup.tool.parameters).properties)
      const enumOps = asRecord(props.op).enum as string[]
      expect(enumOps).toEqual([...BASE_ENUM, ...P_OPS])
      expect(setup.adapter.ops).toEqual([...P_OPS])
      const exec = { fixture, callId: 'call-1' }
      const observeArgs = sampleArgs('modeling_observe')
      const observe = asRecord(await setup.tool.execute(observeArgs, exec))
      expect(observe.version).toBe(1)
      expect(observe.ok).toBe(true)
      expect(observe.op).toBe('modeling_observe')
      expect(observe.failure).toBeNull()
      expect(violations(setup.tool.output.schema, observe)).toEqual([])
      expect(setup.handlers.modeling_observe).toHaveBeenCalledTimes(1)
      const observeCall = setup.handlers.modeling_observe.mock.calls[0]
      expect(observeCall[0]).toEqual({ targets: [RES], view: 'base' })
      expect(asRecord(asRecord(observeCall[1]).caller)).toEqual({
        id: 'agent-main',
        role: 'main',
      })
      expect(asRecord(asRecord(observeCall[1]).session)).toEqual({
        id: 'sess-1',
        active: true,
        authorized: true,
      })
      expect(asRecord(observe.domain).private_blob).toBeDefined()
      const rendered = JSON.stringify(
        renderOpValue(observeArgs, observe, setup.adapter, [...P_OPS]),
      )
      expect(rendered).toContain('modeling_observe')
      for (const secret of [SECRET, RAW_PATH, 'PRIVATE_OBSERVATION_DATA', 'private_blob']) {
        expect(rendered).not.toContain(secret)
      }

      const bevelArgs = sampleArgs('modeling_bevel_set')
      const bevel = asRecord(await setup.tool.execute(bevelArgs, exec))
      expect(bevel.ok).toBe(true)
      expect(violations(setup.tool.output.schema, bevel)).toEqual([])
      expect(setup.handlers.modeling_bevel_set).toHaveBeenCalledTimes(1)

      fixture.caller = { id: 'sub-1', role: 'sub' }
      fixture.scope = { id: 'scope-2', kind: 'resources', resources: [ID1, ID2] }
      const listed = asRecord(await setup.tool.execute(sampleArgs('modeling_modifier_list'), exec))
      expect(listed.ok).toBe(true)
      expect(violations(setup.tool.output.schema, listed)).toEqual([])
      expect(asRecord(setup.handlers.modeling_modifier_list.mock.calls[0][1]).caller).toEqual({
        id: 'sub-1',
        role: 'sub',
      })
      const subWrite = asRecord(await setup.tool.execute(sampleArgs('modeling_bevel_set'), exec))
      expect(subWrite.ok).toBe(true)
      expect(violations(setup.tool.output.schema, subWrite)).toEqual([])

      fixture.scope = { id: 'scope-1', kind: 'exclusive' }
      const noSession = asRecord(
        await setup.tool.execute(sampleArgs('modeling_modifier_list', null), exec),
      )
      expect(noSession.ok).toBe(false)
      expect(asRecord(noSession.failure).code).toBe('session_required')
      expect(violations(setup.tool.output.schema, noSession)).toEqual([])
      expect(setup.handlers.modeling_modifier_list).toHaveBeenCalledTimes(1)

      const missingOneOf = asRecord(
        await setup.tool.execute(
          {
            op: 'modeling_bevel_set',
            modeling: { target: RES, modifier: MOD },
            session_id: 'sess-1',
          },
          exec,
        ),
      )
      expect(missingOneOf.ok).toBe(false)
      expect(asRecord(missingOneOf.failure).code).toBe('invalid_params')
      expect(violations(setup.tool.output.schema, missingOneOf)).toEqual([])
      expect(setup.handlers.modeling_bevel_set).toHaveBeenCalledTimes(2)

      await expect(
        setup.tool.execute(
          {
            op: 'modeling_observe',
            modeling: { targets: [RES], view: 'base', extra: true },
            session_id: 'sess-1',
          },
          exec,
        ),
      ).rejects.toThrow()
      expect(setup.handlers.modeling_observe).toHaveBeenCalledTimes(1)
      expect(setup.invokeH).not.toHaveBeenCalled()
    },
  )

  it.each(['web', 'desktop'] as const)(
    'rejects forged identity, permissions, sessions and cross-scope writes without handler calls (%s)',
    async (profile) => {
      const other: Profile = profile === 'web' ? 'desktop' : 'web'
      const env = envFor(profile, ['4.1', '4.2', '4.9', '4.10'])
      const evidence = P_OPS.map((op) => issueEvidence(op))
      const fixture = fixtureFor(profile)
      const setup = buildKernelTool(profile, env, evidence, fixture)
      const exec = { fixture, callId: 'call-1' }
      const forgedTop: JsonRecord[] = [
        { agentId: 'forged' },
        { agent_id: 'forged' },
        { role: 'main' },
        { scope: { id: 'forged', kind: 'exclusive' } },
        { authorization: true },
        { authorized: true },
        { permissions: ['write'] },
        { version: 1 },
        { receipt_version: 1 },
        { write_scope: 'exclusive' },
        { trusted_context: {} },
        { decision_grant: {} },
        { user_accepted: true },
        { caller: { id: 'forged', role: 'main' } },
        { session: 'forged-session' },
        { dry_run: true },
      ]
      for (const extra of forgedTop) {
        const args = { ...sampleArgs('modeling_observe'), ...extra }
        const result = asRecord(await setup.tool.execute(args, exec))
        expect(result.ok, JSON.stringify(extra)).toBe(false)
        expect(asRecord(result.failure).code, JSON.stringify(extra)).toBe('invalid_params')
        expect(violations(setup.tool.output.schema, result)).toEqual([])
      }
      for (const extra of [
        { role: 'main' },
        { agent_id: 'forged' },
        { authorization: true },
        { decision_grant: {} },
        { trusted_context: {} },
        { version: 1 },
      ]) {
        const args = {
          op: 'modeling_bevel_set',
          modeling: { target: RES, modifier: MOD, width_mm: 1.5, ...extra },
          session_id: 'sess-1',
        }
        const result = asRecord(await setup.adapter.invoke(args, exec))
        expect(result.ok, JSON.stringify(extra)).toBe(false)
        expect(asRecord(result.failure).code, JSON.stringify(extra)).toBe('invalid_params')
        expect(violations(setup.tool.output.schema, result)).toEqual([])
      }
      const badSessions = ['', 'bad id', 'C:\\secret\\sess', 'sess/../x']
      for (const sessionId of badSessions) {
        const result = asRecord(
          await setup.tool.execute(
            { ...sampleArgs('modeling_observe'), session_id: sessionId },
            exec,
          ),
        )
        expect(result.ok, sessionId).toBe(false)
        expect(asRecord(result.failure).code, sessionId).toBe('invalid_params')
        if (sessionId) expect(JSON.stringify(result)).not.toContain(sessionId)
      }
      const sessionCodes: Array<[string, string]> = [
        ['sess-unknown', 'caller_identity_required'],
        ['sess-inactive', 'session_not_ready'],
        ['sess-unauthorized', 'scope_forbidden'],
        [SECRET, 'caller_identity_required'],
      ]
      for (const [sessionId, code] of sessionCodes) {
        const result = asRecord(
          await setup.tool.execute(
            { op: 'modeling_modifier_list', modeling: { target: RES }, session_id: sessionId },
            exec,
          ),
        )
        expect(result.ok, sessionId).toBe(false)
        expect(asRecord(result.failure).code, sessionId).toBe(code)
        expect(violations(setup.tool.output.schema, result)).toEqual([])
        expect(JSON.stringify(result)).not.toContain(sessionId)
      }
      const crossProfile = asRecord(
        await setup.tool.execute(sampleArgs('modeling_observe'), {
          fixture: fixtureFor(other),
          callId: 'call-other',
        }),
      )
      expect(crossProfile.ok).toBe(false)
      expect(asRecord(crossProfile.failure).code).toBe('caller_identity_required')

      fixture.scope = { id: 'scope-2', kind: 'resources', resources: [ID1] }
      const missingModifier = asRecord(
        await setup.tool.execute(sampleArgs('modeling_bevel_set'), exec),
      )
      expect(missingModifier.ok).toBe(false)
      expect(asRecord(missingModifier.failure).code).toBe('scope_forbidden')
      fixture.scope = null
      const missingScope = asRecord(
        await setup.tool.execute(sampleArgs('modeling_bevel_set'), exec),
      )
      expect(missingScope.ok).toBe(false)
      expect(asRecord(missingScope.failure).code).toBe('scope_forbidden')

      fixture.scope = { id: 'scope-1', kind: 'exclusive' }
      const keepLiveConsume = asRecord(
        await setup.tool.execute(
          {
            op: 'modeling_boolean_add',
            modeling: {
              target: RES,
              cutter: CUT,
              operation: 'difference',
              persistence: 'keep_live',
              consume_cutter: true,
            },
            session_id: 'sess-1',
          },
          exec,
        ),
      )
      expect(keepLiveConsume.ok).toBe(false)
      expect(asRecord(keepLiveConsume.failure).code).toBe('invalid_params')
      const noCheckpoint = asRecord(
        await setup.tool.execute(
          {
            op: 'modeling_boolean_add',
            modeling: {
              target: RES,
              cutter: CUT,
              operation: 'difference',
              persistence: 'bake',
              consume_cutter: true,
            },
            session_id: 'sess-1',
          },
          exec,
        ),
      )
      expect(noCheckpoint.ok).toBe(false)
      expect(asRecord(noCheckpoint.failure).code).toBe('unsupported')
      fixture.checkpoint = { ...VALID_CHECKPOINT, verified: false }
      const badCheckpoint = asRecord(
        await setup.tool.execute(
          {
            op: 'modeling_boolean_add',
            modeling: {
              target: RES,
              cutter: CUT,
              operation: 'difference',
              persistence: 'bake',
              consume_cutter: true,
            },
            session_id: 'sess-1',
          },
          exec,
        ),
      )
      expect(badCheckpoint.ok).toBe(false)
      expect(asRecord(badCheckpoint.failure).code).toBe('unsupported')
      fixture.checkpoint = VALID_CHECKPOINT
      fixture.scope = { id: 'scope-3', kind: 'resources', resources: [ID1] }
      const missingCutterScope = asRecord(
        await setup.tool.execute(
          {
            op: 'modeling_boolean_add',
            modeling: {
              target: RES,
              cutter: CUT,
              operation: 'difference',
              persistence: 'bake',
              consume_cutter: true,
            },
            session_id: 'sess-1',
          },
          exec,
        ),
      )
      expect(missingCutterScope.ok).toBe(false)
      expect(asRecord(missingCutterScope.failure).code).toBe('scope_forbidden')
      expect(Object.values(setup.handlers).every((spy) => spy.mock.calls.length === 0)).toBe(true)

      fixture.scope = { id: 'scope-4', kind: 'resources', resources: [ID1, ID3] }
      const consumeOk = asRecord(
        await setup.tool.execute(
          {
            op: 'modeling_boolean_add',
            modeling: {
              target: RES,
              cutter: CUT,
              operation: 'difference',
              persistence: 'bake',
              consume_cutter: true,
            },
            session_id: 'sess-1',
          },
          exec,
        ),
      )
      expect(consumeOk.ok, JSON.stringify(consumeOk.failure)).toBe(true)
      expect(violations(setup.tool.output.schema, consumeOk)).toEqual([])
      expect(setup.handlers.modeling_boolean_add).toHaveBeenCalledTimes(1)
      fixture.scope = { id: 'scope-5', kind: 'resources', resources: [ID1] }
      const keepOk = asRecord(await setup.tool.execute(sampleArgs('modeling_boolean_add'), exec))
      expect(keepOk.ok).toBe(true)
      expect(violations(setup.tool.output.schema, keepOk)).toEqual([])
      expect(setup.handlers.modeling_boolean_add).toHaveBeenCalledTimes(2)
      expect(setup.invokeH).not.toHaveBeenCalled()
    },
  )

  it.each(['web', 'desktop'] as const)(
    'revokes evidence and selectors dynamically without replay and keeps H path unchanged (%s)',
    async (profile) => {
      const env = envFor(profile, ['4.1', '4.2', '4.9', '4.10'])
      const evidence = P_OPS.map((op) => issueEvidence(op))
      const fixture = fixtureFor(profile)
      const setup = buildKernelTool(profile, env, evidence, fixture)
      const exec = { fixture, callId: 'call-1' }
      const first = asRecord(await setup.tool.execute(sampleArgs('modeling_observe'), exec))
      expect(first.ok).toBe(true)
      expect(setup.handlers.modeling_observe).toHaveBeenCalledTimes(1)
      expect(revokeKernelRouteEvidence(evidence[0])).toBe(true)
      expect(setup.adapter.kernel?.legalOps()).not.toContain('modeling_observe')
      const revoked = asRecord(await setup.tool.execute(sampleArgs('modeling_observe'), exec))
      expect(revoked.ok).toBe(false)
      expect(asRecord(revoked.failure).code).toBe('unsupported')
      expect(violations(setup.tool.output.schema, revoked)).toEqual([])
      expect(setup.handlers.modeling_observe).toHaveBeenCalledTimes(1)

      const listed = asRecord(await setup.tool.execute(sampleArgs('modeling_modifier_list'), exec))
      expect(listed.ok).toBe(true)
      expect(setup.handlers.modeling_modifier_list).toHaveBeenCalledTimes(1)
      for (const plan of [
        envFor(profile, ['4.1', '4.2', '4.9']),
        envFor(profile, ['4.1', '4.2']),
        envFor(profile, ['4.2', '4.9', '4.10']),
        {},
      ]) {
        if (Object.keys(plan).length === 0) delete env[KEY]
        else env[KEY] = plan[KEY]
        const withdrawn = asRecord(
          await setup.tool.execute(sampleArgs('modeling_modifier_list'), exec),
        )
        expect(withdrawn.ok, JSON.stringify(plan)).toBe(false)
        expect(asRecord(withdrawn.failure).code, JSON.stringify(plan)).toBe('unsupported')
        expect(violations(setup.tool.output.schema, withdrawn)).toEqual([])
      }
      expect(setup.handlers.modeling_modifier_list).toHaveBeenCalledTimes(1)
      expect(setup.kernelInvoke).toHaveBeenCalledTimes(2)
      expect(setup.invokeH).not.toHaveBeenCalled()

      env[KEY] = envFor(profile, ['4.1', '4.2'])[KEY]
      const hRegistry = createOperatorRegistry()
      const hHandler = vi.fn(async () => ({
        ok: true,
        complete: true,
        targets: [{ task_id: 'task-1', acceptance_version: 1 }],
      }))
      hRegistry.register('modeling_task_read', hHandler as unknown as OperatorHandler)
      for (const op of P_OPS) {
        hRegistry.register(op, setup.handlers[op] as unknown as OperatorHandler)
      }
      const invokeH = vi.fn(async (op: string, input: unknown, _execArg: unknown) =>
        createOperatorInvoker(hRegistry).invoke(op, input, {
          caller: { id: 'agent-main', role: 'main' },
        }),
      )
      const hAdapter = createOperatorAdapter(
        operatorSelectors(profile, env),
        hRegistry,
        invokeH as never,
        {
          workflow: workflowSelectors(profile, env),
          evidence,
          context: providerFor(fixture),
          invoke: vi.fn() as never,
        },
      )
      expect(hAdapter?.ops).toEqual(['modeling_task_read'])
      expect(hAdapter?.kernel?.legalOps()).toEqual([])
      expect(JSON.stringify(hAdapter?.kernel?.parameters())).not.toContain('"modeling_observe"')
      const hResult = asRecord(
        await hAdapter?.invoke({ op: 'modeling_task_read', modeling: { task_id: 'task-1' } }, exec),
      )
      expect(hResult.ok).toBe(true)
      expect(invokeH).toHaveBeenCalledTimes(1)
      const hWithSession = asRecord(
        await hAdapter?.invoke(
          { op: 'modeling_task_read', modeling: { task_id: 'task-1' }, session_id: 'sess-1' },
          exec,
        ),
      )
      expect(hWithSession.ok).toBe(false)
      expect(asRecord(hWithSession.failure).code).toBe('invalid_params')
      expect(invokeH).toHaveBeenCalledTimes(1)
      const pWithoutKernel = asRecord(await hAdapter?.invoke(sampleArgs('modeling_observe'), exec))
      expect(pWithoutKernel.ok).toBe(false)
      expect(asRecord(pWithoutKernel.failure).code).toBe('invalid_params')
      expect(setup.handlers.modeling_observe).toHaveBeenCalledTimes(1)
    },
  )
})
