import { isUuid } from './capabilities.js'
import { invalidRequest, TripoModuleError } from './errors.js'
import type {
  TripoJson,
  TripoMaskMessage,
  TripoMaskSessionView,
  TripoMaskTerminalResult,
  TripoMaskVersion,
} from './types.js'
import {
  isRecord,
  redactMaskText,
  malformedMask,
  previousMessageStillRunning,
} from './mask-core.js'

export function requireSessionId(id: unknown): string {
  if (!isUuid(id)) {
    throw invalidRequest('id', 'id must be a valid Tripo session ID (UUID)')
  }
  return id
}

export function requirePositiveIntegerField(
  value: unknown,
  field: string,
  operation: string,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw malformedMask(operation, field)
  }
  return value
}

export function requireNonNegativeIntegerField(
  value: unknown,
  field: string,
  operation: string,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw malformedMask(operation, field)
  }
  return value
}

export function requireNumberField(value: unknown, field: string, operation: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw malformedMask(operation, field)
  }
  return value
}

export function requireStringField(value: unknown, field: string, operation: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw malformedMask(operation, field)
  }
  return value
}

export function requireMaskUrl(value: unknown, field: string, operation: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8192) {
    throw malformedMask(operation, field)
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw malformedMask(operation, field)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw malformedMask(operation, field)
  }
  if (parsed.username || parsed.password) throw malformedMask(operation, field)
  return value
}

export function unwrapEnvelope(raw: unknown): unknown {
  if (
    isRecord(raw) &&
    isRecord(raw.data) &&
    raw.session_id === undefined &&
    raw.type === undefined &&
    (raw.code === 0 || raw.status === 'success')
  ) {
    return raw.data
  }
  return raw
}

export function parseMaskVersion(raw: unknown, operation: string): TripoMaskVersion {
  if (!isRecord(raw)) throw malformedMask(operation, 'masks')
  return {
    version: requirePositiveIntegerField(raw.version, 'masks.version', operation),
    maskUrl: requireMaskUrl(raw.mask_url, 'masks.mask_url', operation),
    prompt: requireStringField(raw.prompt, 'masks.prompt', operation),
    createdAt: requireStringField(raw.created_at, 'masks.created_at', operation),
  }
}

export function parseMaskMessage(raw: unknown, operation: string): TripoMaskMessage {
  if (!isRecord(raw)) throw malformedMask(operation, 'messages')
  if (raw.role !== 'user' && raw.role !== 'assistant') {
    throw malformedMask(operation, 'messages.role')
  }
  return {
    role: raw.role,
    content: requireStringField(raw.content, 'messages.content', operation),
    createdAt: requireStringField(raw.created_at, 'messages.created_at', operation),
  }
}

export function parseMaskSessionView(raw: unknown): TripoMaskSessionView {
  const data = unwrapEnvelope(raw)
  if (!isRecord(data)) throw malformedMask('maskSessions.open')
  const status = data.status
  if (status !== 'ready' && status !== 'awaiting_confirm' && status !== 'closed') {
    throw malformedMask('maskSessions.open', 'status')
  }
  let finalMaskVersion: number | null = null
  if (data.final_mask_version !== null && data.final_mask_version !== undefined) {
    finalMaskVersion = requirePositiveIntegerField(
      data.final_mask_version,
      'final_mask_version',
      'maskSessions.open',
    )
  }
  if (!Array.isArray(data.masks)) throw malformedMask('maskSessions.open', 'masks')
  if (!Array.isArray(data.messages)) throw malformedMask('maskSessions.open', 'messages')
  return {
    sessionId: requireStringField(data.session_id, 'session_id', 'maskSessions.open'),
    status,
    turnCount: requireNonNegativeIntegerField(data.turn_count, 'turn_count', 'maskSessions.open'),
    maxTurns: requireNonNegativeIntegerField(data.max_turns, 'max_turns', 'maskSessions.open'),
    maxMasks: requireNonNegativeIntegerField(data.max_masks, 'max_masks', 'maskSessions.open'),
    finalMaskVersion,
    expiresAt: requireStringField(data.expires_at, 'expires_at', 'maskSessions.open'),
    createdAt: requireStringField(data.created_at, 'created_at', 'maskSessions.open'),
    masks: data.masks.map((entry) => parseMaskVersion(entry, 'maskSessions.open')),
    messages: data.messages.map((entry) => parseMaskMessage(entry, 'maskSessions.open')),
  }
}

