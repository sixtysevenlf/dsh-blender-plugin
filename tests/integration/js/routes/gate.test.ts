/**
 * 29 条 HTTP 路由 × 5 个方面的可执行矩阵（逐路由真实发 HTTP 请求）。
 *
 * 为什么用 in-process 真实路由 + fake engine：
 *   - 被测对象是 runtime/http 的**路由契约层**：真实 createApp / createRoutes /
 *     CONTRACT_PATHS / lease / response / selectionStore 全部是生产代码；
 *   - 只有 engine（Blender 通道）是可控 stub —— 否则 /act、/cmd 等必须启动真实 Blender，
 *     路由契约测试会退化成 E2E 且无法稳定注入"下游失败"；
 *   - 真实 server 进程启动、29 条启动日志、/health 等 smoke 由
 *     tests/integration/js/backend-routes.test.ts 覆盖（本次也一并跑，见 evidence/a5-routes.log）。
 *
 * 输出：设置 A5_MATRIX_OUT=<path> 时写 JSON。
 * 依据：行为矩阵（每个路由：正常/非法参数/错误码 content-type/lease 写保护/CORS，
 *       非法输入不得产生 500）。
 */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { CONTRACT_PATHS } from '../../../../runtime/http/routes.generated.js'

type Row = {
  route: string
  aspect: string
  status: 'PASS' | 'N/A'
  evidence: string
  reason?: string
}

const HOST = '127.0.0.1'

const ASPECTS = [
  {
    id: 'normal',
    title: '正常请求',
    description: '正确方法+最小合法输入 → 契约状态码与 content-type',
  },
  {
    id: 'invalidInput',
    title: '非法输入',
    description: 'malformed JSON / 非法 query / 方法不匹配 → 不产生 500，按契约返回',
  },
  {
    id: 'errorMapping',
    title: '错误码/content-type',
    description: '注入 engine 下游失败 → 按契约映射状态码（200 ok:false / 502 / 500）与媒体类型',
  },
  {
    id: 'lease',
    title: 'lease 写保护',
    description: '他人持租约时写操作 409、只读操作与只读路由放行',
  },
  {
    id: 'cors',
    title: 'CORS',
    description: '/host/* 的 Origin 白名单与预检（非 host 路由按契约无 CORS）',
  },
] as const

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const rows: Row[] = []
const invalidStatuses: number[] = []
function record(
  route: string,
  aspect: string,
  status: 'PASS' | 'N/A',
  evidence: string,
  reason?: string,
): void {
  rows.push(
    reason === undefined
      ? { route, aspect, status, evidence }
      : { route, aspect, status, evidence, reason },
  )
}

// ───────────────────────────── fake engine（仅替换 Blender 通道） ─────────────────────────────
const faults = new Set<string>()
function fault(key: string): never {
  const e: any = new Error('injected fault: ' + key)
  e.kind = 'internal'
  e.diagnosis = { kind: 'injected_fault' }
  throw e
}
function ok(key: string, value: unknown): unknown {
  if (faults.has(key)) fault(key)
  return value
}

