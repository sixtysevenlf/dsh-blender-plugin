// Pending addon request broker: owns the pending map, timers, structured IDs and
// failure classification. AddonGateway owns sockets/instances and supplies the
// resolver/writer callbacks; tests can construct this class directly with fakes.
import { randomUUID } from 'node:crypto'
import {
  normalizeObservationContext,
  snapshotObservationContext,
} from '#shared/observability/context.js'
import { redactText } from '#shared/observability/redact.js'
import type { EventLogger, ObservationContext } from '#shared/observability/types.js'
import { GatewayChannelError, defaultRetryableForCode, makeChannelError } from './addon-errors.js'

export interface AddonBrokerTarget<C = unknown> {
  instance: { instanceId: string }
  connection: C
}

export interface AddonBrokerOptions<C = unknown> {
  resolve?: (opts?: { instanceId?: string }) => AddonBrokerTarget<C>
  write?: (connection: C, body: string) => void
  logger?: EventLogger
  onEvent?: (event: Record<string, unknown>) => void
  clock?: () => number
  makeRequestId?: () => string
  context?: () => ObservationContext | undefined
}

export interface AddonSendOptions {
  instanceId?: string
  noMark?: boolean
}

interface PendingEntry {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
  instanceId: string
  addonRequestId: string
  requestId?: string
  type: string
  startedAt: number
}

export interface PendingSnapshot {
  instanceId: string
  addonRequestId: string
  requestId?: string
  type: string
  startedAt: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function connectionInstanceId(connection: unknown): string | undefined {
  if (!connection || typeof connection !== 'object') return undefined
  const value = connection as { instance?: { instanceId?: unknown }; instanceId?: unknown }
  if (typeof value.instance?.instanceId === 'string') return value.instance.instanceId
  if (typeof value.instanceId === 'string') return value.instanceId
  return undefined
}

function clipText(value: unknown, max = 512): string {
  return redactText(typeof value === 'string' ? value : String(value ?? '')).slice(0, max)
}

export class AddonRequestBroker<C = unknown> {
  private readonly options: AddonBrokerOptions<C>
  private readonly pending = new Map<string, PendingEntry>()
  private closed = false

  constructor(options: AddonBrokerOptions<C> = {}) {
    this.options = options
  }

  private now(): number {
    try {
      return this.options.clock ? this.options.clock() : Date.now()
    } catch {
      return Date.now()
    }
  }

  private requestContext(context?: ObservationContext): ObservationContext {
    const current = this.options.context ? this.options.context() : snapshotObservationContext()
    return normalizeObservationContext({ ...(current || {}), ...(context || {}) })
  }

  private emit(
    level: 'debug' | 'info' | 'warn' | 'error',
    event: string,
    fields: Record<string, unknown>,
  ): void {
    try {
      if (this.options.logger) this.options.logger[level](event, fields)
    } catch {
      /* logging must never fail requests */
    }
    try {
      this.options.onEvent?.({
        ...fields,
        requestType: fields.type,
        type: event,
        event,
      })
    } catch {
      /* best effort */
    }
  }

  private failureEvent(
    level: 'warn' | 'error',
    fields: {
      type: string
      code: string
      stage: string
      requestId?: string
      addonRequestId: string
      instanceId?: string
      retryable?: boolean
      message: string
      durationMs: number
    },
  ): void {
    this.emit(level, 'addon_request_failed', {
      outcome: 'failed',
      ...fields,
      message: clipText(fields.message),
    })
  }

  private enrichError(
    error: unknown,
    ids: {
      requestId?: string
      addonRequestId: string
      instanceId?: string
    },
  ): GatewayChannelError {
    if (error instanceof GatewayChannelError) {
      return makeChannelError(error.stage, error.code, error.message, {
        ...(error.instanceId ? { instanceId: error.instanceId } : {}),
        ...(error.instanceIds ? { instanceIds: error.instanceIds } : {}),
        ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
        ...(error.fix ? { fix: error.fix } : {}),
        ...(error.evidence ? { evidence: error.evidence } : {}),
        ...(error.cause !== undefined ? { cause: error.cause } : {}),
        ...(error.rootCause ? { rootCause: error.rootCause } : {}),
        ...(error.root_cause ? { root_cause: error.root_cause } : {}),
        requestId: error.requestId ?? ids.requestId,
        addonRequestId: error.addonRequestId ?? ids.addonRequestId,
        instanceId: error.instanceId ?? ids.instanceId,
      })
    }
    const message = error instanceof Error ? error.message : String(error ?? 'addon request failed')
    return makeChannelError('addon', 'addon_error', message, ids)
  }

