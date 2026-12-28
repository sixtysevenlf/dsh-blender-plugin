// worker 启动与就绪
import path from 'node:path'
import fs from 'node:fs'
import { winToWsl, wslToWin } from '../../config/platform.js'
import { assertBlenderExe, blenderExeSource } from '../exe-guard.js'
import { errorMessage } from '../../core/json.js'
import { snapshotObservationContext } from '#shared/observability/context.js'
import type { WorkerRecord, WorkersCtx } from './api.js'
import {
  appendWorkerCapture,
  resetWorkerCapture,
  workerAlive,
  workerCall,
  workerSnapshot,
  workerState,
  workerKey,
} from './api.js'
import { processChildShim } from '../../capabilities/process-supervisor.js'
import type { ProcessHandle, ProcessSupervisor } from '../../capabilities/process-supervisor.js'

// assertBlenderExe 提到 runtime/execution/exe-guard.ts（job 通道共用），这里保持旧导出名兼容。
export { assertBlenderExe } from '../exe-guard.js'

export interface WorkerInfo {
  timedOut?: boolean
  ok?: Record<string, unknown>
  exited?: boolean
  code?: number | null
  signal?: NodeJS.Signals | null
  spawnErr?: Error
}

function prepareBootFile(
  ctx: WorkersCtx,
  w: WorkerRecord,
  opts: Record<string, unknown>,
): string | null {
  // preload —— boot 文件 = ctx.kernelBootstrap + 每个地址一行 import（模块自己取 K.api）。
  const preloadRaw = opts.preload === undefined || opts.preload === null ? [] : opts.preload
  const preloadList = (Array.isArray(preloadRaw) ? preloadRaw : String(preloadRaw).split(','))
    .map((x) => String(x).trim())
    .filter(Boolean)
  if (!preloadList.length) return null
  try {
    const bootWsl = path.join(
      winToWsl(ctx.paths.WIN_TMP),
      'worker_boot_' + workerKey(w.name) + '.py',
    )
    fs.mkdirSync(path.dirname(bootWsl), { recursive: true })
    const bootSrc = [ctx.kernelBootstrap]
      .concat(preloadList.map((m) => ctx.pyImportExpr(m)))
      .join(String.fromCharCode(10))
    fs.writeFileSync(bootWsl, bootSrc, 'utf8')
    return wslToWin(bootWsl)
  } catch (e) {
    const err: Error & { hint?: string } = new Error(
      'worker preload 前导写盘失败：' + errorMessage(e),
    )
    err.hint = '检查 workDir 是否可写（DSH_BLENDER_WORKDIR）'
    throw err
  }
}

function buildWorkerArgs(
  ctx: WorkersCtx,
  port: number,
  gpuMode: string,
  engineMode: string,
  bootWin: string | null,
): string[] {
  const args: string[] = [
    '-b',
    '--factory-startup',
    '--python',
    wslToWin(ctx.paths.pyModuleEntry('worker').file),
    '--',
    '--port',
    String(port),
    '--gpu',
    gpuMode,
    '--engine',
    engineMode,
    '--frame-dir',
    String(ctx.paths.WIN_TMP),
  ]
  if (bootWin) args.push('--boot', bootWin)
  return args
}

function buildWorkerEnv(ctx: WorkersCtx, opts: Record<string, unknown>): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = Object.assign({}, process.env, {
    PYTHONIOENCODING: 'utf-8',
    DSH_WORKER_FRAME_DIR: String(ctx.paths.WIN_TMP),
  })
  if (opts.useUserConfig) {
    if (ctx.paths.USER_CONFIG_WIN) childEnv.BLENDER_USER_CONFIG = ctx.paths.USER_CONFIG_WIN
    if (ctx.paths.USER_SCRIPTS_WIN) childEnv.BLENDER_USER_SCRIPTS = ctx.paths.USER_SCRIPTS_WIN
  }
  return childEnv
}