export function parseLimitReached(
  data: Record<string, unknown>,
  operation: string,
): Extract<TripoMaskTerminalResult, { type: 'limit_reached' }> {
  if (data.limit_reason !== 'max_masks' && data.limit_reason !== 'max_turns') {
    throw malformedMask(operation, 'limit_reason')
  }
  if (data.task_status !== 'success' && data.task_status !== 'cancelled') {
    throw malformedMask(operation, 'task_status')
  }
  if (data.assistant_reply !== undefined && typeof data.assistant_reply !== 'string') {
    throw malformedMask(operation, 'assistant_reply')
  }
  const result: Extract<TripoMaskTerminalResult, { type: 'limit_reached' }> = {
    type: 'limit_reached',
    limitReason: data.limit_reason,
    taskStatus: data.task_status,
    masks: requireNonNegativeIntegerField(data.masks, 'masks', operation),
    llmTurns: requireNonNegativeIntegerField(data.llm_turns, 'llm_turns', operation),
    chargedCredits: requireNumberField(data.charged_credits, 'charged_credits', operation),
    ...(typeof data.assistant_reply === 'string' ? { assistantReply: data.assistant_reply } : {}),
  }
  if (data.task_status === 'success') {
    const maskVersion = requirePositiveIntegerField(data.mask_version, 'mask_version', operation)
    result.maskVersion = maskVersion
    result.maskUrl = requireMaskUrl(data.mask_url, 'mask_url', operation)
  } else {
    if (
      data.mask_version !== null &&
      data.mask_version !== undefined &&
      (typeof data.mask_version !== 'number' ||
        !Number.isInteger(data.mask_version) ||
        data.mask_version <= 0)
    ) {
      throw malformedMask(operation, 'mask_version')
    }
    result.maskVersion = null
  }
  return result
}

export function parseMaskMessageResult(raw: unknown, operation: string): TripoMaskTerminalResult {
  const data = unwrapEnvelope(raw)
  if (!isRecord(data)) throw malformedMask(operation)
  const type = data.type
  if (type === 'reply') {
    return {
      type: 'reply',
      assistantReply: requireStringField(data.assistant_reply, 'assistant_reply', operation),
    }
  }
  if (type === 'mask') {
    return {
      type: 'mask',
      assistantReply: requireStringField(data.assistant_reply, 'assistant_reply', operation),
      maskVersion: requirePositiveIntegerField(data.mask_version, 'mask_version', operation),
      maskUrl: requireMaskUrl(data.mask_url, 'mask_url', operation),
    }
  }
  if (type === 'mask_failed') {
    return {
      type: 'mask_failed',
      assistantReply: requireStringField(data.assistant_reply, 'assistant_reply', operation),
    }
  }
  if (type === 'limit_reached') {
    return parseLimitReached(data, operation)
  }
  throw malformedMask(operation, 'type')
}

export function parseFinishResponse(
  raw: unknown,
  operation: string,
): {
  sessionId: string
  taskStatus: 'success' | 'cancelled'
  maskVersion: number | null
  maskUrl?: string
  masks: number
  llmTurns: number
  chargedCredits: number
} {
  const data = unwrapEnvelope(raw)
  if (!isRecord(data)) throw malformedMask(operation)
  const taskStatus = data.task_status
  if (taskStatus !== 'success' && taskStatus !== 'cancelled') {
    throw malformedMask(operation, 'task_status')
  }
  const sessionId = requireStringField(data.session_id, 'session_id', operation)
  let maskVersion: number | null = null
  let maskUrl: string | undefined
  if (taskStatus === 'success') {
    maskVersion = requirePositiveIntegerField(data.mask_version, 'mask_version', operation)
    maskUrl = requireMaskUrl(data.mask_url, 'mask_url', operation)
  } else if (data.mask_version !== null && data.mask_version !== undefined) {
    if (
      typeof data.mask_version !== 'number' ||
      !Number.isInteger(data.mask_version) ||
      data.mask_version <= 0
    ) {
      throw malformedMask(operation, 'mask_version')
    }
  }
  return {
    sessionId,
    taskStatus,
    maskVersion,
    ...(maskUrl !== undefined ? { maskUrl } : {}),
    masks: requireNonNegativeIntegerField(data.masks, 'masks', operation),
    llmTurns: requireNonNegativeIntegerField(data.llm_turns, 'llm_turns', operation),
    chargedCredits: requireNumberField(data.charged_credits, 'charged_credits', operation),
  }
}

export interface MaskHttpErrorContext {
  message: string
  code: string | number | undefined
  numeric: number | undefined
  details: Record<string, TripoJson>
}

