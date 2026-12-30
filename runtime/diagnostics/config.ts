import type { LogConfig, LogLevel } from '#shared/observability/types.js'

const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error']
const DEFAULT_MAX_BYTES = 5000000
const DEFAULT_KEEP = 3

/** Offline mirror of the shared logger env parsing (no logger/pino import). */
export function readLogConfig(env: Record<string, string | undefined> = process.env): LogConfig {
  const warnings: string[] = []
  const rawLevel = env.DSH_BLENDER_LOG_LEVEL
  let level: LogLevel = 'info'
  if (rawLevel !== undefined) {
    if ((LEVELS as readonly string[]).includes(rawLevel)) level = rawLevel as LogLevel
    else warnings.push(`invalid DSH_BLENDER_LOG_LEVEL=${rawLevel}; using info`)
  }
  let maxBytes = DEFAULT_MAX_BYTES
  if (env.DSH_BLENDER_LOG_MAX_BYTES !== undefined) {
    const parsed = Number(env.DSH_BLENDER_LOG_MAX_BYTES)
    if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 1073741824) maxBytes = parsed
    else {
      warnings.push(
        `invalid DSH_BLENDER_LOG_MAX_BYTES=${env.DSH_BLENDER_LOG_MAX_BYTES}; using ${DEFAULT_MAX_BYTES}`,
      )
    }
  }
  let keep = DEFAULT_KEEP
  if (env.DSH_BLENDER_LOG_KEEP !== undefined) {
    const parsed = Number(env.DSH_BLENDER_LOG_KEEP)
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100) keep = parsed
    else {
      warnings.push(
        `invalid DSH_BLENDER_LOG_KEEP=${env.DSH_BLENDER_LOG_KEEP}; using ${DEFAULT_KEEP}`,
      )
    }
  }
  return { level, maxBytes, keep, warnings }
}