/** Start through the supervisor and resolve readiness from its output/exit streams. */
function startWorkerProcess(
  ctx: WorkersCtx,
  w: WorkerRecord,
  args: string[],
  env: NodeJS.ProcessEnv,
  opts: Record<string, unknown>,
  supervisor: ProcessSupervisor,
): { handle: ProcessHandle; info: Promise<WorkerInfo> } {
  let resolveInfo!: (info: WorkerInfo) => void
  const info = new Promise<WorkerInfo>((resolve) => {
    resolveInfo = resolve
  })
  let settled = false
  let timer: NodeJS.Timeout | null = null
  let markerBuf = ''
  const settle = (value: WorkerInfo): void => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    resolveInfo(value)
  }
  const handle = supervisor.start({
    command: ctx.blenderExe as string,
    args,
    env,
    timeoutMs: 0, // readiness timeout is owned here; a ready worker must not be killed later
    logCap: 4000,
    onStdout: (text) => {
      appendWorkerCapture(w, 'stdout', text)
      markerBuf = (markerBuf + text).slice(-65536)
      const m = markerBuf.match(/DSH_WORKER (\{[\s\S]*?\})\s*(\r?\n|$)/)
      if (!m) return
      try {
        settle({ ok: JSON.parse(m[1]) as Record<string, unknown> })
      } catch (e) {
        /* 继续攒 */
      }
    },
    onStderr: (text) => {
      appendWorkerCapture(w, 'stderr', text)
    },
  })
  w.child = processChildShim(handle)
  w.pid = handle.pid
  timer = setTimeout(
    () => {
      settle({ timedOut: true })
      void handle.cancel().catch(() => undefined)
    },
    Math.max(20000, Number(opts.startTimeoutMs) || 90000),
  )
  void handle.done.then((result) => {
    if (settled) return
    if (result.failure) {
      const error = new Error(result.failure.root_cause) as NodeJS.ErrnoException
      error.code = String(result.failure.evidence.code || '')
      settle({ spawnErr: error })
      return
    }
    settle({ exited: true, code: result.code, signal: result.signal })
  })
  return { handle, info }
}

function assertWorkerReady(
  ctx: WorkersCtx,
  w: WorkerRecord,
  handle: ProcessHandle,
  info: WorkerInfo,
): Record<string, unknown> {
  if (info.spawnErr) {
    const spawnErr = info.spawnErr as NodeJS.ErrnoException
    const exeMissing = String(spawnErr.code || '') === 'ENOENT'
    w.state = 'failed'
    w.lastErrorAt = Date.now()
    const e: Error & {
      hint?: string
      code?: string
      stage?: string
      fix?: string
      fallback?: { kind: string; summary: string }
      evidence?: Record<string, unknown>
    } = new Error(
      'worker 起不来（' +
        String(ctx.blenderExe) +
        '）：' +
        String((info.spawnErr && info.spawnErr.message) || info.spawnErr),
    )
    e.hint = exeMissing
      ? 'blenderExe 指向的文件不存在；设置 DSH_BLENDER_EXE 或 dsh-blender.config.json 的 blenderExe 为真实 blender.exe，改完重启 DSH，再 blender_run op=start 重试'
      : '检查 blenderExe 配置与 blender/python/dsh_blender_runtime/core/worker.py 是否存在'
    if (exeMissing) {
      // 安全 fallback：spawn ENOENT 不是未知后端故障，而是可执行的配置错误。
      e.code = 'blender_exe_missing'
      e.stage = 'config'
      e.fix = e.hint
      e.fallback = {
        kind: 'unavailable',
        summary: '没有可执行的 Blender 时无法启动无头 worker；不会启动可见 GUI 或伪造渲染。',
      }
      e.evidence = {
        blenderExe: String(ctx.blenderExe || ''),
        spawnError: String(spawnErr.code || ''),
      }
    } else {
      e.code = 'job_spawn_failed'
      e.stage = 'spawn'
      e.fix =
        '检查 Blender 可执行权限、路径与启动环境；EACCES/EPERM 需要修正文件权限或改用有执行权限的路径。'
      e.evidence = {
        blenderExe: String(ctx.blenderExe || ''),
        spawnError: String(spawnErr.code || ''),
        errno: spawnErr.code || null,
        message: String(spawnErr.message || ''),
      }
    }
    w.lastError = e.message
    throw e
  }
  if (!info.ok) {
    w.state = 'failed'
    w.lastErrorAt = Date.now()
    const e: Error & { hint?: string } = new Error(
      'worker 未就绪：' + JSON.stringify(info).slice(0, 200),
    )
    e.hint = 'worker stderr 尾部：' + String(w.stderrTail || '').slice(-500)
    w.lastError = e.message
    void handle.cancel().catch(() => undefined)
    throw e
  }
  const boot = (info.ok.boot || null) as {
    ok?: boolean
    error?: unknown
    stderr?: unknown
  } | null
  if (boot && boot.ok === false) {
    const e: Error & { hint?: string } = new Error(
      'worker boot/preload 失败：' + String(boot.error || 'unknown'),
    )
    e.hint =
      'boot stderr 尾部：' +
      String(boot.stderr || '').slice(-500) +
      '；检查 preload 模块名（blender/python/dsh_blender_runtime/<domain>/<name>.py）'
    w.state = 'failed'
    w.lastError = e.message
    w.lastErrorAt = Date.now()
    void handle.cancel().catch(() => undefined)
    throw e
  }
  return info.ok
}

