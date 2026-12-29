import { describe, expect, it, vi } from 'vitest'
import { createOperatorAdapter } from '../../../../src/modeling/operators/adapters.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import type {
  OperatorContext,
  OperatorDomainResult,
  OperatorReceipt,
} from '../../../../src/modeling/operators/types.js'
import { operatorSelectors } from '../../../../src/modeling/rollout.js'

const ALPHA2 = '0.4.0-alpha.2'
const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const TASK_TARGET = { task_id: 'task-1', acceptance_version: 1 }
const MAIN: OperatorContext = { caller: { id: 'agent-main', role: 'main' } }
const ID1 = '11111111-2222-4333-8444-555555555555'
const SHA = 'a'.repeat(64)

function envFor(profile: 'web' | 'desktop', enable: readonly string[]): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable } }) }
}

function requirements(): Record<string, unknown> {
  return {
    goal: 'g',
    constraints: 'c',
    delivery: 'd',
    acceptance: 'a',
    parameters: 'p',
    budgets: [{ kind: 'hard', metric: 'm', unit: 'u', scope: 's', limit: 1, source: 'user' }],
  }
}

const READ_ARGS = { task_id: 'task-1' }
const CREATE_ARGS = { requirements: requirements() }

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
    big: Array.from({ length: 400 }, (_, index) => 'BIG_' + String(index)),
  },
  task: { note: 'PRIVATE_TASK_NOTE' },
}

const writeDomain: OperatorDomainResult = {
  ok: true,
  committed: true,
  targets: [TASK_TARGET],
  affected: [TASK_TARGET],
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('expected object')
  return value as Record<string, unknown>
}

function renderText(blocks: unknown): string {
  if (!Array.isArray(blocks)) throw new Error('expected render blocks')
  return blocks
    .map((block) => {
      if (!block || typeof block !== 'object') return ''
      const text = (block as { text?: unknown }).text
      return typeof text === 'string' ? text : ''
    })
    .join('\n')
}

function setup(profile: 'web' | 'desktop' = 'web', enable: readonly string[] = ['4.1', '4.2']) {
  const env = envFor(profile, enable)
  const selectors = operatorSelectors(profile, env)
  const registry = createOperatorRegistry()
  const readHandler = vi.fn(async () => readDomain)
  const writeHandler = vi.fn(async () => writeDomain)
  registry.register('modeling_task_read', readHandler)
  registry.register('modeling_task_create', writeHandler)
  const invoker = createOperatorInvoker(registry)
  const calls: Array<{ op: string; input: unknown; exec: unknown }> = []
  const adapter = createOperatorAdapter(selectors, registry, (op, input, exec) => {
    calls.push({ op, input, exec })
    return invoker.invoke(op, input, MAIN)
  })
  return { env, selectors, registry, invoker, adapter, calls, readHandler, writeHandler }
}

describe('createOperatorAdapter registration', () => {
  it.each(['web', 'desktop'] as const)(
    'returns undefined when the %s opt-in is off, empty or only exposes P actions',
    (profile) => {
      const offRegistry = createOperatorRegistry()
      const discover = vi.spyOn(offRegistry, 'discover')
      const invoke = vi.fn(async () => {
        throw new Error('not invoked')
      })
      expect(
        createOperatorAdapter(operatorSelectors(profile, {}), offRegistry, invoke),
      ).toBeUndefined()
      expect(discover).not.toHaveBeenCalled()

      const other = profile === 'web' ? 'desktop' : 'web'
      const enabledRegistry = createOperatorRegistry()
      const enabled = operatorSelectors(other, envFor(profile, ['4.1', '4.2']))
      expect(createOperatorAdapter(enabled, enabledRegistry, invoke)).toBeUndefined()

      const empty = operatorSelectors(profile, envFor(profile, ['4.1', '4.2']))
      expect(createOperatorAdapter(empty, enabledRegistry, invoke)).toBeUndefined()

      const pRegistry = createOperatorRegistry()
      pRegistry.register('modeling_observe', async () => ({
        ok: true,
        complete: true,
        targets: [],
      }))
      pRegistry.register('modeling_bevel_add', async () => ({ ok: true, committed: true }))
      expect(createOperatorAdapter(empty, pRegistry, invoke)).toBeUndefined()
      expect(invoke).not.toHaveBeenCalled()
    },
  )

  it.each(['web', 'desktop'] as const)(
    'exposes only actually registered H host-local actions in generated order (%s)',
    (profile) => {
      const env = envFor(profile, ['4.1', '4.2'])
      const selectors = operatorSelectors(profile, env)
      const registry = createOperatorRegistry()
      registry.register('modeling_task_create', async () => writeDomain)
      registry.register('modeling_observe', async () => ({ ok: true, complete: true, targets: [] }))
      registry.register('modeling_task_read', async () => readDomain)
      const adapter = createOperatorAdapter(selectors, registry, async () => {
        throw new Error('not invoked')
      })
      expect(adapter?.ops).toEqual(['modeling_task_read', 'modeling_task_create'])
      expect(adapter?.ops).not.toContain('modeling_observe')
      registry.register('modeling_task_assign', async () => ({ ok: true, committed: true }))
      expect(adapter?.ops).toEqual(['modeling_task_read', 'modeling_task_create'])
    },
  )
})

