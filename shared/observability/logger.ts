import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { snapshotObservationContext } from './context.js'
import {
  enforceEventBudget,
  boundFields,
  DEFAULT_KEEP,
  DEFAULT_MAX_BYTES,
  clipText,
} from './bound.js'
import { redactText } from './redact.js'
import type { EventLogger, LogConfig, LogFields, LogLevel, LoggerStatus } from './types.js'

const LEVELS: Record<LogLevel, number> = { debug: 20, info: 30, warn: 40, error: 50 }
const LEVEL_NAMES: LogLevel[] = ['debug', 'info', 'warn', 'error']
const EMERGENCY_MAX_BYTES = 1024 * 1024

export function parseLoggerConfig(env: Record<string, string | undefined> = {}): LogConfig {
  const warnings: string[] = []
  const rawLevel = env.DSH_BLENDER_LOG_LEVEL
  let level: LogLevel = 'info'
  if (rawLevel !== undefined) {
    if ((LEVEL_NAMES as string[]).includes(rawLevel)) level = rawLevel as LogLevel
    else warnings.push(`invalid DSH_BLENDER_LOG_LEVEL=${rawLevel}; using info`)
  }
  let maxBytes = DEFAULT_MAX_BYTES
  if (env.DSH_BLENDER_LOG_MAX_BYTES !== undefined) {
    const parsed = Number(env.DSH_BLENDER_LOG_MAX_BYTES)
    if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 1073741824) maxBytes = parsed
    else
      warnings.push(
        `invalid DSH_BLENDER_LOG_MAX_BYTES=${env.DSH_BLENDER_LOG_MAX_BYTES}; using ${DEFAULT_MAX_BYTES}`,
      )
  }
  let keep = DEFAULT_KEEP
  if (env.DSH_BLENDER_LOG_KEEP !== undefined) {
    const parsed = Number(env.DSH_BLENDER_LOG_KEEP)
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100) keep = parsed
    else
      warnings.push(
        `invalid DSH_BLENDER_LOG_KEEP=${env.DSH_BLENDER_LOG_KEEP}; using ${DEFAULT_KEEP}`,
      )
  }
  return { level, maxBytes, keep, warnings }
}

export const readLoggerConfig = parseLoggerConfig

export interface EmergencyOptions {
  dir?: string
  file?: string
  maxBytes?: number
}

export interface LocalLoggerOptions {
  service: string
  dir: string
  file?: string
  level?: LogLevel
  maxBytes?: number
  keep?: number
  emergency?: EmergencyOptions | false
  readyTimeoutMs?: number
  env?: Record<string, string | undefined>
  now?: () => Date
}

interface TransportLike {
  ready?: boolean
  writableFinished?: boolean
  closed?: boolean
  on(event: string, listener: (...args: unknown[]) => void): unknown
  once(event: string, listener: (...args: unknown[]) => void): unknown
  write(chunk: string): boolean
  flush(cb?: (err?: Error) => void): void
  end(): void
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return clipText(redactText(message), 512).value
}

function appendBoundedRaw(file: string, text: string, maxBytes = EMERGENCY_MAX_BYTES): void {
  mkdirSync(path.dirname(file), { recursive: true })
  let existing = ''
  try {
    if (existsSync(file)) existing = readFileSync(file, 'utf8')
  } catch {
    existing = ''
  }
  if (existing.length + text.length > maxBytes) {
    try {
      const previous = file + '.previous'
      if (existing) copyFileSync(file, previous)
    } catch {
      // previous copy is best-effort
    }
    const tail = (existing + text).slice(-maxBytes)
    writeFileSync(file, tail, 'utf8')
    return
  }
  appendFileSync(file, text, 'utf8')
}

function emergencyPathFor(opts: LocalLoggerOptions): string | null {
  if (opts.emergency === false) return null
  if (opts.emergency) {
    const dir = opts.emergency.dir ?? path.join(path.dirname(opts.dir), 'bootstrap')
    const file = opts.emergency.file ?? `${opts.service}-emergency.log`
    return path.join(dir, file)
  }
  return path.join(path.dirname(opts.dir), 'bootstrap', `${opts.service}-emergency.log`)
}