  async send(
    type: string,
    params: Record<string, unknown> = {},
    timeoutMs = 120000,
    opts: AddonSendOptions = {},
    context?: ObservationContext,
  ): Promise<unknown> {
    const ctx = this.requestContext(context)
    const requestId = ctx.requestId
    const addonRequestId = (this.options.makeRequestId ?? (() => 'req-' + randomUUID()))()
    if (this.closed) throw this.closedError(type, requestId, addonRequestId, opts.instanceId)
    let target: AddonBrokerTarget<C>
    try {
      if (!this.options.resolve) throw new Error('addon broker resolver is not configured')
      target = this.options.resolve(opts)
    } catch (error) {
      throw this.resolveError(error, type, requestId, addonRequestId, opts.instanceId)
    }
    const instanceId = target.instance.instanceId
    const startedAt = this.now()
    const body = JSON.stringify({ type, params: params || {}, requestId: addonRequestId })
    return await new Promise<unknown>((resolve, reject) => {
      const entry: PendingEntry = {
        resolve,
        reject,
        timer: undefined as unknown as NodeJS.Timeout,
        instanceId,
        addonRequestId,
        requestId,
        type,
        startedAt,
      }
      entry.timer = setTimeout(() => this.timeoutPending(entry, timeoutMs), Math.max(1, timeoutMs))
      this.pending.set(addonRequestId, entry)
      this.writePending(entry, target.connection, body, timeoutMs)
    })
  }

  private closedError(
    type: string,
    requestId: string | undefined,
    addonRequestId: string,
    instanceId: string | undefined,
  ): GatewayChannelError {
    const error = makeChannelError('transport', 'gateway_closed', 'Gateway 已停止', {
      requestId,
      addonRequestId,
      instanceId,
      retryable: true,
    })
    this.failureEvent('error', {
      type,
      code: error.code,
      stage: error.stage,
      requestId,
      addonRequestId,
      instanceId,
      retryable: true,
      message: error.message,
      durationMs: 0,
    })
    return error
  }

  private resolveError(
    error: unknown,
    type: string,
    requestId: string | undefined,
    addonRequestId: string,
    instanceId: string | undefined,
  ): GatewayChannelError {
    const enriched = this.enrichError(error, {
      requestId,
      addonRequestId,
      instanceId,
    })
    this.failureEvent('error', {
      type,
      code: enriched.code,
      stage: enriched.stage,
      requestId: enriched.requestId ?? requestId,
      addonRequestId,
      instanceId: enriched.instanceId ?? instanceId,
      retryable: enriched.retryable,
      message: enriched.message,
      durationMs: 0,
    })
    return enriched
  }

  private timeoutPending(entry: PendingEntry, timeoutMs: number): void {
    this.pending.delete(entry.addonRequestId)
    const durationMs = Math.max(0, this.now() - entry.startedAt)
    const error = makeChannelError(
      'addon',
      'addon_timeout',
      'addon timeout: no reply to ' +
        entry.type +
        ' within ' +
        String(timeoutMs) +
        'ms (instance=' +
        entry.instanceId +
        ')',
      {
        instanceId: entry.instanceId,
        requestId: entry.requestId,
        addonRequestId: entry.addonRequestId,
        retryable: true,
        evidence: {
          type: entry.type,
          timeoutMs,
          addonRequestId: entry.addonRequestId,
          ...(entry.requestId ? { requestId: entry.requestId } : {}),
        },
      },
    )
    this.failureEvent('error', {
      type: entry.type,
      code: error.code,
      stage: error.stage,
      requestId: entry.requestId,
      addonRequestId: entry.addonRequestId,
      instanceId: entry.instanceId,
      retryable: true,
      message: error.message,
      durationMs,
    })
    entry.reject(error)
  }