describe('createOperatorAdapter invocation', () => {
  it('forwards the modeling payload and exec, returning the structured receipt with domain intact', async () => {
    const { adapter, calls, readHandler, writeHandler } = setup('web')
    expect(adapter).toBeDefined()
    const exec = {
      signal: new AbortController().signal,
      callId: 'call-1',
      agent: { id: 'agent-main' },
    }

    const read = (await adapter!.invoke(
      { op: 'modeling_task_read', modeling: READ_ARGS },
      exec,
    )) as OperatorReceipt
    expect(calls).toHaveLength(1)
    expect(calls[0].op).toBe('modeling_task_read')
    expect(calls[0].input).toEqual(READ_ARGS)
    expect(calls[0].exec).toBe(exec)
    expect(readHandler).toHaveBeenCalledTimes(1)
    expect(read.version).toBe(1)
    expect(read.ok).toBe(true)
    expect(read.op).toBe('modeling_task_read')
    expect(read.failure).toBeNull()
    expect(read.targets).toEqual([TASK_TARGET])
    expect(read.artifacts).toEqual([{ id: 'art-1', kind: 'receipt', reference: 'ref-1' }])
    expect(typeof read.domain).toBe('object')
    expect(read.domain).toEqual(readDomain)
    expect(asRecord(asRecord(read.domain).private_blob).secret).toBe('sk-live-secret-1234567890')

    const write = (await adapter!.invoke(
      { action: 'plan', op: 'modeling_task_create', modeling: CREATE_ARGS },
      exec,
    )) as OperatorReceipt
    expect(calls).toHaveLength(2)
    expect(calls[1].op).toBe('modeling_task_create')
    expect(calls[1].input).toEqual(CREATE_ARGS)
    expect(writeHandler).toHaveBeenCalledTimes(1)
    expect(write.ok).toBe(true)
    expect(write.domain).toEqual(writeDomain)
  })

  it('rejects missing, malformed, mixed, forged or non-plan envelopes before invoking', async () => {
    const { adapter, calls, readHandler, writeHandler } = setup('web')
    const cases: Array<[string, Record<string, unknown>]> = [
      ['missing modeling', { op: 'modeling_task_read' }],
      ['modeling string', { op: 'modeling_task_read', modeling: '{"task_id":"task-1"}' }],
      ['modeling null', { op: 'modeling_task_read', modeling: null }],
      ['modeling array', { op: 'modeling_task_read', modeling: [] }],
      [
        'mixed legacy args object',
        { op: 'modeling_task_read', modeling: READ_ARGS, args: { task_id: 'task-1' } },
      ],
      [
        'mixed legacy args string',
        { op: 'modeling_task_read', modeling: READ_ARGS, args: '{"task_id":"task-1"}' },
      ],
      [
        'forged session_id',
        { op: 'modeling_task_read', modeling: READ_ARGS, session_id: 'forged-session' },
      ],
      [
        'forged agentId',
        { op: 'modeling_task_read', modeling: READ_ARGS, agentId: 'forged-agent' },
      ],
      ['unknown extra key', { op: 'modeling_task_read', modeling: READ_ARGS, dry_run: true }],
      ['wrong action loop', { action: 'loop', op: 'modeling_task_read', modeling: READ_ARGS }],
      ['wrong action help', { action: 'help', op: 'modeling_task_read', modeling: READ_ARGS }],
      [
        'duplicate op in modeling',
        {
          op: 'modeling_task_read',
          modeling: { task_id: 'task-1', op: 'modeling_task_read' },
        },
      ],
      [
        'write with forged key',
        { op: 'modeling_task_create', modeling: CREATE_ARGS, session_id: 'forged-session' },
      ],
    ]
    for (const [name, args] of cases) {
      const result = (await adapter!.invoke(args, {})) as OperatorReceipt
      expect(result.ok, name).toBe(false)
      expect(result.failure, name).toEqual({
        code: 'invalid_params',
        scene_changed: false,
        recovery: 'rejected_before_write',
      })
      expect(result.domain, name).toBeNull()
      expect(result.summary.ok, name).toBe(false)
      expect(result.summary.failure, name).toEqual(result.failure)
    }
    expect(calls).toHaveLength(0)
    expect(readHandler).not.toHaveBeenCalled()
    expect(writeHandler).not.toHaveBeenCalled()
  })

  it.each(['web', 'desktop'] as const)(
    're-decides the selector on every call and rejects after dynamic withdrawal without replay (%s)',
    async (profile) => {
      const { env, adapter, calls, readHandler } = setup(profile)
      const args = { op: 'modeling_task_read', modeling: READ_ARGS }
      const first = (await adapter!.invoke(args, {})) as OperatorReceipt
      expect(first.ok).toBe(true)
      expect(calls).toHaveLength(1)
      expect(readHandler).toHaveBeenCalledTimes(1)

      env[KEY] = JSON.stringify({ [profile]: { version: ALPHA2, enable: [] } })
      const withdrawn = (await adapter!.invoke(args, {})) as OperatorReceipt
      expect(withdrawn.ok).toBe(false)
      expect(withdrawn.failure).toEqual({
        code: 'unsupported',
        scene_changed: false,
        recovery: 'rejected_before_write',
      })
      expect(withdrawn.domain).toBeNull()
      expect(calls).toHaveLength(1)
      expect(readHandler).toHaveBeenCalledTimes(1)

      delete env[KEY]
      const removed = (await adapter!.invoke(args, {})) as OperatorReceipt
      expect(removed.ok).toBe(false)
      expect(removed.failure?.code).toBe('unsupported')
      expect(calls).toHaveLength(1)

      env[KEY] = 'not-json'
      const malformed = (await adapter!.invoke(args, {})) as OperatorReceipt
      expect(malformed.ok).toBe(false)
      expect(malformed.failure?.code).toBe('unsupported')
      expect(calls).toHaveLength(1)

      env[KEY] = envFor(profile, ['4.1', '4.2'])[KEY]
      const reenabled = (await adapter!.invoke(args, {})) as OperatorReceipt
      expect(reenabled.ok).toBe(true)
      expect(calls).toHaveLength(2)
      expect(readHandler).toHaveBeenCalledTimes(2)
    },
  )
})

