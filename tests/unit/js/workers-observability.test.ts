import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { appendTextCapture, createTextCapture } from '../../../runtime/execution/capture.js'
import {
  WorkerRpcError as WorkerRpcErrorClass,
  isWorkerRpcError,
  workerCall,
  workerSnapshot,
  workerState,
  appendWorkerCapture as appendWorkerCaptureApi,
  resetWorkerCapture,
} from '../../../runtime/execution/workers/api.js'
import { createWorkersApi } from '../../../runtime/execution/workers/index.js'
import { testConfig } from '../../helpers/config.js'
import { createJobQueue } from '../../../runtime/services/jobs/queue.js'
import { createWorkerRoutes } from '../../../runtime/http/routes/worker.js'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

void WorkerRpcErrorClass
const servers: net.Server[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) {
    try {
      s.close()
    } catch {
      /* ignore */
    }
  }
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

function ctxBufferInitial(): never {
  throw new Error('unused')
}
void ctxBufferInitial

function workers() {
  return createWorkersApi({
    kernelBootstrap: 'K = 1',
    paths: {
      WIN_TMP: 'C:/fake/tmp',
      WSL_TMP: 'C:/fake/tmp',
      USER_CONFIG_WIN: 'C:/fake/c',
      USER_SCRIPTS_WIN: 'C:/fake/s',
      blenderJoin: (...p: string[]) => p.join('/'),
      pyModuleEntry: () => ({ file: 'C:/fake/worker.py' }),
    } as never,
    blenderExe: 'C:/fake/blender.exe',
    config: testConfig(),
    metrics: { workerStarts: 0, workerExecs: 0 },
    pyImportExpr: () => '',
  })
}

async function listen(
  handler: (socket: net.Socket) => void,
): Promise<{ port: number; worker: ReturnType<ReturnType<typeof workers>['workerState']> }> {
  const server = net.createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as net.AddressInfo
  const api = workers()
  const worker = api.workerState('obs')
  worker.port = address.port
  worker.stderrTail = 'stderr-tail-value'
  return { port: address.port, worker }
}

