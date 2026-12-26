import { invalidRequest, TripoModuleError } from './errors.js'
import { TripoSseParser } from './mask-sse.js'
import type { TripoSseRawEvent } from './mask-sse.js'
import type { TripoMaskStreamEvent, TripoMaskTerminalResult } from './types.js'
import { CONTENT_MAX_LENGTH, isRecord, malformedMask } from './mask-core.js'
import type { TripoMaskStreamResponse } from './mask-core.js'
import { unwrapEnvelope, parseMaskMessageResult, classifySseEventError } from './mask-parsers.js'

export interface MaskStreamReader {
  read: () => Promise<{ done: boolean; value?: unknown }>
  cancel?: () => Promise<void>
  releaseLock?: () => void
}

export interface MaskStreamBodyReader {
  getReader?: () => MaskStreamReader
}

export type MaskStreamBody =
  MaskStreamBodyReader | AsyncIterable<unknown> | string | Uint8Array | undefined

export function pushMaskStreamChunk(parser: TripoSseParser, value: unknown): void {
  if (value === undefined) return
  parser.push(
    typeof value === 'string' || value instanceof Uint8Array
      ? value
      : new Uint8Array(value as ArrayBuffer),
  )
}

export async function readMaskReaderStream(
  reader: MaskStreamReader,
  parser: TripoSseParser,
  registerCleanup: (cleanup: () => void) => void,
): Promise<void> {
  registerCleanup(() => {
    try {
      void reader.cancel?.()
    } catch {
      // ignore
    }
    try {
      reader.releaseLock?.()
    } catch {
      // ignore
    }
  })
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    pushMaskStreamChunk(parser, chunk.value)
  }
}

export async function readMaskIteratorStream(
  body: AsyncIterable<unknown>,
  parser: TripoSseParser,
  registerCleanup: (cleanup: () => void) => void,
): Promise<void> {
  const iterator = body[Symbol.asyncIterator]()
  registerCleanup(() => {
    try {
      void iterator.return?.()
    } catch {
      // ignore
    }
  })
  for (;;) {
    const next = await iterator.next()
    if (next.done) break
    pushMaskStreamChunk(parser, next.value)
  }
}

export async function readStreamBody(
  response: TripoMaskStreamResponse,
  parser: TripoSseParser,
  registerCleanup: (cleanup: () => void) => void,
): Promise<void> {
  const body = response.body as MaskStreamBody
  if (body && typeof (body as MaskStreamBodyReader).getReader === 'function') {
    await readMaskReaderStream((body as MaskStreamBodyReader).getReader!(), parser, registerCleanup)
    return
  }
  if (body && typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
    await readMaskIteratorStream(body as AsyncIterable<unknown>, parser, registerCleanup)
    return
  }
  if (typeof body === 'string' || body instanceof Uint8Array) {
    parser.push(body)
    return
  }
  if (typeof response.text === 'function') {
    parser.push(await response.text())
    return
  }
  throw malformedMask('maskSessions.send', 'stream')
}

export const KNOWN_MASK_STREAM_TYPES = new Set([
  'progress',
  'reply',
  'mask',
  'mask_failed',
  'limit_reached',
  'error',
])

export function resolveMaskStreamEventName(raw: TripoSseRawEvent, data: unknown): string {
  let eventName = raw.event
  if (isRecord(data) && typeof data.type === 'string' && KNOWN_MASK_STREAM_TYPES.has(data.type)) {
    // Prefer a known explicit type over generic message framing.
    eventName = data.type
  }
  return eventName
}

export function progressStreamEvent(
  data: unknown,
): Extract<TripoMaskStreamEvent, { type: 'progress' }> {
  const event: Extract<TripoMaskStreamEvent, { type: 'progress' }> = { type: 'progress' }
  if (isRecord(data)) {
    const reply =
      typeof data.assistant_reply === 'string'
        ? data.assistant_reply
        : typeof data.message === 'string'
          ? data.message
          : typeof data.content === 'string'
            ? data.content
            : undefined
    if (reply !== undefined) event.assistantReply = reply
  } else if (typeof data === 'string' && data.length > 0) {
    event.assistantReply = data
  }
  return event
}

export function streamErrorEvent(
  data: unknown,
  apiKey: string,
): { kind: 'error'; error: TripoModuleError } {
  if (isRecord(data)) {
    if (isRecord(data.error)) {
      return { kind: 'error', error: classifySseEventError(data.error, apiKey) }
    }
    return { kind: 'error', error: classifySseEventError(data, apiKey) }
  }
  return {
    kind: 'error',
    error: new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: 'Tripo mask stream returned an error',
      retryable: true,
      secrets: [apiKey],
    }),
  }
}

export function normalizeStreamEvent(
  raw: TripoSseRawEvent,
  apiKey: string,
):
  | { kind: 'progress'; event: Extract<TripoMaskStreamEvent, { type: 'progress' }> }
  | { kind: 'terminal'; event: TripoMaskTerminalResult }
  | { kind: 'error'; error: TripoModuleError }
  | { kind: 'ignore' } {
  if (raw.data === '[DONE]') return { kind: 'ignore' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.data) as unknown
  } catch {
    parsed = raw.data
  }
  const data = unwrapEnvelope(parsed)
  const eventName = resolveMaskStreamEventName(raw, data)
  if (eventName === 'progress') {
    return { kind: 'progress', event: progressStreamEvent(data) }
  }
  if (eventName === 'error') return streamErrorEvent(data, apiKey)
  if (
    eventName === 'reply' ||
    eventName === 'mask' ||
    eventName === 'mask_failed' ||
    eventName === 'limit_reached'
  ) {
    const withType = isRecord(data) ? { ...data, type: data.type ?? eventName } : data
    return {
      kind: 'terminal',
      event: parseMaskMessageResult(withType, 'maskSessions.send'),
    }
  }
  // Unknown heartbeat/non-whitelisted event: ignored to preserve stream framing.
  return { kind: 'ignore' }
}

export function validateContent(content: unknown): string {
  if (typeof content !== 'string') {
    throw invalidRequest('input.content', 'content must be a string')
  }
  if (content.length < 1 || content.length > CONTENT_MAX_LENGTH) {
    throw invalidRequest(
      'input.content',
      `content must be between 1 and ${CONTENT_MAX_LENGTH} characters`,
    )
  }
  if (content.trim().length === 0) {
    throw invalidRequest('input.content', 'content must not be empty')
  }
  return content
}

export function validateOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw invalidRequest(field, `${field} must be a boolean`)
  }
  return value
}
