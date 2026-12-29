import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { executeOp } from '../../../../src/tools/op/execute.js'
import { createGatewayBinding } from '../../../../src/host/gateway-binding.js'
import { createGatewayClient } from '../../../../src/gateway-client/index.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import type { HostContext } from '../../../../src/host/context.js'
import type { HostSupervisor } from '../../../../src/supervisor.js'
import { closedPort, startFakeBackend } from '../../../helpers/fake-backend.mjs'

const ctx = {} as HostContext

function json(body: unknown): { status: number; headers: Record<string, string>; body: Buffer } {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(body)),
  }
}

function bindingFor(port: number, ready: boolean): GatewayBinding {
  const supervisor = {
    ensureReady: async () => (ready ? { ok: true, adopted: false } : { ok: false }),
    endpoint: () => ({ port, baseUrl: 'http://127.0.0.1:' + String(port) }),
    lastFailure: () => null,
    stop: async () => {},
  } as unknown as HostSupervisor
  return createGatewayBinding(
    supervisor,
    createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) }),
  )
}

function resultText(value: unknown): string {
  const record = value as { text?: string }
  return typeof record?.text === 'string' ? record.text : ''
}

function envelopeCode(value: unknown): string | undefined {
  const record = value as { envelope?: { code?: string; error?: string } }
  return record?.envelope?.code ?? record?.envelope?.error
}

let backend: Awaited<ReturnType<typeof startFakeBackend>>

beforeEach(async () => {
  backend = await startFakeBackend()
})

afterEach(async () => {
  await backend.close()
})

describe('offline help over the Gateway HTTP boundary', () => {
  it('returns static help without POST /plan when /lease has zero GUI sessions', async () => {
    backend.setHandler('POST /lease', () => json({ ok: true, sessions: [] }))
    const binding = bindingFor(backend.port, true)
    for (const op of [
      'audit_help',
      'blockout_help',
      'material_help',
      'deliver_help',
      'asm_help',
      'qc_render_help',
      'gate_help',
      'uv_help',
      'img_help',
    ]) {
      const value = await executeOp(ctx, binding, { op })
      const text = resultText(value)
      expect(envelopeCode(value), op).toBeUndefined()
      expect(text, op).toContain('静态离线帮助')
      expect(text, op).toContain('不是 Gateway /plan 实时结果')
      expect(text, op).toContain('可执行条件')
    }
    expect(backend.requests.filter((row: { path: string }) => row.path === '/lease')).toHaveLength(
      9,
    )
    expect(backend.requests.some((row: { path: string }) => row.path === '/plan')).toBe(false)
  })

  it('keeps the original /plan response when a ready GUI session is available', async () => {
    backend.setHandler('POST /plan', (body: { op?: string }) =>
      json({ ok: true, op: body.op, result: { marker: 'LIVE_HTTP_GATEWAY_HELP' } }),
    )
    const binding = bindingFor(backend.port, true)
    const value = await executeOp(ctx, binding, { op: 'img_help' })
    const text = resultText(value)
    expect(text).toContain('LIVE_HTTP_GATEWAY_HELP')
    expect(text).toContain('OP img_help ok')
    expect(text).not.toContain('静态离线帮助')
    const plans = backend.requests.filter((row: { path: string }) => row.path === '/plan')
    expect(plans).toHaveLength(1)
    expect(plans[0]?.body).toMatchObject({ op: 'img_help', sessionId: 'sess-1' })
  })

  it('keeps real scene ops gated when zero GUI sessions exist', async () => {
    backend.setHandler('POST /lease', () => json({ ok: true, sessions: [] }))
    const binding = bindingFor(backend.port, true)
    const value = await executeOp(ctx, binding, { op: 'img_digest', args: { path: 'a.png' } })
    expect(envelopeCode(value)).toBe('session_required')
    expect(resultText(value)).not.toContain('静态离线帮助')
    expect(backend.requests.some((row: { path: string }) => row.path === '/plan')).toBe(false)
  })

  it('falls back locally when the Gateway endpoint is unreachable', async () => {
    const port = await closedPort()
    const binding = bindingFor(port, true)
    const value = await executeOp(ctx, binding, { op: 'gate_help' })
    const text = resultText(value)
    expect(envelopeCode(value)).toBeUndefined()
    expect(text).toContain('静态离线帮助')
    expect(text).toContain('gate_run')
    expect(text).toContain('不是 Gateway /plan 实时结果')
  })
})
