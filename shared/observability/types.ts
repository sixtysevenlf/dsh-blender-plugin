export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export type LogFields = Record<string, unknown>

export interface LoggerStatus {
  service: string
  ready: boolean
  degraded: boolean
  dir: string | null
  file: string | null
  level: LogLevel
  maxBytes: number
  keep: number
  lastError: string | null
  emergencyFile?: string | null
  emergencyEvents?: number
}

export interface EventLogger {
  debug(event: string, fields?: LogFields): void
  info(event: string, fields?: LogFields): void
  warn(event: string, fields?: LogFields): void
  error(event: string, fields?: LogFields): void
  child(fields: LogFields): EventLogger
  whenReady(timeoutMs?: number): Promise<boolean>
  flush(timeoutMs?: number): Promise<boolean>
  close(timeoutMs?: number): Promise<void>
  status(): LoggerStatus
}

export interface ObservationContext {
  requestId?: string
  addonRequestId?: string
  jobId?: string
  instanceId?: string
  hostId?: string
  sessionId?: string
  agentId?: string
  agentRole?: string
  parentAgentId?: string
  callId?: string
  turnId?: string
  route?: string
  method?: string
}

export interface LogConfig {
  level: LogLevel
  maxBytes: number
  keep: number
  warnings: string[]
}