function discoverCurrentFile(dir: string, baseFile: string): string | null {
  try {
    const stem = baseFile.replace(/\.log$/i, '')
    const entries = readdirSync(dir)
      .filter((name) => name.endsWith('.log') && name.startsWith(stem))
      .map((name) => path.join(dir, name))
    if (!entries.length) return null
    entries.sort((a, b) => {
      try {
        return statSync(b).mtimeMs - statSync(a).mtimeMs
      } catch {
        return a.localeCompare(b)
      }
    })
    return entries[0] ?? null
  } catch {
    return null
  }
}

function makeStatus(service: string, base: LoggerStatus): LoggerStatus {
  return { ...base, service }
}

export function createNoopLogger(service = 'noop'): EventLogger {
  const state: LoggerStatus = {
    service,
    ready: true,
    degraded: false,
    dir: null,
    file: null,
    level: 'info',
    maxBytes: DEFAULT_MAX_BYTES,
    keep: DEFAULT_KEEP,
    lastError: null,
  }
  const logger: EventLogger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    child: () => logger,
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({ ...state }),
  }
  return logger
}

interface LoggerState {
  config: LogConfig
  status: LoggerStatus
  level: LogLevel
  dir: string
  emergencyFile: string | null
  emergencyHeader: boolean
  stream: TransportLike | null
  pinoLogger: PinoLogLike | null
  readyPromise: Promise<boolean>
  resolveReady: (ok: boolean) => void
  readySettled: boolean
  closed: boolean
  now: () => Date
  service: string
  pid: number
}

function writeEmergency(
  state: LoggerState,
  level: LogLevel,
  eventName: string,
  fields: LogFields,
): void {
  const file = state.emergencyFile
  state.status.emergencyEvents = (state.status.emergencyEvents ?? 0) + 1
  const ctx = snapshotObservationContext() ?? {}
  const merged: Record<string, unknown> = { ...ctx, ...fields, event: eventName, level }
  const safe = enforceEventBudget({
    ts: state.now().toISOString(),
    level,
    event: eventName,
    service: state.service,
    pid: state.pid,
    ...merged,
  })
  const text = redactText(JSON.stringify(safe))
  const line = text.slice(0, 4096) + '\n'
  try {
    process.stderr.write(line)
  } catch {
    // stderr failure is non-fatal
  }
  if (!file) return
  try {
    let prefix = ''
    if (!state.emergencyHeader) {
      state.emergencyHeader = true
      prefix = `--- [${state.now().toISOString()}] pid=${state.pid} service=${state.service} run=emergency ---\n`
    }
    appendBoundedRaw(file, prefix + line)
  } catch (error) {
    state.status.lastError = errorText(error)
  }
}

function buildPayload(
  state: LoggerState,
  level: LogLevel,
  eventName: string,
  fields: LogFields,
): Record<string, unknown> {
  const ctx = snapshotObservationContext() ?? {}
  const merged: Record<string, unknown> = { ...ctx, ...fields }
  const base: Record<string, unknown> = {
    ...merged,
    ts: state.now().toISOString(),
    level,
    event: eventName,
    service: state.service,
    pid: state.pid,
  }
  const bounded = enforceEventBudget(base)
  delete bounded.level
  return bounded
}

function writeEvent(
  state: LoggerState,
  level: LogLevel,
  eventName: string,
  fields: LogFields,
): void {
  try {
    if (LEVELS[level] < LEVELS[state.level]) return
    if (state.closed) return
    const logger = state.pinoLogger
    if (!(state.status.ready && !state.status.degraded && logger)) {
      writeEmergency(state, level, eventName, fields)
      return
    }
    const payload = buildPayload(state, level, eventName, fields)
    logger[level](payload)
  } catch (error) {
    state.status.degraded = true
    state.status.ready = false
    state.status.lastError = errorText(error)
    try {
      writeEmergency(state, level, eventName, fields)
    } catch {
      // never throw from logging
    }
  }
}