  private writePending(entry: PendingEntry, connection: C, body: string, timeoutMs: number): void {
    try {
      if (!this.options.write) throw new Error('addon broker writer is not configured')
      this.options.write(connection, body)
      this.emit('debug', 'addon_request_sent', {
        type: entry.type,
        requestId: entry.requestId,
        addonRequestId: entry.addonRequestId,
        instanceId: entry.instanceId,
        timeoutMs,
      })
    } catch (rawError) {
      clearTimeout(entry.timer)
      this.pending.delete(entry.addonRequestId)
      const message =
        '向 addon 写请求失败：' + (rawError instanceof Error ? rawError.message : String(rawError))
      const error = makeChannelError('transport', 'addon_write_failed', message, {
        instanceId: entry.instanceId,
        requestId: entry.requestId,
        addonRequestId: entry.addonRequestId,
        retryable: true,
        evidence: {
          type: entry.type,
          addonRequestId: entry.addonRequestId,
          ...(entry.requestId ? { requestId: entry.requestId } : {}),
        },
      })
      this.failureEvent('error', {
        type: entry.type,
        code: error.code,
        stage: error.stage,
        requestId: entry.requestId,
        addonRequestId: entry.addonRequestId,
        instanceId: entry.instanceId,
        retryable: true,
        message: error.message,
        durationMs: Math.max(0, this.now() - entry.startedAt),
      })
      entry.reject(error)
    }
  }

  private invalidResponse(
    pending: PendingEntry,
    reason: string,
    connection: unknown,
    rawRequestId?: unknown,
  ): void {
    clearTimeout(pending.timer)
    this.pending.delete(pending.addonRequestId)
    const message =
      reason +
      ' (type=' +
      pending.type +
      ' addonRequestId=' +
      pending.addonRequestId +
      (pending.requestId ? ' requestId=' + pending.requestId : '') +
      ')'
    const error = makeChannelError('transport', 'invalid_response', message, {
      instanceId: pending.instanceId,
      requestId: pending.requestId,
      addonRequestId: pending.addonRequestId,
      retryable: true,
      evidence: {
        type: pending.type,
        ...(typeof rawRequestId === 'string' && rawRequestId
          ? { responseRequestId: rawRequestId }
          : {}),
        connectionInstanceId: connectionInstanceId(connection) ?? null,
      },
    })
    this.failureEvent('error', {
      type: pending.type,
      code: error.code,
      stage: error.stage,
      requestId: pending.requestId,
      addonRequestId: pending.addonRequestId,
      instanceId: pending.instanceId,
      retryable: true,
      message,
      durationMs: Math.max(0, this.now() - pending.startedAt),
    })
    pending.reject(error)
  }

  private responseFailure(pending: PendingEntry, msg: Record<string, unknown>): void {
    const code =
      typeof msg.code === 'string' && msg.code
        ? msg.code
        : typeof msg.error === 'string' && msg.error
          ? 'addon_error'
          : 'addon_error'
    const stage = typeof msg.stage === 'string' && msg.stage ? msg.stage : 'addon'
    const providedMessage =
      typeof msg.message === 'string' && msg.message
        ? msg.message
        : typeof msg.error === 'string' && msg.error
          ? msg.error
          : ''
    const message = providedMessage
      ? providedMessage
      : 'addon request failed: type=' +
        pending.type +
        ' code=' +
        code +
        ' addonRequestId=' +
        pending.addonRequestId +
        (pending.requestId ? ' requestId=' + pending.requestId : '')
    const rootCause =
      typeof msg.root_cause === 'string'
        ? msg.root_cause
        : typeof msg.rootCause === 'string'
          ? msg.rootCause
          : typeof msg.cause === 'string'
            ? msg.cause
            : undefined
    const fix = typeof msg.fix === 'string' ? msg.fix : undefined
    const retryable =
      typeof msg.retryable === 'boolean' ? msg.retryable : defaultRetryableForCode(code)
    const evidence = isPlainObject(msg.evidence) ? { ...msg.evidence } : undefined
    const error = makeChannelError(stage, code, message, {
      instanceId: pending.instanceId,
      requestId: pending.requestId,
      addonRequestId: pending.addonRequestId,
      retryable,
      ...(fix ? { fix } : {}),
      ...(evidence ? { evidence } : {}),
      ...(rootCause ? { rootCause, root_cause: rootCause } : {}),
      cause: msg.cause ?? rootCause ?? message,
    })
    this.failureEvent(defaultRetryableForCode(code) ? 'error' : 'warn', {
      type: pending.type,
      code,
      stage,
      requestId: pending.requestId,
      addonRequestId: pending.addonRequestId,
      instanceId: pending.instanceId,
      retryable,
      message,
      durationMs: Math.max(0, this.now() - pending.startedAt),
    })
    pending.reject(error)
  }