export function parseMaskHttpErrorContext(
  status: number,
  bodyText: string,
  apiKey: string,
): MaskHttpErrorContext {
  let parsed: Record<string, unknown> | undefined
  try {
    const candidate = JSON.parse(bodyText) as unknown
    if (isRecord(candidate)) parsed = candidate
  } catch {
    parsed = undefined
  }
  const messageText =
    typeof parsed?.message === 'string'
      ? parsed.message
      : status >= 500
        ? ''
        : bodyText.slice(0, 500)
  const message = redactMaskText(messageText || `Tripo request failed with HTTP ${status}`, [
    apiKey,
  ])
  const code =
    typeof parsed?.code === 'number' || typeof parsed?.code === 'string' ? parsed.code : undefined
  const numeric = typeof code === 'number' ? code : code !== undefined ? Number(code) : undefined
  const details: Record<string, TripoJson> = {
    httpStatus: status,
    ...(code !== undefined ? { upstreamCode: code } : {}),
  }
  return { message, code, numeric, details }
}

export function maskHttpError(
  status: number,
  apiKey: string,
  context: MaskHttpErrorContext,
  code: string,
  retryable: boolean,
  details: Record<string, TripoJson> = context.details,
  message = context.message,
): TripoModuleError {
  return new TripoModuleError({
    code,
    message,
    retryable,
    upstreamCode: context.code,
    httpStatus: status,
    details,
    secrets: [apiKey],
  })
}

export function classifyMaskHttpError(
  status: number,
  bodyText: string,
  apiKey: string,
): TripoModuleError {
  const context = parseMaskHttpErrorContext(status, bodyText, apiKey)
  const { message, numeric } = context
  if (previousMessageStillRunning(message)) {
    return maskHttpError(status, apiKey, context, 'tripo_session_busy', true, {
      httpStatus: status,
    })
  }
  if (status >= 500 || numeric === 1000 || numeric === 1001 || numeric === 1008) {
    return maskHttpError(
      status,
      apiKey,
      context,
      'tripo_submission_uncertain',
      false,
      { httpStatus: status, reason: 'upstream_5xx' },
      status >= 500 ? message : 'Tripo session write outcome is uncertain',
    )
  }
  if (status === 401 || numeric === 2 || numeric === 1002) {
    return maskHttpError(status, apiKey, context, 'tripo_auth_invalid', false)
  }
  if (status === 403 || numeric === 2010) {
    const insufficient = /insufficient balance/i.test(message) || numeric === 2010
    return maskHttpError(
      status,
      apiKey,
      context,
      insufficient ? 'tripo_insufficient_balance' : 'tripo_auth_invalid',
      false,
    )
  }
  if (status === 429 || numeric === 1007 || numeric === 2000) {
    return maskHttpError(status, apiKey, context, 'tripo_rate_limited', true)
  }
  if (
    status === 404 ||
    numeric === 2001 ||
    /session.*not found|session_id.*invalid/i.test(message)
  ) {
    return maskHttpError(status, apiKey, context, 'tripo_task_not_found', false)
  }
  return maskHttpError(status, apiKey, context, 'tripo_invalid_request', false)
}

export function classifySseEventError(
  data: Record<string, unknown>,
  apiKey: string,
): TripoModuleError {
  const message = redactMaskText(
    typeof data.message === 'string'
      ? data.message
      : typeof data.error === 'string'
        ? data.error
        : 'Tripo mask stream returned an error',
    [apiKey],
  )
  const rawCode = data.code
  const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? rawCode : undefined
  const numeric =
    typeof rawCode === 'number' ? rawCode : rawCode !== undefined ? Number(rawCode) : undefined
  if (previousMessageStillRunning(message)) {
    return new TripoModuleError({
      code: 'tripo_session_busy',
      message,
      retryable: true,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 2 || numeric === 1002 || /unauthori[sz]ed/i.test(message)) {
    return new TripoModuleError({
      code: 'tripo_auth_invalid',
      message,
      retryable: false,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 2010 || /insufficient balance/i.test(message)) {
    return new TripoModuleError({
      code: 'tripo_insufficient_balance',
      message,
      retryable: false,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 1007 || numeric === 2000) {
    return new TripoModuleError({
      code: 'tripo_rate_limited',
      message,
      retryable: true,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 1000 || numeric === 1001 || numeric === 1008) {
    return new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message,
      retryable: true,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  return new TripoModuleError({
    code: 'tripo_invalid_request',
    message,
    retryable: false,
    upstreamCode: code,
    secrets: [apiKey],
  })
}