function markReady(state: LoggerState, ok: boolean, error?: unknown): void {
  if (ok) {
    if (state.readySettled && state.status.ready) return
    state.status.ready = true
    state.status.degraded = false
  } else {
    state.status.ready = false
    state.status.degraded = true
    if (error !== undefined) state.status.lastError = errorText(error)
    else if (!state.status.lastError) state.status.lastError = 'logger transport not ready'
  }
  if (!state.readySettled) {
    state.readySettled = true
    state.resolveReady(ok)
  }
}

function waitForClose(stream: TransportLike, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    if (stream.writableFinished || stream.closed) {
      finish(true)
      return
    }
    stream.once('finish', () => finish(true))
    stream.once('close', () => finish(true))
    try {
      stream.end()
    } catch {
      finish(false)
    }
  })
}

function flushStream(stream: TransportLike, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    try {
      stream.flush((err) => finish(!err))
    } catch {
      finish(false)
    }
  })
}

interface PinoLogLike {
  debug(obj: Record<string, unknown>): void
  info(obj: Record<string, unknown>): void
  warn(obj: Record<string, unknown>): void
  error(obj: Record<string, unknown>): void
}

type LoggerCore = LoggerState

function preflightDir(dir: string): Error | null {
  try {
    mkdirSync(dir, { recursive: true })
    if (!statSync(dir).isDirectory()) return new Error(`log directory is not a directory: ${dir}`)
    return null
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

interface PinoModuleLike {
  transport(options: Record<string, unknown>): unknown
  (options: Record<string, unknown>, stream: unknown): unknown
}

function loadPino(): PinoModuleLike {
  return createRequire(import.meta.url)('pino') as PinoModuleLike
}

function attachTransport(core: LoggerCore, opts: LocalLoggerOptions): void {
  const preflightError = preflightDir(opts.dir)
  if (preflightError) {
    markReady(core, false, preflightError)
    return
  }
  const fileSpec = opts.file ?? `${opts.service}.log`
  const target = path.join(opts.dir, fileSpec)
  const transportOptions = {
    file: target,
    mkdir: true,
    size: `${core.config.maxBytes}b`,
    limit: { count: core.config.keep, removeOtherLogFiles: true },
  }
  try {
    const pino = loadPino()
    const stream = pino.transport({
      target: 'pino-roll',
      options: transportOptions,
    }) as TransportLike
    core.stream = stream
    const pinoLogger = pino(
      {
        level: core.level,
        timestamp: false,
        base: null,
        messageKey: 'event',
        formatters: { level: (label: string) => ({ level: label }) },
      },
      stream,
    )
    core.pinoLogger = pinoLogger as unknown as PinoLogLike
    const onReady = (): void => markReady(core, true)
    stream.once('ready', onReady)
    stream.on('error', (error: unknown) => markReady(core, false, error))
    if (stream.ready === true) markReady(core, true)
  } catch (error) {
    markReady(core, false, error)
  }
}

export function createLocalLogger(opts: LocalLoggerOptions): EventLogger {
  const envConfig = parseLoggerConfig(opts.env ?? process.env)
  const config: LogConfig = {
    level: opts.level ?? envConfig.level,
    maxBytes: opts.maxBytes ?? envConfig.maxBytes,
    keep: opts.keep ?? envConfig.keep,
    warnings: envConfig.warnings,
  }
  const emergencyFile = emergencyPathFor(opts)
  let resolveReady!: (ok: boolean) => void
  const readyPromise = new Promise<boolean>((resolve) => {
    resolveReady = resolve
  })
  const baseStatus: LoggerStatus = {
    service: opts.service,
    ready: false,
    degraded: false,
    dir: opts.dir,
    file: null,
    level: config.level,
    maxBytes: config.maxBytes,
    keep: config.keep,
    lastError: null,
    emergencyFile,
    emergencyEvents: 0,
  }
  const core: LoggerCore = {
    config,
    status: baseStatus,
    level: config.level,
    dir: opts.dir,
    emergencyFile,
    emergencyHeader: false,
    stream: null,
    pinoLogger: null,
    readyPromise,
    resolveReady,
    readySettled: false,
    closed: false,
    now: opts.now ?? (() => new Date()),
    service: opts.service,
    pid: process.pid,
  }
  attachTransport(core, opts)
  const defaultReadyTimeout = opts.readyTimeoutMs ?? 5000
  const readyTimer = setTimeout(() => {
    if (!core.readySettled && !core.status.ready)
      markReady(core, false, new Error('logger ready timeout'))
  }, defaultReadyTimeout)
  readyTimer.unref?.()
  void readyPromise.finally(() => clearTimeout(readyTimer))

  function makeLogger(childFields: LogFields): EventLogger {
    const logger: EventLogger = {
      debug: (event, fields = {}) =>
        writeEvent(core, 'debug', event, { ...childFields, ...fields }),
      info: (event, fields = {}) => writeEvent(core, 'info', event, { ...childFields, ...fields }),
      warn: (event, fields = {}) => writeEvent(core, 'warn', event, { ...childFields, ...fields }),
      error: (event, fields = {}) =>
        writeEvent(core, 'error', event, { ...childFields, ...fields }),
      child: (fields) => makeLogger({ ...childFields, ...fields }),
      whenReady: (timeoutMs) => waitReady(core, timeoutMs ?? defaultReadyTimeout),
      flush: (timeoutMs) => flushLogger(core, timeoutMs ?? 2000),
      close: (timeoutMs) => closeLogger(core, timeoutMs ?? 5000),
      status: () =>
        makeStatus(opts.service, {
          ...core.status,
          file: discoverCurrentFile(opts.dir, opts.file ?? `${opts.service}.log`),
        }),
    }
    return logger
  }
  return makeLogger({})
}

async function waitReady(core: LoggerCore, timeoutMs: number): Promise<boolean> {
  if (core.status.ready && !core.status.degraded) return true
  if (core.readySettled) return core.status.ready && !core.status.degraded
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => {
      if (!core.readySettled) {
        core.readySettled = true
        core.resolveReady(false)
        markReady(core, false, new Error('logger ready timeout'))
      }
      finish(false)
    }, timeoutMs)
    timer.unref?.()
    void core.readyPromise.then((ok) => finish(ok && !core.status.degraded))
  })
}