describe('createOperatorAdapter render', () => {
  it('renders only known summary, safe references and task facts without leaking domain data', async () => {
    const { adapter } = setup('web')
    const receipt = (await adapter!.invoke(
      { op: 'modeling_task_read', modeling: READ_ARGS },
      {},
    )) as OperatorReceipt
    const before = JSON.stringify(receipt)
    const blocks = adapter!.render(receipt)
    const text = renderText(blocks)
    expect(JSON.parse(text)).toEqual({
      version: 1,
      ok: true,
      op: 'modeling_task_read',
      persistence: null,
      failure: null,
      summary: {
        ok: true,
        op: 'modeling_task_read',
        persistence: null,
        targets: 1,
        affected: 0,
        observations: 1,
        artifacts: 1,
        failure: null,
      },
      targets: [TASK_TARGET],
      affected: [],
      observations: [
        {
          target: { id: ID1, kind: 'object', revision: 3, generation: 0 },
          view: 'evaluated',
          digest: SHA,
          coverage: 'complete',
          revisions: { [ID1]: 3 },
        },
      ],
      artifacts: [{ id: 'art-1', kind: 'receipt', reference: 'ref-1' }],
    })
    expect(text.length).toBeLessThan(2500)
    for (const secret of [
      'PRIVATE_OBSERVATION_DATA',
      'sk-live-secret-1234567890',
      'PRIVATE_RAW_SCENE',
      'PRIVATE_TASK_NOTE',
      'BIG_399',
      'private_blob',
    ]) {
      expect(text, secret).not.toContain(secret)
    }
    expect(adapter!.render(receipt)).toEqual(blocks)
    expect(JSON.stringify(receipt)).toBe(before)

    const failed = (await adapter!.invoke({ op: 'modeling_task_read' }, {})) as OperatorReceipt
    const failedView = asRecord(JSON.parse(renderText(adapter!.render(failed))))
    expect(failedView.ok).toBe(false)
    expect(failedView.failure).toEqual({
      code: 'invalid_params',
      scene_changed: false,
      recovery: 'rejected_before_write',
    })
    expect(failedView.domain).toBeUndefined()
    expect(failedView.targets).toEqual([])
  })
})