async function warmupWorker(w: WorkerRecord): Promise<Record<string, unknown>> {
  try {
    const wr = await workerCall(w, { op: 'see', spec: { width: 64, height: 36, aa: '2' } }, 60000)
    return { ok: !!(wr && wr.ok !== false), ms: (wr && wr.ms) || null }
  } catch (err) {
    return {
      ok: false,
      error: String((err as { message?: unknown }).message || err).slice(0, 200),
    }
  }
}

function emitWorkerEvent(
  ctx: WorkersCtx,
  level: 'info' | 'warn' | 'error',
  event: string,
  fields: Record<string, unknown>,
): void {
  const observation = snapshotObservationContext() || {}
  const trace = Object.fromEntries(
    Object.entries(observation).filter(([, value]) => typeof value === 'string' && value),
  )
  try {
    ctx.logger?.[level](event, { ...fields, ...trace })
  } catch {
    /* logging must not break worker lifecycle */
  }
}

function watchWorkerExit(ctx: WorkersCtx, w: WorkerRecord, handle: ProcessHandle): void {
  void handle.done.then((result) => {
    const at = Date.now()
    const expected = w.state === 'stopping'
    const code = result.code ?? null
    const signal = result.signal ?? null
    w.lastExit = { code, signal, at, expected }
    w.lastErrorAt = at
    w.ready = false
    w.state = expected ? 'stopped' : 'failed'
    if (!expected) {
      w.lastError =
        w.lastError ||
        'worker exited unexpectedly (code=' + String(code) + ', signal=' + String(signal) + ')'
      ctx.metrics.workerExits = Number(ctx.metrics.workerExits || 0) + 1
    }
    try {
      const reason = expected ? 'stop' : code === 0 && signal === null ? 'exit' : 'error'
      ctx.gatewayMetrics?.recordWorkerExit(reason)
      ctx.gatewayMetrics?.recordWorkerStates(ctx.WORKERS)
    } catch {
      /* ignore */
    }
    emitWorkerEvent(ctx, expected ? 'info' : 'error', 'worker_exited', {
      name: w.name,
      workerName: w.name,
      pid: w.pid ?? handle.pid ?? null,
      code,
      signal,
      at,
      expected,
      state: w.state,
    })
  })
}

