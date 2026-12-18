// ProcessSupervisor: the only long-running child-process boundary.
//
// It owns executable preflight, timeout, a bounded log ring, process-tree
// termination on Windows/POSIX, ENOENT/EACCES classification and orphan
// cleanup. Callers get a handle whose `done` resolves only after the child has
// exited; `cancel()` resolves only after that same guarantee.
import fs from 'node:fs'
import path from 'node:path'
import { execFile, execFileSync, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { availabilityFailure } from '#shared/protocol/availability.js'
import type { AvailabilityFailure } from '#shared/protocol/availability.js'

const DEFAULT_LOG_CAP = 64 * 1024
const PROCESS_START_TIMEOUT_MS = 5000
const processStartCache = new Map<number, number>()

function floorSecond(ms: number): number | null {
  return Number.isFinite(ms) ? Math.floor(ms / 1000) * 1000 : null
}

function parseDateToSecond(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const normalized = trimmed.replace(/\.(\d{3})\d+/, '.$1')
  return floorSecond(Date.parse(normalized))
}

/**
 * Read a process's start time (floored to a second) with a bounded sync probe.
 * Failures return null and callers must fail closed (never steal a live lock).
 */
export function readProcessStartedAt(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const cached = processStartCache.get(pid)
  if (cached !== undefined) return cached
  try {
    let value: number | null
    if (process.platform === 'linux') {
      const stat = fs.readFileSync('/proc/' + String(pid) + '/stat', 'utf8')
      const closeParen = stat.lastIndexOf(')')
      if (closeParen < 0) return null
      const fields = stat
        .slice(closeParen + 1)
        .trim()
        .split(/\s+/)
      const ticks = Number(fields[19])
      if (!Number.isFinite(ticks) || ticks < 0) return null
      const procStat = fs.readFileSync('/proc/stat', 'utf8')
      const match = /^btime\s+(\d+)/m.exec(procStat)
      if (!match) return null
      const btime = Number(match[1])
      if (!Number.isFinite(btime) || btime <= 0) return null
      value = floorSecond((btime + ticks / 100) * 1000)
    } else if (process.platform === 'win32') {
      const command =
        '(Get-Process -Id ' +
        String(pid) +
        " -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')"
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        { encoding: 'utf8', timeout: PROCESS_START_TIMEOUT_MS, windowsHide: true },
      )
      value = parseDateToSecond(String(out))
    } else {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
        encoding: 'utf8',
        timeout: PROCESS_START_TIMEOUT_MS,
      })
      value = parseDateToSecond(String(out))
    }
    if (value !== null) processStartCache.set(pid, value)
    return value
  } catch {
    return null
  }
}

export interface ProcessSpec {
  command: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** 0 disables the timeout (GUI launch). */
  timeoutMs: number
  logCap?: number
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
  /** Leave the child in its own group (defaults to true on POSIX). */
  detached?: boolean
  /** Unref a detached GUI process so the Gateway can exit. */
  unref?: boolean
  /** `ignore` keeps stdout/stderr empty (GUI launch); `pipe-all` also pipes stdin. */
  stdio?: 'pipe' | 'ignore' | 'pipe-all'
}

export interface ProcessResult {
  code: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  canceled: boolean
  stdout: string
  stderr: string
  failure: AvailabilityFailure | null
}

export interface ProcessHandle {
  pid: number | null
  done: Promise<ProcessResult>
  cancel: () => Promise<void>
  /**
   * Resolves with the spawn failure (ENOENT/EACCES/preflight) or null once the
   * child was spawned. Lets a detached launch report an async 'error' without
   * waiting for the process to exit.
   */
  spawnFailure: Promise<AvailabilityFailure | null>
  /** Raw child for callers that own a stream protocol (vision/display); kill via cancel. */
  child?: ChildProcess
}

export interface ProcessSupervisor {
  start(spec: ProcessSpec): ProcessHandle
  reapOrphans(): Promise<number>
  dispose(): Promise<void>
}

