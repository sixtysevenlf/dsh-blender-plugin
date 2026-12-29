import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { executeOp } from '../../../../src/tools/op/execute.js'
import { pkgPath } from '../../../helpers/pkg.js'
import { createGatewayBinding } from '../../../../src/host/gateway-binding.js'
import { createGatewayClient } from '../../../../src/gateway-client/index.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import type { HostContext } from '../../../../src/host/context.js'
import type { HostSupervisor } from '../../../../src/supervisor.js'
import { closedPort, startFakeBackend } from '../../../helpers/fake-backend.mjs'

const ctx = {} as HostContext

const PURE_HELP_OPS = [
  'audit_help',
  'blockout_help',
  'material_help',
  'deliver_help',
  'asm_help',
  'qc_render_help',
  'gate_help',
  'uv_help',
  'img_help',
] as const

function json(
  body: unknown,
  status = 200,
): { status: number; headers: Record<string, string>; body: Buffer } {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(body)),
  }
}

// Mirrors the real GET /health payload: healthy Gateway is non-null with ok=true.
function healthyHealth(port: number): Record<string, unknown> {
  return {
    ok: true,
    stats: {},
    lease: { active: false },
    gateway: { gatewayId: 'gw-http-test', hostId: 'host-http-test', pid: 1, port },
  }
}

function bindingFor(port: number, ready = true) {
  const ensureReady = vi.fn(async () =>
    ready ? { ok: true as const, adopted: false } : { ok: false as const },
  )
  const supervisor = {
    ensureReady,
    endpoint: () => ({ port, baseUrl: 'http://127.0.0.1:' + String(port) }),
    lastFailure: () => null,
    stop: async () => {},
  } as unknown as HostSupervisor
  const binding: GatewayBinding = createGatewayBinding(
    supervisor,
    createGatewayClient({ baseUrl: 'http://127.0.0.1:' + String(port) }),
  )
  return { binding, ensureReady }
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
    backend.setHandler('GET /health', () => json(healthyHealth(backend.port)))
    backend.setHandler('POST /lease', () => json({ ok: true, sessions: [] }))
    const { binding } = bindingFor(backend.port)
    for (const op of PURE_HELP_OPS) {
      const value = await executeOp(ctx, binding, { op })
      const text = resultText(value)
      expect(envelopeCode(value), op).toBeUndefined()
      expect(text, op).toContain('静态离线帮助')
      expect(text, op).toContain('不是 Gateway /plan 实时结果')
      expect(text, op).toContain('可执行条件')
    }
    expect(backend.requests.filter((row: { path: string }) => row.path === '/health')).toHaveLength(
      9,
    )
    expect(backend.requests.filter((row: { path: string }) => row.path === '/lease')).toHaveLength(
      9,
    )
    expect(backend.requests.some((row: { path: string }) => row.path === '/plan')).toBe(false)
  })

  it('probes only GET /health and never calls ensureReady when pure help has no Gateway', async () => {
    backend.setHandler('GET /health', () => json({ ok: false, error: 'unavailable' }, 503))
    const { binding, ensureReady } = bindingFor(backend.port)
    for (const op of PURE_HELP_OPS) {
      const value = await executeOp(ctx, binding, { op })
      const text = resultText(value)
      expect(envelopeCode(value), op).toBeUndefined()
      expect(text, op).toContain('静态离线帮助')
      expect(text, op).toContain('不是 Gateway /plan 实时结果')
      expect(text, op).toContain('可执行条件')
    }
    expect(ensureReady).not.toHaveBeenCalled()
    const paths = backend.requests.map((row: { path: string }) => row.path)
    expect(paths).not.toContain('/plan')
    expect(paths).not.toContain('/lease')
    expect(paths).toEqual(Array.from({ length: 9 }, () => '/health'))
  })

  it('keeps the original /plan response when a ready GUI session is available', async () => {
    backend.setHandler('GET /health', () => json(healthyHealth(backend.port)))
    backend.setHandler('POST /plan', (body: { op?: string }) =>
      json({ ok: true, op: body.op, result: { marker: 'LIVE_HTTP_GATEWAY_HELP' } }),
    )
    const { binding } = bindingFor(backend.port)
    const value = await executeOp(ctx, binding, { op: 'img_help' })
    const text = resultText(value)
    expect(text).toContain('LIVE_HTTP_GATEWAY_HELP')
    expect(text).toContain('OP img_help ok')
    expect(text).not.toContain('静态离线帮助')
    expect(backend.requests.filter((row: { path: string }) => row.path === '/health')).toHaveLength(
      1,
    )
    const plans = backend.requests.filter((row: { path: string }) => row.path === '/plan')
    expect(plans).toHaveLength(1)
    expect(plans[0]?.body).toMatchObject({ op: 'img_help', sessionId: 'sess-1' })
  })

  it('keeps real scene ops gated when zero GUI sessions exist', async () => {
    backend.setHandler('GET /health', () => json(healthyHealth(backend.port)))
    backend.setHandler('POST /lease', () => json({ ok: true, sessions: [] }))
    const { binding, ensureReady } = bindingFor(backend.port)
    const value = await executeOp(ctx, binding, { op: 'img_digest', args: { path: 'a.png' } })
    expect(envelopeCode(value)).toBe('session_required')
    expect(resultText(value)).not.toContain('静态离线帮助')
    expect(backend.requests.some((row: { path: string }) => row.path === '/plan')).toBe(false)
    expect(backend.requests.some((row: { path: string }) => row.path === '/health')).toBe(false)
    expect(ensureReady).toHaveBeenCalledTimes(1)
  })

  it('falls back locally without ensureReady when the Gateway endpoint is unreachable', async () => {
    const port = await closedPort()
    const { binding, ensureReady } = bindingFor(port)
    const value = await executeOp(ctx, binding, { op: 'gate_help' })
    const text = resultText(value)
    expect(envelopeCode(value)).toBeUndefined()
    expect(text).toContain('静态离线帮助')
    expect(text).toContain('gate_run')
    expect(text).toContain('不是 Gateway /plan 实时结果')
    expect(ensureReady).not.toHaveBeenCalled()
  })
})