async function flushLogger(core: LoggerCore, timeoutMs: number): Promise<boolean> {
  if (core.closed) return true
  if (!core.stream) return false
  if (!core.status.ready || core.status.degraded) return false
  const ok = await flushStream(core.stream, timeoutMs)
  if (!ok) {
    core.status.degraded = true
    core.status.lastError = core.status.lastError ?? 'flush timeout'
  }
  return ok
}

async function closeLogger(core: LoggerCore, timeoutMs: number): Promise<void> {
  if (core.closed) return
  core.closed = true
  const stream = core.stream
  if (!stream) return
  try {
    if (core.status.ready && !core.status.degraded) {
      await flushStream(stream, Math.min(timeoutMs, 2000))
    }
    const ok = await waitForClose(stream, timeoutMs)
    if (!ok) {
      core.status.degraded = true
      core.status.lastError = core.status.lastError ?? 'logger close timeout'
    }
  } catch (error) {
    core.status.degraded = true
    core.status.lastError = errorText(error)
  }
}

export function describeLogger(): string {
  return `pino@10.4.0+pino-roll@4.0.0 local JSONL logger (soft size threshold ${DEFAULT_MAX_BYTES} bytes, keep ${DEFAULT_KEEP})`
}

export function formatEmergencyEvent(event: string, fields: LogFields = {}): string {
  const bounded = boundFields({ ...fields, event })
  return redactText(JSON.stringify(bounded.fields))
}