// BLENDER_EXE 为空时 spawn() 会同步抛 Node 的 TypeError，child.on('error')
// 与 assertWorkerReady 的 hint 都走不到。启动前预检（实现在 exe-guard.ts），给出可执行的配置指引。
export async function workerStart(
  ctx: WorkersCtx,
  opts: Record<string, unknown> = {},
  nameArg?: unknown,
): Promise<Record<string, unknown>> {
  const w = workerState(ctx, nameArg !== undefined ? nameArg : opts.name)
  if (workerAlive(w) && w.ready) return workerSnapshot(w)
  try {
    return await workerStartInner(ctx, w, opts)
  } catch (e) {
    try {
      ctx.gatewayMetrics?.recordWorkerStart('failed')
      ctx.gatewayMetrics?.recordWorkerExit('spawn_failed')
      ctx.gatewayMetrics?.recordWorkerStates(ctx.WORKERS)
    } catch {
      /* ignore */
    }
    throw e
  }
}

async function workerStartInner(
  ctx: WorkersCtx,
  w: WorkerRecord,
  opts: Record<string, unknown>,
  _nameArg?: unknown,
): Promise<Record<string, unknown>> {
  // 预检必须在 prepareBootFile 写盘与 spawn 之前：exe 为空时不再触发 Node 原始 TypeError。
  assertBlenderExe(ctx.blenderExe, blenderExeSource(ctx.config))
  if (w.child) {
    try {
      w.child.kill('SIGKILL')
    } catch (e) {}
    w.child = null
  }
  const port = Number(opts.port) || w.port
  const gpuMode = String(opts.gpu === undefined || opts.gpu === null ? 'auto' : opts.gpu)
  const engineMode = String(
    opts.engine === undefined || opts.engine === null ? 'eevee' : opts.engine,
  )
  const bootWin = prepareBootFile(ctx, w, opts)
  const args = buildWorkerArgs(ctx, port, gpuMode, engineMode, bootWin)
  const supervisor = ctx.supervisor
  if (!supervisor) throw new Error('worker start requires the App ProcessSupervisor')
  const now = Date.now()
  w.port = port
  w.ready = false
  w.state = 'starting'
  w.startedAt = now
  w.startDeadlineAt = now + Math.max(20000, Number(opts.startTimeoutMs) || 90000)
  w.gpu = null
  w.pid = null
  w.lastError = null
  w.lastErrorAt = null
  w.lastExit = null
  w.malformedLines = 0
  resetWorkerCapture(w, 4000)
  const started = startWorkerProcess(ctx, w, args, buildWorkerEnv(ctx, opts), opts, supervisor)
  const info = await started.info
  const okRec = assertWorkerReady(ctx, w, started.handle, info)
  const okPid = typeof okRec.pid === 'number' ? okRec.pid : null
  w.ready = true
  w.state = 'ready'
  w.startDeadlineAt = null
  w.gpu = okRec.gpu || null
  w.pid = okPid || started.handle.pid
  w.boot = (info.ok && info.ok.boot) || null
  w.lastUsed = Date.now()
  ctx.metrics.workerStarts++
  watchWorkerExit(ctx, w, started.handle)
  // 交互式 headless：首帧 Workbench 渲染有 ~1 s 的渲染器初始化（本机实测 first 1003ms / second 13ms）。
  // 在 start 时做一次极小 warmup（64×36），把这一秒付掉；之后每次 see 才是 10–40ms。
  let warm: Record<string, unknown> | null = null
  if (opts.warmup !== false) warm = await warmupWorker(w)
  try {
    ctx.gatewayMetrics?.recordWorkerStart('success')
    ctx.gatewayMetrics?.recordWorkerStates(ctx.WORKERS)
  } catch {
    /* ignore */
  }
  return Object.assign(workerSnapshot(w), { hello: info.ok, warmup: warm })
}
