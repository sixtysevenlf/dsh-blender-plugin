// worker 登记与单次请求
import net from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSupervisor } from '../../capabilities/process-supervisor.js'
import type { EventLogger } from '#shared/observability/types.js'
import type { GatewayMetrics } from '../../core/observability/metrics.js'
import { appendTextCapture, captureMeta, createTextCapture } from '../capture.js'
import type { TextCapture } from '../capture.js'
import { redactText } from '#shared/observability/redact.js'

export interface WorkersDeps {
  kernelBootstrap: string
  paths: import('../../app-context.js').RuntimePaths
  blenderExe: string | null
  config: import('../../config/types.js').Config
  metrics: { workerStarts: number; workerExecs: number; [k: string]: unknown }
  /** 地址 → 一行 sys.path + import（worker boot 文件用）。 */
  pyImportExpr: (addr: string) => string
  supervisor?: ProcessSupervisor
  logger?: EventLogger
  gatewayMetrics?: GatewayMetrics
}

export interface WorkerRecord {
  [k: string]: unknown
  name: string
  child: ChildProcess | null
  port: number
  ready: boolean
  startedAt: number | null
  gpu: unknown
  pid: number | null
  lastError: string | null
  stdoutTail: string
  stderrTail: string
  state: WorkerState
  startDeadlineAt: number | null
  lastExit: WorkerExitInfo | null
  lastErrorAt: number | null
  malformedLines: number
  stdout: TextCapture
  stderr: TextCapture
  boot?: unknown
  lastUsed?: number
}

export type WorkerState =
  'stopped' | 'starting' | 'ready' | 'busy' | 'stopping' | 'exited' | 'failed'
export interface WorkerExitInfo {
  code: number | null
  signal: NodeJS.Signals | string | null
  at: number
  expected: boolean
}

export interface WorkersCtx {
  kernelBootstrap: string
  paths: WorkersDeps['paths']
  blenderExe: string | null
  config: WorkersDeps['config']
  metrics: WorkersDeps['metrics']
  pyImportExpr: (addr: string) => string
  WORKERS: Map<string, WorkerRecord>
  WORKER_PORT: number
  supervisor?: ProcessSupervisor
  logger?: EventLogger
  gatewayMetrics?: GatewayMetrics
}

export function workerKey(n: unknown): string {
  const k = String(n === undefined || n === null || n === '' ? 'default' : n)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .slice(0, 24)
  return k || 'default'
}

export function workerState(ctx: WorkersCtx, name: unknown): WorkerRecord {
  const key = workerKey(name)
  const found = ctx.WORKERS.get(key)
  if (found) return found
  const used = new Set(Array.from(ctx.WORKERS.values()).map((x) => x.port))
  let p = ctx.WORKER_PORT
  while (used.has(p)) p += 1 // 端口顺延，避免两个实例撞车
  const w: WorkerRecord = {
    name: key,
    child: null,
    port: p,
    ready: false,
    startedAt: null,
    gpu: null,
    pid: null,
    lastError: null,
    stdoutTail: '',
    stderrTail: '',
    state: 'stopped',
    startDeadlineAt: null,
    lastExit: null,
    lastErrorAt: null,
    malformedLines: 0,
    stdout: createTextCapture(4000),
    stderr: createTextCapture(4000),
  }
  ctx.WORKERS.set(key, w)
  return w
}

export function workerAlive(w: WorkerRecord | null | undefined): boolean {
  return !!(w && w.child && w.child.exitCode === null && !w.child.signalCode)
}

export function workerSnapshot(w: WorkerRecord): Record<string, unknown> {
  const stdout = w.stdout ?? createTextCapture(4000)
  const stderr = w.stderr ?? createTextCapture(4000)
  return {
    name: w.name,
    alive: workerAlive(w),
    ready: w.ready,
    state: w.state,
    pid: w.pid,
    port: w.port,
    startedAt: w.startedAt,
    startDeadlineAt: w.startDeadlineAt,
    lastExit: w.lastExit,
    lastErrorAt: w.lastErrorAt,
    malformedLines: w.malformedLines || 0,
    uptimeMs: w.startedAt ? Date.now() - w.startedAt : null,
    idleMs: w.lastUsed ? Date.now() - w.lastUsed : null,
    gpu: w.gpu,
    boot: w.boot || null,
    lastError: w.lastError,
    stdoutTail: w.stdoutTail ? w.stdoutTail.slice(-1200) : null,
    stderrTail: w.stderrTail ? w.stderrTail.slice(-1200) : null,
    stdout: captureMeta(stdout),
    stderr: captureMeta(stderr),
  }
}

export function resetWorkerCapture(w: WorkerRecord, cap = 4000): void {
  w.stdout = createTextCapture(cap)
  w.stderr = createTextCapture(cap)
  w.stdoutTail = ''
  w.stderrTail = ''
}

export function appendWorkerCapture(
  w: WorkerRecord,
  which: 'stdout' | 'stderr',
  text: string,
): void {
  const current = w[which] ?? createTextCapture(4000)
  const next = appendTextCapture(current, text)
  w[which] = next
  if (which === 'stdout') w.stdoutTail = next.tail
  else w.stderrTail = next.tail
}

export type WorkerRpcReason = 'worker_closed' | 'worker_eof' | 'worker_timeout'

