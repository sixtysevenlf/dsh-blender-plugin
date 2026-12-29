import { describe, expect, it, vi } from 'vitest'
import { executeOp } from '../../../../src/tools/op/execute.js'
import { DESCRIPTION } from '../../../../src/tools/op/schema.js'
import { executePlan } from '../../../../src/tools/op/plan.js'
import { opGateMode } from '../../../../src/tools/op/session-read.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import type { GatewayRequest, GatewayResult } from '../../../../src/gateway-client/index.js'
import type { HostContext } from '../../../../src/host/context.js'
import type { HostSupervisor } from '../../../../src/supervisor.js'

const ctx = {} as HostContext

type JsonResult = GatewayResult<Record<string, unknown>>
type HealthReply = Record<string, unknown> | null
type HealthProbe = () => Promise<HealthReply>

// Mirrors the real GET /health payload: healthy Gateway is non-null with ok=true.
const HEALTHY_GATEWAY: HealthReply = {
  ok: true,
  stats: {},
  lease: { active: false },
  gateway: { gatewayId: 'gw-unit-test', hostId: 'host-unit-test', pid: 1, port: 1 },
}

function reply(value: Record<string, unknown>): JsonResult {
  return { ok: true, value }
}

function fail(code: string): JsonResult {
  return {
    ok: false,
    failure: {
      code,
      stage: 'session',
      root_cause: code,
      fix: 'attach a GUI session',
    } as unknown as Extract<JsonResult, { ok: false }>['failure'],
  }
}

function bindingWith(
  options: {
    health?: HealthReply | HealthProbe
    ready?: boolean
    request?: (req: GatewayRequest) => JsonResult
  } = {},
) {
  const calls: GatewayRequest[] = []
  const health = vi.fn(async (_signal?: AbortSignal): Promise<HealthReply> => {
    if (typeof options.health === 'function') return await options.health()
    return options.health === undefined ? HEALTHY_GATEWAY : options.health
  })
  const ensureReady = vi.fn(async () =>
    options.ready === false ? { ok: false as const } : { ok: true as const, adopted: false },
  )
  const requestJson = vi.fn(async (req: GatewayRequest): Promise<JsonResult> => {
    calls.push(req)
    if (options.request) return options.request(req)
    return reply({ ok: true })
  })
  const binding = {
    ensureReady,
    endpoint: () => ({ port: 1, baseUrl: 'http://127.0.0.1:1' }),
    client: { health, requestJson } as unknown as GatewayBinding['client'],
    supervisor: {} as HostSupervisor,
  } as unknown as GatewayBinding
  return { binding, calls, ensureReady, health, requestJson }
}

function zeroSessionsBinding() {
  return bindingWith({
    request: (req) =>
      req.path === '/lease'
        ? reply({ ok: true, sessions: [] })
        : reply({ ok: true, unexpected: req.path }),
  })
}

function readySessionBinding(
  planResult: Record<string, unknown> = { marker: 'LIVE_GATEWAY_HELP' },
) {
  return bindingWith({
    request: (req) => {
      if (req.path === '/lease') {
        return reply({
          ok: true,
          sessions: [
            {
              id: 'sess-1',
              kind: 'user-gui',
              status: 'ready',
              instanceId: 'inst-1',
            },
          ],
        })
      }
      if (req.path === '/plan') return reply({ ok: true, op: 'audit_help', result: planResult })
      return reply({ ok: true, unexpected: req.path })
    },
  })
}

function envelopeCode(value: unknown): string | undefined {
  const record = value as { envelope?: { code?: string; error?: string } }
  return record?.envelope?.code ?? record?.envelope?.error
}

function resultText(value: unknown): string {
  const record = value as { text?: string }
  return typeof record?.text === 'string' ? record.text : ''
}

const HELP_CASES = [
  {
    op: 'audit_help',
    family: 'audit',
    member: 'audit_mesh',
    signature: 'audit_mesh(objects=None',
    sceneOp: 'audit_mesh',
  },
  {
    op: 'blockout_help',
    family: 'blockout',
    member: 'blockout_base',
    signature: 'blockout_base(name=None',
    sceneOp: 'blockout_base',
  },
  {
    op: 'material_help',
    family: 'material',
    member: 'material_build',
    signature: 'material_build(name, preset=',
    sceneOp: 'material_build',
  },
  {
    op: 'deliver_help',
    family: 'deliver',
    member: 'deliver_export',
    signature: 'deliver_export(dir=None',
    sceneOp: 'deliver_export',
  },
  {
    op: 'asm_help',
    family: 'assembly',
    member: 'asm_scan',
    signature: 'asm_scan(scope=None',
    sceneOp: 'asm_scan',
  },
  {
    op: 'qc_render_help',
    family: 'qc_render',
    member: 'qc_render_views',
    signature: 'qc_render_views(args=None)',
    sceneOp: 'qc_render_views',
  },
  {
    op: 'gate_help',
    family: 'gate',
    member: 'gate_run',
    signature: 'gate_run(spec=None',
    sceneOp: 'gate_run',
  },
  {
    op: 'uv_help',
    family: 'uv',
    member: 'uv_smart_project',
    signature: 'uv_smart_project(objects=None',
    sceneOp: 'uv_smart_project',
  },
  {
    op: 'img_help',
    family: 'img',
    member: 'img_digest',
    signature: 'img_digest(path, views=None',
    sceneOp: 'img_digest',
  },
] as const

