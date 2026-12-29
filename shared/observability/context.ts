import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { ObservationContext } from './types.js'

const storage = new AsyncLocalStorage<ObservationContext>()
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}
const ID_KEYS = [
  'requestId',
  'addonRequestId',
  'jobId',
  'instanceId',
  'hostId',
  'sessionId',
  'agentId',
  'agentRole',
  'parentAgentId',
  'callId',
  'turnId',
] as const

export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value)
}

export function normalizeRequestId(value: unknown): string {
  return isValidRequestId(value) ? value : `req-${randomUUID()}`
}

function safeText(value: unknown, max = 128): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max || hasControlChar(trimmed)) return undefined
  return trimmed
}

export function normalizeObservationContext(input: unknown): ObservationContext {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const raw = input as Record<string, unknown>
  const out: ObservationContext = {}
  for (const key of ID_KEYS) {
    const value = safeText(raw[key])
    if (value === undefined) continue
    if (key === 'requestId' && !isValidRequestId(value)) continue
    ;(out as Record<string, string>)[key] = value
  }
  if (!out.sessionId && typeof raw.dshSessionId === 'string') {
    const value = safeText(raw.dshSessionId)
    if (value) out.sessionId = value
  }
  const route = safeText(raw.route)
  if (route) out.route = route
  const method = safeText(raw.method, 32)
  if (method) out.method = method
  return out
}

export function runWithObservationContext<T>(context: unknown, fn: () => T): T {
  return storage.run(normalizeObservationContext(context), fn)
}

export async function withObservationContext<T>(
  context: unknown,
  fn: () => T | Promise<T>,
): Promise<T> {
  return storage.run(normalizeObservationContext(context), fn)
}

export function getObservationContext(): ObservationContext | undefined {
  return storage.getStore()
}

export function snapshotObservationContext(): ObservationContext | undefined {
  const current = storage.getStore()
  return current ? { ...current } : undefined
}

export function getObservationRequestId(): string | undefined {
  return storage.getStore()?.requestId
}