describe('worker RPC observability', () => {
  it('decodes split multi-byte UTF-8 without corruption', async () => {
    const { worker } = await listen((socket) => {
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        const nl = buf.indexOf('\n')
        if (nl < 0) return
        const req = JSON.parse(buf.slice(0, nl)) as { id: number }
        const frame = Buffer.concat([
          Buffer.from(JSON.stringify({ id: req.id, text: '中文😀' }), 'utf8'),
          Buffer.from('\n'),
        ])
        const emoji = Buffer.from('😀', 'utf8')
        const at = frame.indexOf(emoji)
        socket.write(frame.subarray(0, at + 2))
        setTimeout(() => socket.write(frame.subarray(at + 2)), 5)
      })
    })
    const r = await workerCall(worker, { op: 'exec', code: '1' }, 2000)
    expect(r.text).toBe('中文😀')
  })

  it('fails immediately on EOF with rpcReason, byte count, malformed count and stderr tail', async () => {
    const { worker } = await listen((socket) => {
      socket.once('data', () => {
        socket.write('not-json-line\n{"partial":')
        socket.end()
      })
    })
    const started = Date.now()
    const err = (await workerCall(worker, { op: 'exec', code: '1' }, 5000).catch(
      (e) => e,
    )) as WorkerRpcErrorClass
    expect(Date.now() - started).toBeLessThan(1500)
    expect(err).toBeInstanceOf(WorkerRpcErrorClass)
    expect(isWorkerRpcError(err)).toBe(true)
    expect(err.rpcReason).toBe('worker_eof')
    expect(err.bytesRead).toBeGreaterThan(0)
    expect(err.malformedLines).toBeGreaterThanOrEqual(1)
    expect(err.evidence().malformedSamples?.length).toBeGreaterThanOrEqual(1)
    expect(err.evidence().stderrTail).toContain('stderr-tail-value')
    expect(worker.malformedLines).toBeGreaterThanOrEqual(1)
  })

  it('fails on abrupt close and timeout without waiting full default timeout', async () => {
    // RST before the client receives any response bytes: no data event is
    // guaranteed, so byte accounting must stay exactly 0 while failing fast.
    const { worker } = await listen((socket) => {
      socket.once('data', () => {
        socket.resetAndDestroy()
      })
    })
    const started = Date.now()
    const closed = (await workerCall(worker, { op: 'exec', code: '1' }, 5000).catch(
      (e) => e,
    )) as WorkerRpcErrorClass
    expect(Date.now() - started).toBeLessThan(1500)
    expect(['worker_closed', 'worker_eof']).toContain(closed.rpcReason)
    expect(closed.bytesRead).toBe(0)
    expect(closed.evidence().bytesRead).toBe(0)

    // Deterministic graceful EOF after partial response bytes: TCP preserves
    // write-then-FIN ordering, so the client must count every delivered byte.
    const partialText = '{"partial":'
    const eofCase = await listen((socket) => {
      socket.once('data', () => socket.end(partialText))
    })
    const eofStarted = Date.now()
    const partial = (await workerCall(eofCase.worker, { op: 'exec', code: '1' }, 5000).catch(
      (e) => e,
    )) as WorkerRpcErrorClass
    expect(Date.now() - eofStarted).toBeLessThan(1500)
    expect(partial.rpcReason).toBe('worker_eof')
    expect(partial.bytesRead).toBe(Buffer.byteLength(partialText, 'utf8'))
    expect(partial.evidence().bytesRead).toBe(Buffer.byteLength(partialText, 'utf8'))

    const slow = await listen(() => {})
    const timed = (await workerCall(slow.worker, { op: 'exec' }, 30).catch(
      (e) => e,
    )) as WorkerRpcErrorClass
    expect(timed).toBeInstanceOf(WorkerRpcErrorClass)
    expect(timed.rpcReason).toBe('worker_timeout')
    expect(timed.timedOut).toBe(true)
    expect(timed.evidence().timeoutMs).toBe(30)
  })

  it('keeps capture metadata bounded with byte counters', () => {
    let c = createTextCapture(32)
    c = appendTextCapture(c, 'x'.repeat(100))
    expect(c.tail.length).toBe(32)
    expect(c.totalBytes).toBe(100)
    expect(c.capturedBytes).toBe(32)
    expect(c.omittedBytes).toBe(68)
    expect(c.truncated).toBe(true)
    const api = workers()
    const w = api.workerState('caps')
    resetWorkerCapture(w, 16)
    appendWorkerCaptureApi(w, 'stdout', 'abcdefghijklmnopqrstuvwxyz')
    const snap = workerSnapshot(w) as any
    expect(snap.stdout.totalBytes).toBe(26)
    expect(snap.stdout.truncated).toBe(true)
    expect(snap.stdoutTail.length).toBeLessThanOrEqual(16)
    expect(snap.state).toBe('stopped')
    expect(appendWorkerCaptureApi).toBeTruthy()
  })

  it('maps direct HTTP WorkerRpcError to internal_error with rpc evidence only', async () => {
    const failure = new WorkerRpcErrorClass('worker_eof', 'worker closed before response', {
      bytesRead: 21,
      malformedLines: 1,
      malformedSamples: ['not-json'],
      stderrTail: 'worker tail',
    })
    const routes = createWorkerRoutes({
      engine: {
        worker: {
          exec: async () => {
            throw failure
          },
        },
      },
      stats: {},
    } as never)
    let body: any
    await routes.worker({
      payload: { op: 'exec', code: '1' },
      stream: async (producer: () => Promise<unknown>) => {
        body = await producer()
      },
    } as never)
    expect(body.code).toBe('internal_error')
    expect(body.stage).toBeTruthy()
    expect(body.error).toContain('worker closed before response')
    expect(body.evidence).toMatchObject({
      rpcReason: 'worker_eof',
      bytesRead: 21,
      malformedLines: 1,
      stderrTail: 'worker tail',
    })
    expect(body.code).not.toBe('addon_error')
  })

  it('maps WorkerRpcError at the job execution boundary and preserves evidence', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-job-rpc-'))
    dirs.push(home)
    const store = new JobStore({ homeDir: home, queueFile: join(home, 'queue', 'queue.json') })
    const executor = (failure: WorkerRpcErrorClass) => ({
      start: () => ({
        pid: 10,
        cancel: async () => {},
        done: Promise.reject(failure),
      }),
    })
    const timeout = new WorkerRpcErrorClass('worker_timeout', 'timeout', {
      bytesRead: 12,
      malformedLines: 2,
      malformedSamples: ['bad'],
      stderrTail: 'tail',
      timeoutMs: 5,
    })
    const q1 = createJobQueue({
      store,
      executor: executor(timeout),
      capacity: { pending: 8, gpu: 1, cpu: 1, ownerQuota: 1 },
    } as never)
    const job = q1.submit(
      { agentId: 'a', hostId: 'h', dshSessionId: 's' },
      {
        kind: 'render',
        file: 'a.blend',
        frames: '1',
        engine: 'eevee',
        output: join(home, 'a.png'),
      },
    )
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
      if (['completed', 'failed', 'canceled'].includes(store.get(job.id)?.state || '')) break
    }
    const failed = store.get(job.id)!
    expect(failed.state).toBe('failed')
    expect(failed.error).toMatchObject({ code: 'job_timeout' })
    expect(failed.error?.evidence).toMatchObject({
      rpcReason: 'worker_timeout',
      bytesRead: 12,
      malformedLines: 2,
      stderrTail: 'tail',
    })
    await q1.close()

    const eof = new WorkerRpcErrorClass('worker_eof', 'eof', {
      bytesRead: 3,
      malformedLines: 0,
      stderrTail: 'st',
    })
    const store2 = new JobStore({
      homeDir: home,
      queueFile: join(home, 'queue2', 'queue.json'),
    })
    const q2 = createJobQueue({
      store: store2,
      executor: executor(eof),
      capacity: { pending: 8, gpu: 1, cpu: 1, ownerQuota: 1 },
    } as never)
    const j2 = q2.submit(
      { agentId: 'a', hostId: 'h', dshSessionId: 's' },
      {
        kind: 'render',
        file: 'b.blend',
        frames: '1',
        engine: 'eevee',
        output: join(home, 'b.png'),
      },
    )
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
      if (['completed', 'failed', 'canceled'].includes(store2.get(j2.id)?.state || '')) break
    }
    const f2 = store2.get(j2.id)!
    expect(f2.error).toMatchObject({ code: 'job_execution_failed' })
    expect(f2.error?.evidence).toMatchObject({
      rpcReason: 'worker_eof',
      bytesRead: 3,
      stderrTail: 'st',
    })
    expect(workerState).toBeTruthy()
    await q2.close()
  })
})
