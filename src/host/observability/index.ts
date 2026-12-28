import path from 'node:path'
import { createLocalLogger } from '#shared/observability/logger.js'
import type { EventLogger } from '#shared/observability/types.js'

export interface HostLogPaths {
  hostDir: string
  bootstrapDir: string
  emergencyFile: string
  bootstrapCaptureFile: string
}

export function hostLogPaths(home: string): HostLogPaths {
  const logs = path.join(home, 'logs')
  return {
    hostDir: path.join(logs, 'host'),
    bootstrapDir: path.join(logs, 'bootstrap'),
    emergencyFile: path.join(logs, 'bootstrap', 'host-emergency.log'),
    bootstrapCaptureFile: path.join(logs, 'bootstrap', 'gateway-bootstrap.log'),
  }
}

export interface HostLoggerOptions {
  home: string
  env?: Record<string, string | undefined>
  now?: () => Date
  readyTimeoutMs?: number
}

export interface HostObservabilityOptions extends HostLoggerOptions {
  logger?: EventLogger
}

export interface HostObservability {
  logger: EventLogger
  paths: HostLogPaths
  whenReady(timeoutMs?: number): Promise<boolean>
  close(timeoutMs?: number): Promise<void>
}

let activeHostLogger: EventLogger | null = null

/** The current Host composition-root logger, consumed lazily by production wiring. */
export function getActiveHostLogger(): EventLogger | null {
  return activeHostLogger
}

export function setActiveHostLogger(logger: EventLogger | null): void {
  activeHostLogger = logger
}

export function createHostLogger(options: HostLoggerOptions): EventLogger {
  const paths = hostLogPaths(options.home)
  return createLocalLogger({
    service: 'host',
    dir: paths.hostDir,
    emergency: { dir: paths.bootstrapDir, file: 'host-emergency.log' },
    env: options.env,
    now: options.now,
    readyTimeoutMs: options.readyTimeoutMs,
  })
}

export function createHostObservability(options: HostObservabilityOptions): HostObservability {
  const paths = hostLogPaths(options.home)
  const logger = options.logger ?? createHostLogger(options)
  activeHostLogger = logger
  return {
    logger,
    paths,
    whenReady: (timeoutMs = options.readyTimeoutMs ?? 5000) => logger.whenReady(timeoutMs),
    close: async (timeoutMs = 5000) => {
      await logger.close(timeoutMs)
    },
  }
}

export interface StartHostObservabilityOptions extends HostLoggerOptions {
  port: number
  autoStart: boolean
}

export function startHostObservability(options: StartHostObservabilityOptions): HostObservability {
  const obs = createHostObservability({ home: options.home, env: options.env, now: options.now })
  void obs.whenReady(options.readyTimeoutMs ?? 5000).then((ready) => {
    try {
      obs.logger.info('host_started', { port: options.port, autoStart: options.autoStart, ready })
    } catch {
      /* logging must never affect activation */
    }
  })
  return obs
}
