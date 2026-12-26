// Read-only account balance and usage-history facade. Usage is a billing
// reconciliation view only: no prompts/URLs, no disk writes, no asset library.
import { invalidRequest, TripoModuleError } from './errors.js'
import type { TripoBalanceView, TripoUsageItem, TripoUsagePage, TripoUsageQuery } from './types.js'
import type { TripoRequestOptions } from './transport.js'

export interface TripoAccountClient {
  requestJson<T = unknown>(options: TripoRequestOptions): Promise<T>
}

export interface NormalizedTripoUsageQuery {
  startTime: string
  endTime: string
  pageSize: number
  cursor?: string
}

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([Zz]|[+-](\d{2}):(\d{2}))$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function malformed(operation: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: `Tripo ${operation} response is malformed`,
    retryable: true,
    details: { operation },
  })
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return leap ? 29 : 28
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30
  return 31
}

/** Strict RFC 3339 parser requiring an explicit Z or ±HH:MM offset. */
export function parseTripoRfc3339(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = RFC3339.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const fraction = match[7] ?? ''
  const millis = fraction.length > 0 ? Number(`0.${fraction}`) * 1000 : 0
  const zone = match[8]
  let offsetMinutes = 0
  if (zone !== 'Z' && zone !== 'z') {
    const offsetHour = Number(match[9])
    const offsetMinute = Number(match[10])
    if (offsetHour > 23 || offsetMinute > 59) return null
    const sign = zone.startsWith('-') ? -1 : 1
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute)
  }
  const utc =
    Date.UTC(year, month - 1, day, hour, minute, second) +
    Math.round(millis) -
    offsetMinutes * 60 * 1000
  return Number.isFinite(utc) ? utc : null
}

const MAX_USAGE_RANGE_MS = 31 * 24 * 60 * 60 * 1000

export function validateTripoUsageQuery(query: unknown): NormalizedTripoUsageQuery {
  if (!isRecord(query)) {
    throw invalidRequest('query', 'usage query must be an object')
  }
  const startMs = parseTripoRfc3339(query.startTime)
  if (startMs === null) {
    throw invalidRequest('startTime', 'startTime must be an RFC 3339 timestamp with offset')
  }
  const endMs = parseTripoRfc3339(query.endTime)
  if (endMs === null) {
    throw invalidRequest('endTime', 'endTime must be an RFC 3339 timestamp with offset')
  }
  if (endMs <= startMs) {
    throw invalidRequest('endTime', 'endTime must be later than startTime')
  }
  if (endMs - startMs > MAX_USAGE_RANGE_MS) {
    throw invalidRequest('endTime', 'usage time range must not exceed 31 days')
  }
  let pageSize = 100
  if (query.pageSize !== undefined) {
    if (
      typeof query.pageSize !== 'number' ||
      !Number.isInteger(query.pageSize) ||
      query.pageSize < 1 ||
      query.pageSize > 100
    ) {
      throw invalidRequest('pageSize', 'pageSize must be an integer from 1 to 100')
    }
    pageSize = query.pageSize
  }
  let cursor: string | undefined
  if (query.cursor !== undefined) {
    if (typeof query.cursor !== 'string' || query.cursor.trim().length === 0) {
      throw invalidRequest('cursor', 'cursor must be a non-empty string')
    }
    cursor = query.cursor
  }
  return {
    startTime: query.startTime as string,
    endTime: query.endTime as string,
    pageSize,
    ...(cursor !== undefined ? { cursor } : {}),
  }
}

export function normalizeTripoBalance(data: unknown): TripoBalanceView {
  if (!isRecord(data)) throw malformed('account.balance')
  const {
    balance,
    frozen,
    currency,
    balance_amount: balanceAmount,
    frozen_amount: frozenAmount,
  } = data
  if (
    typeof balance !== 'number' ||
    !Number.isFinite(balance) ||
    typeof frozen !== 'number' ||
    !Number.isFinite(frozen) ||
    typeof currency !== 'string' ||
    typeof balanceAmount !== 'string' ||
    typeof frozenAmount !== 'string'
  ) {
    throw malformed('account.balance')
  }
  return {
    balance,
    frozen,
    currency,
    balanceAmount,
    frozenAmount,
  }
}

export async function fetchTripoBalance(client: TripoAccountClient): Promise<TripoBalanceView> {
  const data = await client.requestJson<unknown>({
    method: 'GET',
    path: '/account/balance',
    safetyClass: 'safe-read',
  })
  return normalizeTripoBalance(data)
}

function normalizeUsageItem(raw: unknown): TripoUsageItem {
  if (!isRecord(raw)) throw malformed('account.usage')
  if (
    typeof raw.task_id !== 'string' ||
    typeof raw.type !== 'string' ||
    typeof raw.status !== 'string' ||
    typeof raw.created_at !== 'string'
  ) {
    throw malformed('account.usage')
  }
  const item: TripoUsageItem = {
    taskId: raw.task_id,
    type: raw.type,
    status: raw.status,
    createdAt: raw.created_at,
  }
  if (raw.model_version !== undefined) {
    if (typeof raw.model_version !== 'string') throw malformed('account.usage')
    item.modelVersion = raw.model_version
  }
  if (raw.completed_at !== undefined) {
    if (typeof raw.completed_at !== 'string') throw malformed('account.usage')
    item.completedAt = raw.completed_at
  }
  if (raw.credits_consumed !== undefined) {
    if (typeof raw.credits_consumed !== 'number' || !Number.isFinite(raw.credits_consumed)) {
      throw malformed('account.usage')
    }
    item.creditsConsumed = raw.credits_consumed
  }
  if (raw.cost_amount !== undefined) {
    if (typeof raw.cost_amount !== 'string') throw malformed('account.usage')
    item.costAmount = raw.cost_amount
  }
  if (raw.currency !== undefined) {
    if (typeof raw.currency !== 'string') throw malformed('account.usage')
    item.currency = raw.currency
  }
  return item
}

export function normalizeTripoUsagePage(data: unknown): TripoUsagePage {
  if (!isRecord(data) || !Array.isArray(data.items) || typeof data.has_more !== 'boolean') {
    throw malformed('account.usage')
  }
  const items = data.items.map((entry) => normalizeUsageItem(entry))
  const page: TripoUsagePage = {
    items,
    hasMore: data.has_more,
  }
  if (data.next_cursor !== undefined && data.next_cursor !== null) {
    if (typeof data.next_cursor !== 'string') throw malformed('account.usage')
    page.nextCursor = data.next_cursor
  }
  return page
}

export async function fetchTripoUsage(
  client: TripoAccountClient,
  query: TripoUsageQuery,
): Promise<TripoUsagePage> {
  // Validate locally before resolving credentials or touching the network.
  const normalized = validateTripoUsageQuery(query)
  const queryParams: Record<string, string | number> = {
    start_time: normalized.startTime,
    end_time: normalized.endTime,
    page_size: normalized.pageSize,
  }
  if (normalized.cursor !== undefined) queryParams.cursor = normalized.cursor
  const data = await client.requestJson<unknown>({
    method: 'GET',
    path: '/account/usage/history',
    query: queryParams,
    safetyClass: 'safe-read',
  })
  return normalizeTripoUsagePage(data)
}