export interface ProcessSupervisorOptions {
  homeDir: string
  /** Default log cap; a spec may override. */
  logCap?: number
  /** Test seams; production uses node:child_process and process.kill. */
  spawnImpl?: SpawnLike
  killTreeImpl?: (pid: number) => Promise<void>
  platform?: NodeJS.Platform
  now?: () => number
  supervisorId?: string
  /** Busy timeout for dispose: a child that never emits close must not hang shutdown. */
  disposeTimeoutMs?: number
  /** Skip executable preflight (tests that inject a fake spawn). */
  preflight?: boolean
}

type SpawnLike = (
  command: string,
  args: readonly string[],
  options: Record<string, unknown>,
) => ChildLike

interface ChildLike {
  pid?: number | undefined
  stdout?: { on: (event: 'data', cb: (chunk: Buffer | string) => void) => unknown } | null
  stderr?: { on: (event: 'data', cb: (chunk: Buffer | string) => void) => unknown } | null
  on: (event: 'error' | 'close', cb: (...args: unknown[]) => void) => unknown
  kill?: (signal?: NodeJS.Signals) => boolean
  unref?: () => void
}

interface PidEntry {
  pid: number
  startedAt: number
  command: string
}

interface RunState {
  spec: ProcessSpec
  cap: number
  child: ChildLike | null
  handle: ProcessHandle
  stdout: string
  stderr: string
  settled: boolean
  timedOut: boolean
  canceled: boolean
  spawnError: unknown
  timer: NodeJS.Timeout | null
  resolveDone: (result: ProcessResult) => void
  resolveSpawn: (failure: AvailabilityFailure | null) => void
  spawnResolved: boolean
}

function failure(
  code: string,
  rootCause: string,
  fix: string,
  evidence: Record<string, unknown> = {},
): AvailabilityFailure {
  return availabilityFailure({
    stage: 'spawn',
    code,
    rootCause,
    fix,
    fallback: { kind: 'unavailable', summary: rootCause },
    evidence,
  })
}

function executableCandidates(command: string): string[] {
  const win = process.platform === 'win32'
  const exts = win
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  const hasExt = path.extname(command) !== ''
  const names = hasExt ? [command] : exts.map((ext) => command + (win ? ext.toLowerCase() : ext))
  return names
}

/** Resolve a bare command through PATH, or a path-like command as given. */
export function resolveExecutable(command: string, cwd?: string): string | null {
  if (!command.trim()) return null
  const hasSeparator = command.includes('/') || command.includes('\\')
  if (hasSeparator || path.isAbsolute(command)) {
    const target = path.isAbsolute(command) ? command : path.resolve(cwd || process.cwd(), command)
    return fs.existsSync(target) ? target : null
  }
  const pathVar = process.env.PATH || ''
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue
    for (const name of executableCandidates(command)) {
      const target = path.join(dir, name)
      if (fs.existsSync(target)) return target
    }
  }
  return null
}

function preflight(command: string, cwd?: string): AvailabilityFailure | null {
  const resolved = resolveExecutable(command, cwd)
  if (resolved) return null
  const pathLike = command.includes('/') || command.includes('\\') || path.isAbsolute(command)
  return failure(
    'spawn_executable_missing',
    'The executable does not exist: ' + (command || '(empty command)'),
    pathLike
      ? 'Point the configured executable at a real file, then retry.'
      : 'Install the executable or add it to PATH, then retry.',
    { command, code: 'ENOENT' },
  )
}