export interface WorkerRpcEvidence {
  rpcReason: WorkerRpcReason
  bytesRead: number
  malformedLines: number
  malformedSamples?: string[]
  stderrTail: string
  timeoutMs?: number
}

export class WorkerRpcError extends Error {
  readonly code = 'worker_rpc_failed'
  readonly stage = 'transport'
  readonly rpcReason: WorkerRpcReason
  readonly bytesRead: number
  readonly malformedLines: number
  readonly malformedSamples: string[]
  readonly stderrTail: string
  readonly timedOut: boolean
  readonly retryable: boolean
  readonly timeoutMs?: number
  constructor(
    reason: WorkerRpcReason,
    message: string,
    fields: Omit<WorkerRpcEvidence, 'rpcReason'>,
  ) {
    super(message)
    this.name = 'WorkerRpcError'
    this.rpcReason = reason
    this.bytesRead = fields.bytesRead
    this.malformedLines = fields.malformedLines
    this.malformedSamples = fields.malformedSamples ?? []
    this.stderrTail = fields.stderrTail
    this.timedOut = reason === 'worker_timeout'
    this.retryable = true
    if (fields.timeoutMs !== undefined) this.timeoutMs = fields.timeoutMs
  }
  evidence(): WorkerRpcEvidence {
    return {
      rpcReason: this.rpcReason,
      bytesRead: this.bytesRead,
      malformedLines: this.malformedLines,
      ...(this.malformedSamples.length ? { malformedSamples: this.malformedSamples.slice() } : {}),
      stderrTail: this.stderrTail,
      ...(this.timeoutMs !== undefined ? { timeoutMs: this.timeoutMs } : {}),
    }
  }
}

export function isWorkerRpcError(error: unknown): error is WorkerRpcError {
  if (error instanceof WorkerRpcError) return true
  if (!error || typeof error !== 'object') return false
  const e = error as Partial<WorkerRpcError>
  return e.name === 'WorkerRpcError' && typeof e.rpcReason === 'string'
}

export function workerList(ctx: WorkersCtx): Array<Record<string, unknown>> {
  return Array.from(ctx.WORKERS.values()).map((w) => workerSnapshot(w))
}

/** 与 worker 的单次请求-应答（每次新建短连接，避免残留状态） */
export function workerCall(
  w: WorkerRecord,
  req: Record<string, unknown>,
  timeoutMs = 120000,
): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = Math.floor(Math.random() * 1e9)
    const s = net.connect({ host: '127.0.0.1', port: w.port })
    const decoder = new StringDecoder('utf8')
    let buf = ''
    let settled = false
    let bytesRead = 0
    let malformedLines = 0
    const malformedSamples: string[] = []
    const timer = setTimeout(() => {
      fail(
        'worker_timeout',
        'worker 响应超时 ' + timeoutMs + 'ms（长代码会占住 worker；可 op=status 看状态）',
        timeoutMs,
      )
    }, timeoutMs)
    const finish = (reason: WorkerRpcReason | null, message?: string, timeout?: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        s.destroy()
      } catch {
        /* ignore */
      }
      if (reason) {
        w.malformedLines = (w.malformedLines || 0) + malformedLines
        const error = new WorkerRpcError(reason, message || reason, {
          bytesRead,
          malformedLines,
          malformedSamples,
          stderrTail: String(w.stderr?.tail || w.stderrTail || '').slice(-500),
          ...(timeout !== undefined ? { timeoutMs: timeout } : {}),
        })
        reject(error)
      }
    }
    const fail = (reason: WorkerRpcReason, message?: string, timeout?: number): void => {
      finish(reason, message, timeout)
    }
    const done = (v: Record<string, unknown>): void => {
      if (settled) return
      w.malformedLines = (w.malformedLines || 0) + malformedLines
      settled = true
      clearTimeout(timer)
      try {
        s.destroy()
      } catch {
        /* ignore */
      }
      resolve(v)
    }
    const consume = (line: string): boolean => {
      if (!line.trim()) return false
      let obj: Record<string, unknown> | null
      try {
        obj = JSON.parse(line) as Record<string, unknown>
      } catch {
        malformedLines += 1
        if (malformedSamples.length < 3) malformedSamples.push(redactText(line).slice(0, 200))
        return false
      }
      if (!obj || typeof obj !== 'object') {
        malformedLines += 1
        if (malformedSamples.length < 3) malformedSamples.push(redactText(line).slice(0, 200))
        return false
      }
      if (obj.id !== undefined && obj.id !== null && obj.id !== id) return false
      done(obj)
      return true
    }
    s.once('connect', () => s.write(JSON.stringify(Object.assign({ id: id }, req)) + '\n'))
    s.once('error', (e) => {
      fail('worker_closed', String((e as Error).message || e))
    })
    s.once('end', () => {
      const tail = decoder.end()
      buf += tail
      while (!settled) {
        const nl = buf.indexOf('\n')
        if (nl < 0) break
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (consume(line)) return
      }
      fail('worker_eof', 'worker 响应未完成即关闭（EOF）')
    })
    s.once('close', () => {
      fail('worker_closed', 'worker 连接已关闭')
    })
    s.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      bytesRead += bytes.length
      buf += decoder.write(bytes)
      while (!settled) {
        const nl = buf.indexOf('\n')
        if (nl < 0) break
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (consume(line)) return
      }
    })
  })
}