  /** Handle one parsed addon response/error; returns true when it resolved a pending entry. */
  handleResponse(connection: C, rawMsg: unknown): boolean {
    const msg = isPlainObject(rawMsg) ? rawMsg : null
    const rawRequestId = msg && typeof msg.requestId === 'string' ? msg.requestId : ''
    if (msg && rawRequestId) {
      const pending = this.pending.get(rawRequestId)
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(rawRequestId)
        const hasFailure = msg.ok === false || msg.status === 'error' || msg.status === 'failed'
        const hasSuccess =
          msg.ok === true ||
          msg.status === 'success' ||
          msg.status === 'ok' ||
          (msg.ok === undefined && msg.status === undefined && 'result' in msg)
        if (!hasFailure && !hasSuccess) {
          const restored = { ...pending } as PendingEntry
          this.invalidResponse(
            restored,
            'addon response has no ok/status field',
            connection,
            rawRequestId,
          )
          return true
        }
        if (hasFailure) {
          // Reinsert inside responseFailure path: responseFailure expects pending removed
          this.pending.set(rawRequestId, pending)
          this.pending.delete(rawRequestId)
          const failurePending = { ...pending } as PendingEntry
          this.responseFailure(failurePending, msg)
          return true
        }
        const durationMs = Math.max(0, this.now() - pending.startedAt)
        this.emit('debug', 'addon_request_completed', {
          type: pending.type,
          outcome: 'success',
          requestId: pending.requestId,
          addonRequestId: pending.addonRequestId,
          instanceId: pending.instanceId,
          durationMs,
        })
        pending.resolve(msg.result === undefined ? {} : msg.result)
        return true
      }
    }
    const instanceId = connectionInstanceId(connection)
    const matching = [...this.pending.values()].filter(
      (entry) => instanceId !== undefined && entry.instanceId === instanceId,
    )
    if (matching.length > 0) {
      for (const entry of matching) {
        this.invalidResponse(
          entry,
          msg ? 'unexpected addon response requestId' : 'invalid addon response (not an object)',
          connection,
          rawRequestId,
        )
      }
      return true
    }
    return false
  }

  failForInstance(instanceId: string, reason: string, code = 'instance_disconnected'): number {
    let count = 0
    for (const [id, pending] of [...this.pending.entries()]) {
      if (pending.instanceId !== instanceId) continue
      clearTimeout(pending.timer)
      this.pending.delete(id)
      const error = makeChannelError('transport', code, reason, {
        instanceId,
        requestId: pending.requestId,
        addonRequestId: pending.addonRequestId,
        retryable: true,
        evidence: { type: pending.type, reason },
      })
      this.failureEvent('error', {
        type: pending.type,
        code,
        stage: 'transport',
        requestId: pending.requestId,
        addonRequestId: pending.addonRequestId,
        instanceId,
        retryable: true,
        message: reason,
        durationMs: Math.max(0, this.now() - pending.startedAt),
      })
      pending.reject(error)
      count += 1
    }
    return count
  }

  close(reason = 'Gateway 已停止'): void {
    this.closed = true
    for (const [id, pending] of [...this.pending.entries()]) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      const error = makeChannelError('transport', 'gateway_closed', reason, {
        instanceId: pending.instanceId,
        requestId: pending.requestId,
        addonRequestId: pending.addonRequestId,
        retryable: true,
        evidence: { type: pending.type },
      })
      this.failureEvent('error', {
        type: pending.type,
        code: 'gateway_closed',
        stage: 'transport',
        requestId: pending.requestId,
        addonRequestId: pending.addonRequestId,
        instanceId: pending.instanceId,
        retryable: true,
        message: reason,
        durationMs: Math.max(0, this.now() - pending.startedAt),
      })
      pending.reject(error)
    }
  }

  get pendingCount(): number {
    return this.pending.size
  }

  pendingSnapshot(): PendingSnapshot[] {
    return [...this.pending.values()].map((entry) => ({
      instanceId: entry.instanceId,
      addonRequestId: entry.addonRequestId,
      ...(entry.requestId ? { requestId: entry.requestId } : {}),
      type: entry.type,
      startedAt: entry.startedAt,
    }))
  }
}