function expectStaticHelp(value: unknown, row: (typeof HELP_CASES)[number]): string {
  expect(envelopeCode(value), 'offline help must not be an error envelope').toBeUndefined()
  const text = resultText(value)
  expect(text).toContain('静态离线帮助')
  expect(text).toContain(row.op)
  expect(text).toContain(row.family)
  expect(text).toContain('目录与参数')
  expect(text).toContain(row.member)
  expect(text).toContain(row.signature)
  expect(text).toContain('示例:')
  expect(text).toContain('可执行条件')
  expect(text).toContain('requires_session=true')
  expect(text).toContain('write_scope=exclusive')
  expect(text).toContain('不是 Gateway /plan 实时结果')
  expect(text).toContain(row.sceneOp)
  expect(text).not.toContain('verdict=pass')
  return text
}

describe('offline help for pure *_help ops', () => {
  it('answers every listed pure help op locally without starting a Gateway when health is unavailable', async () => {
    for (const row of HELP_CASES) {
      const { binding, ensureReady, health, calls, requestJson } = bindingWith({ health: null })
      const value = await executeOp(ctx, binding, { op: row.op })
      expectStaticHelp(value, row)
      expect(health).toHaveBeenCalledTimes(1)
      expect(ensureReady).not.toHaveBeenCalled()
      expect(calls).toEqual([])
      expect(requestJson).not.toHaveBeenCalled()
    }
  })

  it('returns static help without starting a Gateway when the health probe is unhealthy or throws', async () => {
    const probes: Array<HealthReply | HealthProbe> = [
      { ok: false, error: 'unavailable' },
      () => Promise.reject(new Error('health probe failed')),
    ]
    for (const probe of probes) {
      for (const row of HELP_CASES) {
        const { binding, ensureReady, health, calls, requestJson } = bindingWith({ health: probe })
        const value = await executeOp(ctx, binding, { op: row.op })
        expectStaticHelp(value, row)
        expect(health).toHaveBeenCalledTimes(1)
        expect(ensureReady).not.toHaveBeenCalled()
        expect(calls).toEqual([])
        expect(requestJson).not.toHaveBeenCalled()
      }
    }
  })

  it('answers locally when the Gateway is up but no GUI session is attached', async () => {
    for (const row of HELP_CASES) {
      const { binding, health, calls } = zeroSessionsBinding()
      const value = await executeOp(ctx, binding, { action: 'plan', op: row.op, args: '{}' })
      expectStaticHelp(value, row)
      expect(health).toHaveBeenCalledTimes(1)
      expect(calls.map((call) => call.path)).toEqual(['/lease'])
    }
  })

  it('answers locally when the session list reports session_unavailable', async () => {
    const { binding, health, calls } = bindingWith({
      request: (req) => (req.path === '/lease' ? fail('session_unavailable') : reply({})),
    })
    const value = await executeOp(ctx, binding, { op: 'img_help' })
    expectStaticHelp(
      value,
      HELP_CASES.find((row) => row.op === 'img_help')!,
    )
    expect(health).toHaveBeenCalledTimes(1)
    expect(calls.map((call) => call.path)).toEqual(['/lease'])
  })

  it('answers locally when /lease reports gateway_unreachable after a healthy probe', async () => {
    const { binding, health, calls } = bindingWith({
      request: (req) => (req.path === '/lease' ? fail('gateway_unreachable') : reply({})),
    })
    const value = await executeOp(ctx, binding, { op: 'gate_help' })
    expectStaticHelp(
      value,
      HELP_CASES.find((row) => row.op === 'gate_help')!,
    )
    expect(health).toHaveBeenCalledTimes(1)
    expect(calls.map((call) => call.path)).toEqual(['/lease'])
  })

  it('keeps the original Gateway /plan path when a ready GUI session exists', async () => {
    const { binding, health, calls } = readySessionBinding()
    const value = await executeOp(ctx, binding, { op: 'audit_help' })
    const text = resultText(value)
    expect(text).toContain('LIVE_GATEWAY_HELP')
    expect(text).toContain('OP audit_help ok')
    expect(text).not.toContain('静态离线帮助')
    expect(health).toHaveBeenCalledTimes(1)
    expect(calls.map((call) => call.path)).toEqual(['/lease', '/plan'])
    expect(calls[1]?.body).toMatchObject({
      op: 'audit_help',
      sessionId: 'sess-1',
      instanceId: 'inst-1',
    })
  })

  it('keeps ambiguous-session errors instead of masking them with static help', async () => {
    const { binding, health, calls } = bindingWith({
      request: (req) => {
        if (req.path === '/lease') {
          return reply({
            ok: true,
            sessions: [
              { id: 'sess-1', kind: 'user-gui', status: 'ready', instanceId: 'inst-1' },
              { id: 'sess-2', kind: 'user-gui', status: 'ready', instanceId: 'inst-2' },
            ],
          })
        }
        return reply({ ok: true })
      },
    })
    const value = await executeOp(ctx, binding, { op: 'audit_help' })
    expect(envelopeCode(value)).toBe('session_ambiguous')
    expect(resultText(value)).not.toContain('静态离线帮助')
    expect(health).toHaveBeenCalledTimes(1)
    expect(calls.map((call) => call.path)).toEqual(['/lease'])
  })

  it('rejects unknown ext_help and leaves scene ops on the gated path', async () => {
    const unknown = bindingWith({ health: null })
    const ext = await executeOp(ctx, unknown.binding, { action: 'plan', op: 'ext_help' })
    expect(envelopeCode(ext)).toBe('invalid_params')
    expect(unknown.ensureReady).not.toHaveBeenCalled()
    expect(unknown.health).not.toHaveBeenCalled()
    expect(resultText(ext)).not.toContain('静态离线帮助')

    const noGateway = bindingWith({ health: null, ready: false })
    const scene = await executeOp(ctx, noGateway.binding, {
      op: 'img_digest',
      args: { path: 'a.png' },
    })
    expect(envelopeCode(scene)).toBe('gateway_unreachable')
    expect(resultText(scene)).not.toContain('静态离线帮助')
    expect(noGateway.ensureReady).toHaveBeenCalledTimes(1)
    expect(noGateway.health).not.toHaveBeenCalled()
    expect(noGateway.calls).toEqual([])

    const zero = zeroSessionsBinding()
    const gated = await executeOp(ctx, zero.binding, { op: 'img_digest', args: { path: 'a.png' } })
    expect(envelopeCode(gated)).toBe('session_required')
    expect(resultText(gated)).not.toContain('静态离线帮助')
    expect(zero.ensureReady).toHaveBeenCalledTimes(1)
    expect(zero.calls.map((call) => call.path)).toEqual(['/lease'])
  })

  it('keeps argument validation and does not let parameterised calls fall into static help', async () => {
    const invalid = bindingWith({ health: null })
    const secret = 'C:/Users/private-branch/secret-token/project.blend'
    const bad = await executeOp(ctx, invalid.binding, {
      op: 'audit_help',
      args: '{"path":"' + secret,
    })
    expect(envelopeCode(bad)).toBe('invalid_params')
    expect(invalid.ensureReady).not.toHaveBeenCalled()
    expect(invalid.health).not.toHaveBeenCalled()
    expect(resultText(bad)).not.toContain('静态离线帮助')
    expect(JSON.stringify(bad)).not.toContain('private-branch')
    expect(JSON.stringify(bad)).not.toContain('project.blend')

    const withArgs = bindingWith({ health: null, ready: false })
    const args = await executeOp(ctx, withArgs.binding, {
      op: 'audit_help',
      args: { objects: ['Cube'], dry_run: true },
    })
    expect(envelopeCode(args)).toBe('gateway_unreachable')
    expect(resultText(args)).not.toContain('静态离线帮助')
    expect(withArgs.ensureReady).toHaveBeenCalledTimes(1)
    expect(withArgs.health).not.toHaveBeenCalled()
    expect(withArgs.calls).toEqual([])

    const withSession = bindingWith({ health: null, ready: false })
    const named = await executeOp(ctx, withSession.binding, {
      op: 'audit_help',
      session_id: 'missing-session',
    })
    expect(envelopeCode(named)).toBe('gateway_unreachable')
    expect(resultText(named)).not.toContain('静态离线帮助')
    expect(withSession.ensureReady).toHaveBeenCalledTimes(1)
    expect(withSession.health).not.toHaveBeenCalled()
    expect(withSession.calls).toEqual([])

    const planBinding = bindingWith({ ready: true })
    const planSecret = 'C:/Users/private-branch/secret-token/report.blend'
    const direct = await executePlan(ctx, planBinding.binding, {
      op: 'audit_mesh',
      args: '{"path":"' + planSecret,
    })
    expect(envelopeCode(direct)).toBe('invalid_params')
    expect(JSON.stringify(direct)).not.toContain('private-branch')
    expect(JSON.stringify(direct)).not.toContain('report.blend')
    expect(planBinding.health).not.toHaveBeenCalled()
  })

  it('does not invent modeling availability when modeling is not enabled', async () => {
    const { binding, ensureReady, health } = bindingWith({ health: null })
    const value = await executeOp(ctx, binding, { action: 'help', args: { family: 'modeling' } })
    const text = resultText(value)
    expect(text).toContain('blender_op 动作')
    expect(text).not.toContain('建模动作')
    expect(text).not.toContain('modeling_task')
    expect(ensureReady).not.toHaveBeenCalled()
    expect(health).not.toHaveBeenCalled()
  })

  it('preserves the existing op gate contract and advertises static offline help', () => {
    expect(opGateMode('audit_help', false)).toEqual({
      readOnly: true,
      sessionRead: false,
      needsSession: true,
    })
    expect(DESCRIPTION).toContain('静态离线帮助')
  })
})