function errorCode(error: unknown): string {
  return error !== null && typeof error === 'object' && 'code' in error
    ? String((error as { code: unknown }).code || '')
    : ''
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * One supervisor is constructed per App. `dispose()` is idempotent and kills
 * only this instance's live children; the pid table is namespaced by a random
 * supervisor id so two Apps in one process never reap each other.
 */
export class LocalProcessSupervisor implements ProcessSupervisor {
  readonly supervisorId: string
  private readonly homeDir: string
  private readonly logCap: number
  private readonly spawnImpl: SpawnLike
  private readonly killTreeImpl: (pid: number) => Promise<void>
  private readonly platform: NodeJS.Platform
  private readonly now: () => number
  private readonly pidFile: string
  private readonly checkPreflight: boolean
  private readonly disposeTimeoutMs: number
  private readonly pids = new Map<number, PidEntry>()
  private readonly handles = new Set<ProcessHandle>()
  private closed = false

  constructor(opts: ProcessSupervisorOptions) {
    this.homeDir = opts.homeDir
    this.logCap = Math.max(1, opts.logCap ?? DEFAULT_LOG_CAP)
    this.spawnImpl = opts.spawnImpl || spawnLike
    this.platform = opts.platform || process.platform
    this.now = opts.now || (() => Date.now())
    this.supervisorId = opts.supervisorId || randomUUID()
    this.checkPreflight = opts.preflight !== false
    this.pidFile = path.join(
      this.homeDir,
      'state',
      'supervisor',
      'pids',
      this.supervisorId + '.json',
    )
    this.killTreeImpl = opts.killTreeImpl || ((pid) => this.defaultKillTree(pid))
    this.disposeTimeoutMs = Math.max(1, opts.disposeTimeoutMs ?? 5000)
  }

  start(spec: ProcessSpec): ProcessHandle {
    if (this.closed) return this.failedHandle('supervisor_closed', 'The supervisor is disposed.')
    const preflightFailure = this.checkPreflight ? preflight(spec.command, spec.cwd) : null
    if (preflightFailure) {
      const result: ProcessResult = {
        code: null,
        signal: null,
        timedOut: false,
        canceled: false,
        stdout: '',
        stderr: '',
        failure: preflightFailure,
      }
      return {
        pid: null,
        done: Promise.resolve(result),
        cancel: async () => {},
        spawnFailure: Promise.resolve(preflightFailure),
      }
    }
    const state = this.spawnRun(spec)
    if (!state.settled) this.attachRun(state)
    return state.handle
  }

  /** Spawn, register the pid and build the cancel handle. No listeners yet. */
  private spawnRun(spec: ProcessSpec): RunState {
    let resolveDone!: (result: ProcessResult) => void
    let resolveSpawn!: (failure: AvailabilityFailure | null) => void
    const done = new Promise<ProcessResult>((resolve) => {
      resolveDone = resolve
    })
    const spawnFailure = new Promise<AvailabilityFailure | null>((resolve) => {
      resolveSpawn = resolve
    })
    const state: RunState = {
      spec,
      cap: Math.max(1, spec.logCap ?? this.logCap),
      child: null,
      handle: null as unknown as ProcessHandle,
      stdout: '',
      stderr: '',
      settled: false,
      timedOut: false,
      canceled: false,
      spawnError: null,
      timer: null,
      resolveDone,
      resolveSpawn,
      spawnResolved: false,
    }
    const handle: ProcessHandle = {
      pid: null,
      done,
      spawnFailure,
      cancel: async () => {
        if (state.settled) return
        state.canceled = true
        const pid = state.child?.pid
        if (pid !== undefined && pid !== null) {
          try {
            await this.killTreeImpl(pid)
          } catch {
            try {
              state.child?.kill?.('SIGKILL')
            } catch {
              /* already gone */
            }
          }
        }
        await done
      },
    }
    state.handle = handle
    try {
      state.child = this.spawnImpl(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio:
          spec.stdio === 'ignore'
            ? 'ignore'
            : spec.stdio === 'pipe-all'
              ? ['pipe', 'pipe', 'pipe']
              : ['ignore', 'pipe', 'pipe'],
        detached: spec.detached === undefined ? this.platform !== 'win32' : spec.detached,
        windowsHide: true,
      })
    } catch (e) {
      state.spawnError = e
      this.finishRun(state, null, null)
      return state
    }
    handle.pid = state.child.pid ?? null
    handle.child = state.child as unknown as ChildProcess
    if (handle.pid !== null) {
      this.pids.set(handle.pid, {
        pid: handle.pid,
        startedAt: this.now(),
        command: spec.command,
      })
      this.writePidFile()
    }
    this.handles.add(handle)
    state.spawnResolved = true
    state.resolveSpawn(null)
    return state
  }

  /** Wire the pipe callbacks, exit/error listeners, unref and the timeout. */
  private attachRun(state: RunState): void {
    const child = state.child as ChildLike
    child.stdout?.on('data', (chunk) => {
      const text = String(chunk)
      state.stdout = (state.stdout + text).slice(-state.cap)
      try {
        state.spec.onStdout?.(text)
      } catch {
        /* a consumer callback must not break the supervisor */
      }
    })
    child.stderr?.on('data', (chunk) => {
      const text = String(chunk)
      state.stderr = (state.stderr + text).slice(-state.cap)
      try {
        state.spec.onStderr?.(text)
      } catch {
        /* a consumer callback must not break the supervisor */
      }
    })
    child.on('error', (e: unknown) => {
      state.spawnError = e
      // 'close' normally follows 'error', but it is not guaranteed (and a test double may
      // only emit 'error'). The error is terminal for the run; a later close is ignored.
      this.finishRun(state, null, null)
    })
    child.on('close', (...args: unknown[]) => {
      const code = typeof args[0] === 'number' ? args[0] : null
      const signal = (args[1] as NodeJS.Signals | null | undefined) ?? null
      this.finishRun(state, code, signal)
    })
    if (state.spec.unref) {
      try {
        child.unref?.()
      } catch {
        /* ignore */
      }
    }
    if (state.spec.timeoutMs > 0) {
      state.timer = setTimeout(() => this.timeoutRun(state), Math.max(1, state.spec.timeoutMs))
      state.timer.unref?.()
    }
  }

  private timeoutRun(state: RunState): void {
    if (state.settled) return
    state.timedOut = true
    const pid = state.child?.pid
    if (pid === undefined || pid === null) return
    void this.killTreeImpl(pid).catch(() => {
      try {
        state.child?.kill?.('SIGKILL')
      } catch {
        /* already gone */
      }
    })
  }

  private finishRun(state: RunState, code: number | null, signal: NodeJS.Signals | null): void {
    if (state.settled) return
    state.settled = true
    if (state.timer) clearTimeout(state.timer)
    state.timer = null
    const pid = state.child?.pid ?? null
    if (pid !== null) {
      this.pids.delete(pid)
      this.writePidFile()
    }
    this.handles.delete(state.handle)
    let resultFailure: AvailabilityFailure | null = null
    if (state.timedOut) {
      resultFailure = failure(
        'spawn_timeout',
        'The process exceeded its timeout.',
        'Reduce the workload or raise the timeout, then retry.',
        { timeoutMs: state.spec.timeoutMs, command: state.spec.command },
      )
    } else if (state.spawnError) {
      const codeName = errorCode(state.spawnError)
      resultFailure =
        codeName === 'EACCES'
          ? failure(
              'spawn_executable_denied',
              'The executable could not be started: ' + errorMessage(state.spawnError),
              'Fix the executable permissions, then retry.',
              { command: state.spec.command, code: codeName },
            )
          : failure(
              'spawn_executable_missing',
              'The executable could not be started: ' + errorMessage(state.spawnError),
              'Point the configured executable at a real file, then retry.',
              { command: state.spec.command, code: codeName || 'ENOENT' },
            )
    }
    if (!state.spawnResolved) {
      state.spawnResolved = true
      state.resolveSpawn(resultFailure)
    }
    state.resolveDone({
      code,
      signal,
      timedOut: state.timedOut,
      canceled: state.canceled,
      stdout: state.stdout,
      stderr: state.stderr,
      failure: resultFailure,
    })
  }

  async reapOrphans(): Promise<number> {
    const entries = this.readPidFile()
    let reaped = 0
    for (const entry of entries) {
      if (!Number.isInteger(entry.pid) || entry.pid <= 0) continue
      // A live handle of this instance is not an orphan even if a startup scan
      // races with a late start.
      if (this.pids.has(entry.pid)) continue
      try {
        await this.killTreeImpl(entry.pid)
        reaped += 1
      } catch {
        /* the process may already be gone */
      }
    }
    this.pids.clear()
    this.removePidFile()
    return reaped
  }

  async dispose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const live = Array.from(this.handles)
    await Promise.all(
      live.map(async (handle) => {
        let timer: NodeJS.Timeout | undefined
        try {
          await Promise.race([
            handle.cancel(),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, this.disposeTimeoutMs)
              timer.unref?.()
            }),
          ])
        } catch {
          /* dispose must not throw */
        } finally {
          if (timer) clearTimeout(timer)
        }
      }),
    )
    this.pids.clear()
    this.removePidFile()
  }

  private failedHandle(code: string, message: string): ProcessHandle {
    const result: ProcessResult = {
      code: null,
      signal: null,
      timedOut: false,
      canceled: false,
      stdout: '',
      stderr: '',
      failure: failure(code, message, 'Fix the supervisor/configuration error, then retry.'),
    }
    return {
      pid: null,
      done: Promise.resolve(result),
      cancel: async () => {},
      spawnFailure: Promise.resolve(result.failure),
    }
  }

  private defaultKillTree(pid: number): Promise<void> {
    if (this.platform === 'win32') {
      return new Promise<void>((resolve) => {
        execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () =>
          resolve(),
        )
      })
    }
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
    return Promise.resolve()
  }

  private readPidFile(): PidEntry[] {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.pidFile, 'utf8'))
      const pids = (raw as { pids?: unknown }).pids
      if (!Array.isArray(pids)) return []
      return pids.filter(
        (entry): entry is PidEntry =>
          typeof entry === 'object' &&
          entry !== null &&
          Number.isInteger((entry as { pid?: unknown }).pid),
      )
    } catch {
      return []
    }
  }

  private writePidFile(): void {
    try {
      fs.mkdirSync(path.dirname(this.pidFile), { recursive: true })
      const tmp = this.pidFile + '.tmp-' + String(process.pid)
      fs.writeFileSync(
        tmp,
        JSON.stringify({
          supervisorId: this.supervisorId,
          pids: Array.from(this.pids.values()),
        }) + '\n',
        'utf8',
      )
      fs.renameSync(tmp, this.pidFile)
    } catch {
      /* the pid table is best-effort cleanup evidence */
    }
  }

  private removePidFile(): void {
    try {
      fs.rmSync(this.pidFile, { force: true })
    } catch {
      /* best effort */
    }
  }
}

/** Production spawn adapter: keeps the supervisor's child-like surface narrow. */
function spawnLike(
  command: string,
  args: readonly string[],
  options: Record<string, unknown>,
): ChildLike {
  return spawn(command, args, options) as unknown as ChildLike
}

export function createProcessSupervisor(opts: ProcessSupervisorOptions): ProcessSupervisor {
  return new LocalProcessSupervisor(opts)
}

/**
 * Compatibility view for records that still type a child as ChildProcess
 * (job/worker/headless kill and liveness). `kill` delegates to cancel; the
 * exit fields settle with the supervised result.
 */
export function processChildShim(handle: ProcessHandle): ChildProcess {
  const shim: Record<string, unknown> = {
    pid: handle.pid,
    exitCode: null,
    signalCode: null,
    kill: () => {
      void handle.cancel().catch(() => undefined)
      return true
    },
    on: () => shim,
    once: () => shim,
    removeListener: () => shim,
  }
  void handle.done.then((result) => {
    shim.exitCode = result.code
    shim.signalCode = result.signal
  })
  return shim as unknown as ChildProcess
}