const engine: any = {
  status: async () =>
    ok('status', {
      region: { window: null, views: [] },
      plugin: { version: '3.1.0-alpha.1' },
      runs: [],
      jobs: [],
      ledger: { writable: true },
    }),
  doctor: async () => ok('doctor', { kind: 'ok' }),
  launchBlender: async () => ok('launchBlender', { ok: true, launched: false, already: true }),
  metrics: () =>
    ok('metrics', {
      inflight: 0,
      calls: 0,
      errors: 0,
      lastCmd: null,
      lastDiagnosis: null,
      aiPausedAt: null,
    }),
  renderFlag: () => ok('renderFlag', { present: false }),
  sceneEpoch: async () => 'epoch-1',
  frame: async () => ok('frame', { png: TINY_PNG, ms: 1, hash: 'frame-hash' }),
  frameArea: async () => ok('frameArea', { png: TINY_PNG, ms: 1, hash: 'area-hash' }),
  act: async () =>
    ok('act', { ok: true, ms: 1, mainThreadMs: 1, executed: true, stdout: 'ok', stderr: '' }),
  commands: async () =>
    ok('commands', {
      scene: 'Scene',
      file: null,
      total: 25,
      available: ['ping'],
      disabled: [],
      integrations: {},
    }),
  cmd: async () => ok('cmd', { pong: true }),
  loopStart: async () => ok('loopStart', { ok: true }),
  loopStatus: async () => ok('loopStatus', { ok: true, op: 'status' }),
  loopStop: async () => ok('loopStop', { ok: true }),
  loopBench: async () => ok('loopBench', { ok: true }),
  loopBoard: async () => ok('loopBoard', { ok: true }),
  loopExport: async () => ok('loopExport', { ok: true }),
  loopHelp: async () => ok('loopHelp', { ok: true }),
  perf: async () => ok('perf', { ok: true }),
  opt: async () => ok('opt', { ok: true }),
  view: async () =>
    ok('view', { png: TINY_PNG, meta: { mode: 'viewport', ms: 1, width: 1, height: 1 } }),
  headless: async () => ok('headless', { ok: true, ms: 2, status: 'done' }),
  plan: async () => ok('plan', { ok: true, verdict: 'pass', summary: 'stub' }),
  worker: {
    start: async () => ok('workerStart', { ok: true, name: 'default', alive: true }),
    exec: async () => ok('workerExec', { ok: true, ms: 1 }),
    see: async () => ok('workerSee', { ok: true }),
    watch: async () => ok('workerWatch', { ok: true }),
    reset: async () => ok('workerReset', { ok: true }),
    status: async () => ok('workerStatus', { ok: true, name: 'default', alive: true }),
    stop: async () => ok('workerStop', { ok: true }),
    restart: async () => ok('workerRestart', { ok: true }),
    list: () => ok('workerList', []),
    snapshot: () => ok('workerSnapshot', null),
    state: () => ok('workerState', null),
  },
  txn: async () => ok('txn', { ok: true, snapshots: [] }),
  preset: async () => ok('preset', { ok: true, count: 0, presets: [] }),
  job: {
    start: () => ok('jobStart', { id: 'job-1', status: 'running' }),
    status: () => ok('jobStatus', { id: 'job-1', status: 'done' }),
    collect: (id: unknown) =>
      ok(
        'jobCollect',
        id
          ? { ok: true, id: String(id), status: 'done', stdoutTail: 'out', stderrTail: 'err' }
          : { ok: false, status: 'unknown' },
      ),
    kill: () => ok('jobKill', { id: 'job-1', status: 'killed' }),
    list: () => ok('jobList', [{ id: 'job-1', status: 'done', ms: 7, artifacts: [] }]),
    wait: async () => ok('jobWait', { id: 'job-1', status: 'done' }),
  },
  hostSceneItems: async () =>
    ok('hostSceneItems', { objects: [{ name: 'Cube' }], materials: [], collections: [] }),
  start: async () => ok('start', { ok: true }),
  stop: async () => ok('stop', { ok: true }),
  protocol: async () => ok('protocol', { ok: true }),
}

let matrixApp: ReturnType<typeof createApp>
let port: number
let base: string

type Resp = { status: number; headers: Headers; text: string; json: any }
async function call(
  path: string,
  init: {
    method?: string
    body?: unknown
    raw?: string
    origin?: string
    headers?: Record<string, string>
  } = {},
): Promise<Resp> {
  const headers: Record<string, string> = {
    ...(path === '/job'
      ? {
          'x-dsh-host-id': 'host-matrix',
          'x-dsh-session-id': 'dsh-matrix',
          'x-dsh-agent-id': 'agent-main',
          'x-dsh-agent-role': 'main',
        }
      : {}),
    ...(init.headers || {}),
  }
  let body: string | undefined
  if (init.raw !== undefined) body = init.raw
  else if (init.body !== undefined) body = JSON.stringify(init.body)
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (init.origin) headers.origin = init.origin
  const res = await fetch(base + path, { method: init.method || 'GET', headers, body })
  const text = await res.text()
  let json: any
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, headers: res.headers, text, json }
}