type OfflineHelpOp = { name: string; signature: string }
type OfflineHelpFamily = {
  op: string
  family: string
  prefix: string
  requiresSession: boolean
  writeScope: string
  when: string
  not: string
  example: string
  key: string
  ops: OfflineHelpOp[]
}

type CatalogFamily = {
  f: string
  prefix: string
  requires_session: boolean
  write_scope: string
  when: string
  not: string
  sk: string
  key: string
  opOrder: string[]
}

function runGenerator(args: string[]) {
  return spawnSync(process.execPath, [pkgPath('scripts', 'gen-offline-help.mjs'), ...args], {
    cwd: pkgPath(),
    encoding: 'utf8',
  })
}

function trustedSignature(
  rows: Array<{ full_name?: string; signature?: string | null; catalog?: boolean }>,
  name: string,
): string {
  const match = rows.find((row) => row.full_name === name && row.catalog !== false)
  const signature = match?.signature
  return typeof signature === 'string' && signature ? signature : '()'
}

describe('offline help generated contract', () => {
  it('derives the static directory from trusted catalog and ops sources', async () => {
    const catalog = JSON.parse(
      fs.readFileSync(pkgPath('contracts', 'source', 'catalog.json'), 'utf8'),
    ) as { families: CatalogFamily[] }
    const derived = JSON.parse(
      fs.readFileSync(pkgPath('contracts', 'derived', 'ops.json'), 'utf8'),
    ) as {
      ops: Array<{ full_name?: string; signature?: string | null; catalog?: boolean }>
    }
    const data = (await import('../../../../src/contracts/offline-help-data.js')) as {
      OFFLINE_HELP_FAMILIES: OfflineHelpFamily[]
    }
    expect(data.OFFLINE_HELP_FAMILIES.map((row: OfflineHelpFamily) => row.op)).toEqual([
      'audit_help',
      'blockout_help',
      'material_help',
      'deliver_help',
      'asm_help',
      'qc_render_help',
      'gate_help',
      'uv_help',
      'img_help',
    ])
    for (const entry of data.OFFLINE_HELP_FAMILIES) {
      const family = catalog.families.find((row: CatalogFamily) => row.f === entry.family)
      expect(family, entry.op).toBeTruthy()
      expect(entry.family).toBe(family!.f)
      expect(entry.prefix).toBe(family!.prefix)
      expect(entry.requiresSession).toBe(family!.requires_session)
      expect(entry.writeScope).toBe(family!.write_scope)
      expect(entry.when).toBe(family!.when)
      expect(entry.not).toBe(family!.not)
      expect(entry.example).toBe(family!.sk)
      expect(entry.key).toBe(family!.key)
      expect(entry.ops.map((op: OfflineHelpOp) => op.name)).toEqual(
        family!.opOrder.map((op: string) => family!.prefix + op),
      )
      for (const op of entry.ops)
        expect(op.signature, entry.op + ' ' + op.name).toBe(trustedSignature(derived.ops, op.name))
    }
  })

  it('passes --check and rejects drift without modifying the generated file', () => {
    const clean = runGenerator(['--check'])
    expect(clean.status, String(clean.stderr || clean.stdout)).toBe(0)

    const artifacts = pkgPath('temp', 'test-artifacts', 'offline-help-generator')
    fs.mkdirSync(artifacts, { recursive: true })
    const root = fs.mkdtempSync(path.join(artifacts, 'root-'))
    try {
      fs.mkdirSync(path.join(root, 'contracts', 'source'), { recursive: true })
      fs.mkdirSync(path.join(root, 'contracts', 'derived'), { recursive: true })
      fs.copyFileSync(
        pkgPath('contracts', 'source', 'catalog.json'),
        path.join(root, 'contracts', 'source', 'catalog.json'),
      )
      fs.copyFileSync(
        pkgPath('contracts', 'derived', 'ops.json'),
        path.join(root, 'contracts', 'derived', 'ops.json'),
      )
      fs.copyFileSync(pkgPath('.prettierrc.json'), path.join(root, '.prettierrc.json'))

      const write = runGenerator(['--root', root])
      expect(write.status, String(write.stderr || write.stdout)).toBe(0)
      const generatedPath = path.join(root, 'src', 'contracts', 'offline-help-data.ts')
      const cleanFixture = runGenerator(['--check', '--root', root])
      expect(cleanFixture.status, String(cleanFixture.stderr || cleanFixture.stdout)).toBe(0)
      const original = fs.readFileSync(generatedPath, 'utf8')
      expect(original.startsWith('// AUTO-GENERATED FILE')).toBe(true)

      const catalogPath = path.join(root, 'contracts', 'source', 'catalog.json')
      const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
        families: Array<{ when: string }>
      }
      catalog.families[0].when = 'DRIFTED-OFFLINE-HELP-CATALOG'
      fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8')

      const drift = runGenerator(['--check', '--root', root])
      expect(drift.status).not.toBe(0)
      expect(String(drift.stderr) + String(drift.stdout)).toContain('offline-help-data.ts')
      expect(fs.readFileSync(generatedPath, 'utf8')).toBe(original)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
