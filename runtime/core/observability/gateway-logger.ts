import fs from 'node:fs'
import path from 'node:path'
import { createLocalLogger } from '#shared/observability/logger.js'
import { redactText } from '#shared/observability/redact.js'
import type { EventLogger, LogFields, LoggerStatus } from '#shared/observability/types.js'

const EMERGENCY_MAX_BYTES = 1024 * 1024
const LEGACY_LINE_MAX = 2048

export interface GatewayLogPaths {
  gatewayDir: string
  bootstrapDir: string
  emergencyFile: string
}

export function gatewayLogPaths(home: string): GatewayLogPaths {
  const logs = path.join(home, 'logs')
  return {
    gatewayDir: path.join(logs, 'gateway'),
    bootstrapDir: path.join(logs, 'bootstrap'),
    emergencyFile: path.join(logs, 'bootstrap', 'gateway-emergency.log'),
  }
}

export interface GatewayLoggerOptions {
  home: string
  env?: Record<string, string | undefined>
  now?: () => Date
  readyTimeoutMs?: number
}

function appendBounded(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let prefix = ''
  try {
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0
    if (size === 0) {
      prefix = `--- [${new Date().toISOString()}] pid=${process.pid} service=gateway run=emergency ---\n`
    }
  } catch {
    /* best effort */
  }
  const payload = prefix + text + (text.endsWith('\n') ? '' : '\n')
  fs.appendFileSync(file, payload)
  try {
    if (fs.statSync(file).size > EMERGENCY_MAX_BYTES) {
      const raw = fs.readFileSync(file)
      fs.writeFileSync(file, raw.subarray(raw.length - EMERGENCY_MAX_BYTES))
    }
  } catch {
    /* bounded best effort */
  }
}

/** Synchronous bounded emergency writer for startup/fatal failures before pino is ready. */
export function writeGatewayEmergencySync(
  home: string,
  input: string | Record<string, unknown>,
): void {
  const file = gatewayLogPaths(home).emergencyFile
  try {
    let text: string
    if (typeof input === 'string') {
      text = redactText(input)
    } else {
      const record = {
        ts: new Date().toISOString(),
        level: 'error',
        service: 'gateway',
        pid: process.pid,
        ...input,
      }
      text = redactText(JSON.stringify(record))
    }
    appendBounded(file, text.slice(0, 4096))
    try {
      process.stderr.write(text.slice(0, 4096) + '\n')
    } catch {
      /* stderr is best effort */
    }
  } catch {
    /* emergency logging must never throw */
  }
}

export function createGatewayLogger(options: GatewayLoggerOptions): EventLogger {
  const paths = gatewayLogPaths(options.home)
  return createLocalLogger({
    service: 'gateway',
    dir: paths.gatewayDir,
    emergency: { dir: paths.bootstrapDir, file: 'gateway-emergency.log' },
    env: options.env,
    now: options.now,
    readyTimeoutMs: options.readyTimeoutMs,
  })
}

/** Legacy callback adapter: one bounded text line per structured event. */
export function createLegacyLoggerAdapter(callback: (line: string) => void): EventLogger {
  const baseFields: LogFields = {}
  const status: LoggerStatus = {
    service: 'gateway-legacy',
    ready: true,
    degraded: false,
    dir: null,
    file: null,
    level: 'info',
    maxBytes: EMERGENCY_MAX_BYTES,
    keep: 1,
    lastError: null,
  }
  const emit = (level: string, event: string, fields: LogFields = {}): void => {
    try {
      const record = {
        ts: new Date().toISOString(),
        level,
        service: 'gateway',
        pid: process.pid,
        ...baseFields,
        ...fields,
        event,
      }
      const line = redactText(JSON.stringify(record)).slice(0, LEGACY_LINE_MAX)
      callback(line)
    } catch {
      /* legacy logging must never throw */
    }
  }
  const logger: EventLogger = {
    debug: (event, fields) => emit('debug', event, fields),
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
    child: (fields) =>
      createLegacyLoggerAdapterFrom(callback, { ...baseFields, ...fields }, status),
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({ ...status }),
  }
  return logger
}

function createLegacyLoggerAdapterFrom(
  callback: (line: string) => void,
  fields: LogFields,
  status: LoggerStatus,
): EventLogger {
  const emit = (level: string, event: string, extra: LogFields = {}): void => {
    try {
      const record = {
        ts: new Date().toISOString(),
        level,
        service: 'gateway',
        pid: process.pid,
        ...fields,
        ...extra,
        event,
      }
      callback(redactText(JSON.stringify(record)).slice(0, LEGACY_LINE_MAX))
    } catch {
      /* ignore */
    }
  }
  return {
    debug: (event, extra) => emit('debug', event, extra),
    info: (event, extra) => emit('info', event, extra),
    warn: (event, extra) => emit('warn', event, extra),
    error: (event, extra) => emit('error', event, extra),
    child: (more) => createLegacyLoggerAdapterFrom(callback, { ...fields, ...more }, status),
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({ ...status }),
  }
}