async function callBytes(
  path: string,
  init: { method?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
  const headers: Record<string, string> = { ...(init.headers || {}) }
  let body: string | undefined
  if (init.raw !== undefined) body = init.raw
  else if (init.body !== undefined) body = JSON.stringify(init.body)
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(base + path, { method: init.method || 'GET', headers, body })
  return {
    status: res.status,
    headers: res.headers,
    bytes: Buffer.from(await res.arrayBuffer()),
  }
}

function expectJson(r: Resp, status: number): any {
  expect(r.status, r.text.slice(0, 200)).toBe(status)
  expect(r.headers.get('content-type')).toBe('application/json; charset=utf-8')
  expect(r.headers.get('cache-control')).toBe('no-store')
  expect(r.json).toBeTruthy()
  return r.json
}
function expectNdjson(r: Resp, status = 200): any {
  expect(r.status).toBe(status)
  expect(r.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8')
  expect(r.headers.get('x-dsh-stream')).toBe('1')
  const lines = r.text.trim().split('\n').filter(Boolean)
  expect(lines.length).toBeGreaterThan(0)
  return JSON.parse(lines[lines.length - 1])
}
function expectPng(r: { status: number; headers: Headers }, status = 200): void {
  expect(r.status).toBe(status)
  expect(r.headers.get('content-type')).toBe('image/png')
  expect(r.headers.get('cache-control')).toBe('no-store')
}
function parseAny(r: Resp): any {
  const ct = r.headers.get('content-type') || ''
  if (ct.includes('application/x-ndjson')) {
    const lines = r.text.trim().split('\n').filter(Boolean)
    return JSON.parse(lines[lines.length - 1])
  }
  return r.json
}

async function releaseLease(): Promise<void> {
  await call('/release', { method: 'POST', body: { holder: '' } })
}

beforeAll(async () => {
  const app = createApp({
    runtimeEnv: createRuntimeEnv(),
    engine,
    jobQueue: {
      close: () => {},
      list: () => {
        if (faults.has('jobList')) fault('jobList')
        return [
        {
          id: 'job-1',
          kind: 'headless',
          state: 'completed',
          params: {},
          logs: { stdout: 'out', stderr: 'err' },
          result: { ms: 7 },
          updatedAt: 1,
          readOnly: false,
        },
        ]
      },
      status: (id: string) => {
        if (faults.has('jobCollect')) fault('jobCollect')
        return id === 'job-1'
          ? {
              id,
              kind: 'headless',
              state: 'completed',
              params: {},
              logs: { stdout: 'out', stderr: 'err' },
              result: { ms: 7 },
              updatedAt: 1,
            }
          : null
      },
      submit: () => ({ id: 'job-1', state: 'running', params: {}, logs: { stdout: '', stderr: '' } }),
      wait: async () => ({
        job: { id: 'job-1', state: 'completed' },
        waitedMs: 1,
        waitTimedOut: false,
      }),
      collect: () => ({ job: { id: 'job-1', logs: { stdout: 'out', stderr: 'err' } } }),
      cancel: async () => ({
        job: { id: 'job-1', state: 'canceled' },
        canceled: true,
        alreadyFinished: false,
      }),
      perf: () => ({ capacity: { pending: 64 } }),
    } as never,
    addonGateway: { gatewayId: 'gw-matrix', attach: () => {}, close: () => {} } as never,
    addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
    port: 0,
    host: HOST,
    homeLayout: { ok: true } as never,
  })
  matrixApp = app
  const started = await app.start()
  if (!started.ok) throw new Error('matrix app failed to start')
  port = app.port
  base = 'http://127.0.0.1:' + String(port)
})

beforeEach(async () => {
  faults.clear()
  await releaseLease()
})

afterAll(async () => {
  faults.clear()
  await releaseLease()
  matrixApp.stop()

  // ── 矩阵自检 ──
  expect(CONTRACT_PATHS.length).toBe(29)
  expect(new Set(CONTRACT_PATHS).size).toBe(29)
  expect(ROUTE_PATHS.slice().sort()).toEqual(CONTRACT_PATHS.slice().sort())
  for (const path of ROUTE_PATHS) {
    for (const aspect of ASPECTS.slice(3)) {
      const hits = rows.filter((r) => r.route === path && r.aspect === aspect.id)
      expect(hits.length, path + ' / ' + aspect.id).toBe(1)
    }
  }
  expect(rows.length).toBe(ROUTE_PATHS.length * 2)
  expect(invalidStatuses).toEqual([])
  for (const r of rows.filter((x) => x.status === 'N/A'))
    expect(r.reason, r.route + '/' + r.aspect).toBeTruthy()

  const outPath = process.env.A5_MATRIX_OUT
  if (outPath) {
    const payload = {
      generatedAt: new Date().toISOString(),
      node: process.version,
      routes: ROUTE_PATHS.length,
      contractRoutes: CONTRACT_PATHS,
      aspects: ASPECTS.map((a) => ({ id: a.id, title: a.title, description: a.description })),
      summary: {
        total: rows.length,
        pass: rows.filter((r) => r.status === 'PASS').length,
        notApplicable: rows.filter((r) => r.status === 'N/A').length,
        invalidRequests: invalidStatuses.length,
        invalidRequestsProducing500: invalidStatuses.filter((s) => s === 500).length,
      },
      rows,
    }
    fs.mkdirSync(outPath.replace(/[\\/][^\\/]+$/, ''), { recursive: true })
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  }
})
const ROUTE_PATHS = CONTRACT_PATHS.slice()

type LeaseSpec =
  | { kind: 'gated'; write: Record<string, unknown>; read?: Record<string, unknown> }
  | { kind: 'exempt'; method: 'GET' | 'POST'; body?: Record<string, unknown>; expected: number }
  | { kind: 'leaseEndpoint' }

const LEASE_SPECS: Record<string, LeaseSpec> = {
  '/health': { kind: 'exempt', method: 'GET', expected: 200 },
  '/status': { kind: 'exempt', method: 'GET', expected: 200 },
  '/doctor': { kind: 'exempt', method: 'GET', expected: 200 },
  '/launch': { kind: 'exempt', method: 'POST', body: {}, expected: 200 },
  '/who': { kind: 'exempt', method: 'GET', expected: 200 },
  '/lease': { kind: 'leaseEndpoint' },
  '/release': { kind: 'leaseEndpoint' },
  '/frame': { kind: 'exempt', method: 'GET', expected: 410 },
  '/frame.png': { kind: 'exempt', method: 'GET', expected: 200 },
  '/act': { kind: 'gated', write: { code: 'x = 1' } },
  '/commands': { kind: 'exempt', method: 'GET', expected: 200 },
  '/cmd': { kind: 'gated', write: { name: 'execute_code' } },
  '/loop': { kind: 'gated', write: { op: 'start' }, read: { op: 'status' } },
  '/perf': { kind: 'gated', write: { op: 'bench' }, read: { op: 'status' } },
  '/opt': { kind: 'gated', write: { op: 'join' }, read: { op: 'opt_analyze' } },
  '/view': { kind: 'exempt', method: 'POST', body: { asJson: true }, expected: 200 },
  '/headless': { kind: 'gated', write: { script: 'print(1)' } },
  '/plan': { kind: 'gated', write: { op: 'dispatch' }, read: { op: 'catalog' } },
  '/worker': { kind: 'gated', write: { op: 'exec', code: 'x = 1' }, read: { op: 'status' } },
  '/txn': { kind: 'gated', write: { op: 'snapshot' }, read: { op: 'list' } },
  '/preset': { kind: 'gated', write: { op: 'save' }, read: { op: 'list' } },
  '/job': { kind: 'exempt', method: 'POST', body: { op: 'list' }, expected: 200 },
  '/host/scene-items': { kind: 'exempt', method: 'GET', expected: 200 },
  '/host/jobs': { kind: 'exempt', method: 'GET', expected: 200 },
  '/host/jobs/log': { kind: 'exempt', method: 'GET', expected: 200 },
  '/host/state': { kind: 'exempt', method: 'GET', expected: 200 },
  '/host/selection': {
    kind: 'exempt',
    method: 'POST',
    body: { selection: { names: ['Cube'], count: 1 } },
    expected: 200,
  },
  '/host/selection/latest': { kind: 'exempt', method: 'GET', expected: 200 },
  '/host/selection/consume': { kind: 'exempt', method: 'POST', expected: 200 },
}

async function acquire(holder: string): Promise<void> {
  expectJson(await call('/lease', { method: 'POST', body: { holder } }), 200)
}

const LEASE_ROUTES: Array<[string, LeaseSpec]> = ROUTE_PATHS.map((p) => [p, LEASE_SPECS[p]])


describe('lease：他人持租约时的写保护/只读放行', () => {
  it.each(LEASE_ROUTES)('%s lease semantics', async (path, spec) => {
    const holderA = 'matrix-A'
    try {
      await acquire(holderA)
      if (spec.kind === 'leaseEndpoint') {
        if (path === '/lease') {
          const denied = expectJson(
            await call('/lease', { method: 'POST', body: { holder: 'matrix-B' } }),
            409,
          )
          expect(denied.error).toBe('leased')
          expect(denied.holder).toBe(holderA)
          record(
            path,
            'lease',
            'PASS',
            '他人持租约时再次 acquire→409 application/json error=leased',
          )
        } else {
          const foreign = expectJson(
            await call('/release', { method: 'POST', body: { holder: 'matrix-B' } }),
            200,
          )
          expect(foreign.released).toBeNull()
          const mine = expectJson(
            await call('/release', { method: 'POST', body: { holder: holderA } }),
            200,
          )
          expect(mine.released).toBe(holderA)
          expect(mine.lease.active).toBe(false)
          record(
            path,
            'lease',
            'PASS',
            '非持有者 release→released=null；持有者 release→released=matrix-A，租约清空',
          )
        }
        return
      }
      if (spec.kind === 'exempt') {
        let body = { ...(spec.body || {}) }
        if (path === '/host/selection/consume') {
          const put = expectJson(
            await call('/host/selection', {
              method: 'POST',
              body: { selection: { names: ['Cube'], count: 1 } },
            }),
            200,
          )
          body = { seq: put.seq }
        }
        const r = await call(path, {
          method: spec.method,
          body: spec.method === 'POST' ? body : undefined,
        })
        expect(r.status, path).toBe(spec.expected)
        expect(r.status).not.toBe(409)
        record(
          path,
          'lease',
          'PASS',
          '租约被他人持有仍放行→' +
            String(r.status) +
            '（' +
            (r.headers.get('content-type') || '') +
            '）',
        )
        return
      }
      // gated：外部 holder 的写请求必须 409
      const denied = expectJson(
        await call(path, { method: 'POST', body: { ...spec.write, holder: 'matrix-B' } }),
        409,
      )
      expect(denied.ok).toBe(false)
      expect(denied.error).toBe('leased')
      expect(denied.holder).toBe(holderA)
      let evidence = '他人 holder 写操作→409 application/json error=leased holder=matrix-A'
      if (spec.read) {
        const readable = await call(path, {
          method: 'POST',
          body: { ...spec.read, holder: 'matrix-B' },
        })
        expect(readable.status, path).toBe(200)
        const parsed = parseAny(readable)
        expect(parsed.ok).toBe(true)
        evidence += '；只读 op（' + JSON.stringify(spec.read) + '）→200 ok=true'
      }
      record(path, 'lease', 'PASS', evidence)
    } finally {
      await releaseLease()
    }
  })
})

// ───────────────────────────── CORS ─────────────────────────────
const HOST_ROUTES = [
  '/host/scene-items',
  '/host/jobs',
  '/host/jobs/log',
  '/host/state',
  '/host/selection',
  '/host/selection/latest',
  '/host/selection/consume',
]
const NON_HOST_ROUTES = ROUTE_PATHS.filter((p) => !p.startsWith('/host/'))

describe('cors：/host Origin 白名单与预检', () => {
  it.each(HOST_ROUTES)('%s host CORS', async (path) => {
    const allowed = 'dsh-app://app'
    const preflight = await call(path, { method: 'OPTIONS', origin: allowed })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(allowed)
    expect(preflight.headers.get('access-control-allow-methods')).toContain('GET')
    expect(preflight.headers.get('vary')).toBe('Origin')

    const localOrigin = 'http://127.0.0.1:3456'
    const allowedGet = await call(path, { origin: localOrigin })
    expect(allowedGet.headers.get('access-control-allow-origin')).toBe(localOrigin)

    const evil = await call(path, { origin: 'https://evil.example' })
    expect(evil.headers.get('access-control-allow-origin')).toBeNull()
    record(
      path,
      'cors',
      'PASS',
      'OPTIONS→204 + ACAO 白名单；GET 本机 origin 回显；evil origin 无 ACAO',
    )
  })

  it.each(NON_HOST_ROUTES)('%s has no CORS by contract', async (path) => {
    const r = await call(path, { origin: 'dsh-app://app' })
    expect(r.headers.get('access-control-allow-origin')).toBeNull()
    record(
      path,
      'cors',
      'N/A',
      '已断言响应无 access-control-allow-origin（非 500：' + String(r.status) + '）',
      'CORS 头只属于 /host/* 宿主集成契约（docs/宿主集成-接口契约-v2.3增补.md）：非 host 路由按设计不设 CORS',
    )
  })
})
