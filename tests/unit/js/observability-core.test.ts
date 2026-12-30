import { describe, expect, it } from 'vitest'
import {
  getObservationContext,
  isValidRequestId,
  normalizeObservationContext,
  normalizeRequestId,
  runWithObservationContext,
  snapshotObservationContext,
  withObservationContext,
} from '../../../shared/observability/context.js'
import {
  isSensitiveKey,
  redactText,
  redactValue,
  sanitizeTraceback,
} from '../../../shared/observability/redact.js'
import {
  boundFields,
  clipText,
  enforceEventBudget,
  EVENT_MAX_BYTES,
  sanitizeTracebackField,
  truncationMarker,
} from '../../../shared/observability/bound.js'
import { createNoopLogger, parseLoggerConfig } from '../../../shared/observability/logger.js'

describe('observability context', () => {
  it('validates request IDs and replaces missing/invalid IDs', () => {
    expect(isValidRequestId('req-123.abc:X_Y')).toBe(true)
    expect(isValidRequestId('bad id')).toBe(false)
    expect(isValidRequestId('x'.repeat(129))).toBe(false)
    const generated = normalizeRequestId('bad value')
    expect(isValidRequestId(generated)).toBe(true)
    expect(generated).toMatch(/^req-/)
    expect(normalizeRequestId('req-keep')).toBe('req-keep')
  })

  it('normalizes bounded context and maps caller alias', () => {
    const ctx = normalizeObservationContext({
      requestId: 'req-1',
      addonRequestId: 'addon-2',
      jobId: 'job-3',
      instanceId: 'inst-4',
      sessionId: 'session-5',
      dshSessionId: 'session-6',
      agentId: 'agent-7',
      callId: 'call-8',
      turnId: 'turn-9',
      route: '/plan',
      method: 'POST',
    })
    expect(ctx).toMatchObject({
      requestId: 'req-1',
      addonRequestId: 'addon-2',
      jobId: 'job-3',
      instanceId: 'inst-4',
      sessionId: 'session-5',
      agentId: 'agent-7',
      callId: 'call-8',
      turnId: 'turn-9',
      route: '/plan',
      method: 'POST',
    })
    expect(ctx.sessionId).toBe('session-5')
    const long = normalizeObservationContext({ requestId: 'x'.repeat(200), agentId: 'bad\nvalue' })
    expect(long.requestId).toBeUndefined()
    expect(long.agentId).toBeUndefined()
  })

  it('propagates context across await and isolates async runs', async () => {
    expect(getObservationContext()).toBeUndefined()
    const result = await runWithObservationContext(
      normalizeObservationContext({ requestId: 'req-await', sessionId: 's1' }),
      async () => {
        await Promise.resolve()
        return snapshotObservationContext()
      },
    )
    expect(result).toEqual({ requestId: 'req-await', sessionId: 's1' })
    const isolated = await runWithObservationContext({ requestId: 'req-a' }, async () => {
      await new Promise((r) => setTimeout(r, 5))
      return snapshotObservationContext()
    })
    expect(isolated).toEqual({ requestId: 'req-a' })
  })

  it('withObservationContext runs the function with normalized context', async () => {
    const value = await withObservationContext({ requestId: 'req-W' }, async () => {
      await Promise.resolve()
      return getObservationContext()
    })
    expect(value).toEqual({ requestId: 'req-W' })
  })
})

describe('observability redaction', () => {
  it('detects sensitive key names without redacting correlation IDs', () => {
    for (const key of [
      'authorization',
      'set-cookie',
      'access_token',
      'refreshToken',
      'idToken',
      'apiKey',
      'client_secret',
      'password',
      'passwd',
      'private-key',
      'credentials',
      'accessKey',
    ]) {
      expect(isSensitiveKey(key), key).toBe(true)
    }
    for (const key of ['sessionId', 'callId', 'requestId', 'jobId', 'instanceId', 'route']) {
      expect(isSensitiveKey(key), key).toBe(false)
    }
  })

  it('redacts nested keys and text secrets before truncation', () => {
    const input = {
      authorization: 'Bearer abc.def.ghi',
      nested: {
        apiKey: 'sk-live-secret-value',
        password: 'p@ss',
        safe: 'sessionId=abc & token=supersecret123',
        note: 'Authorization: Bearer token-1; cookie: sid=xyz',
        query: 'https://example.test/x?token=secret123&x=1',
      },
      list: [{ client_secret: 's1' }, 'plain sk-1234567890abcdef text'],
    }
    const out = redactValue(input) as Record<string, unknown>
    const text = JSON.stringify(out)
    expect(text).not.toContain('abc.def.ghi')
    expect(text).not.toContain('sk-live-secret-value')
    expect(text).not.toContain('p@ss')
    expect(text).not.toContain('supersecret123')
    expect(text).not.toContain('token-1')
    expect(text).not.toContain('secret123')
    expect(text).not.toContain('sk-1234567890abcdef')
    expect(out.authorization).toBe('[REDACTED]')
    expect((out.nested as Record<string, unknown>).apiKey).toBe('[REDACTED]')
    expect(redactText('Bearer abc.def and sk-abcdef123456')).not.toContain('abc.def')
  })

  it('handles cycles, depth, large arrays and objects deterministically', () => {
    const cyclic: Record<string, unknown> = { a: 1 }
    cyclic.self = cyclic
    expect(JSON.stringify(redactValue(cyclic))).toContain('[Circular]')
    let deep: Record<string, unknown> = { secret: 'x' }
    for (let i = 0; i < 12; i++) deep = { child: deep }
    expect(() => JSON.stringify(redactValue(deep))).not.toThrow()
    expect(JSON.stringify(redactValue(deep))).toContain('[MaxDepth]')
    expect(
      (redactValue({ a: Array.from({ length: 60 }, (_, i) => i) }) as { a: unknown[] }).a.length,
    ).toBeLessThanOrEqual(51)
    const many = Object.fromEntries(Array.from({ length: 120 }, (_, i) => ['k' + i, i]))
    expect(Object.keys(redactValue(many) as object).length).toBeLessThanOrEqual(101)
  })

  it('sanitizeTraceback preserves frames and exception type, redacts, and bounds to 4000', () => {
    const big = `Traceback (most recent call last):\n  File "script.py", line 10, in run\n    key = "Bearer abcdefghijklmnop"\n    apiKey=supersecret\nRuntimeError: boom ${'x'.repeat(9000)}`
    const out = sanitizeTraceback(big)
    expect(out.length).toBeLessThanOrEqual(4000)
    expect(out).toContain('Traceback (most recent call last)')
    expect(out).toContain('File "script.py"')
    expect(out).toContain('RuntimeError')
    expect(out).not.toContain('abcdefghijklmnop')
    expect(out).not.toContain('supersecret')
    expect(out).toContain('truncated')
  })
})

describe('observability bounded fields and budget', () => {
  it('clips strings with stable truncation markers', () => {
    const clipped = clipText('abcdefghij'.repeat(10), 40)
    expect(clipped.value.length).toBeLessThanOrEqual(40)
    expect(clipped.truncated).toBe(true)
    expect(clipped.value).toContain('truncated')
    expect(truncationMarker(10)).toContain('truncated 10 chars')
    expect(clipText('short', 20)).toEqual({ value: 'short', truncated: false, originalLength: 5 })
  })

  it('returns stable sorted dedup truncatedFields and sanitizes after redaction', () => {
    const fields = {
      big: 'y'.repeat(12000),
      stack:
        'Traceback (most recent call last):\n  File "a.py", line 1\nError: ' + 'z'.repeat(5000),
      nested: { big: 'q'.repeat(9000), authorization: 'Bearer secret-value' },
      small: 'ok',
      raw: 'r'.repeat(800),
      password: 'p'.repeat(9000),
    }
    const result = boundFields(fields)
    expect(result.fields.password).toBe('[REDACTED]')
    expect(result.truncatedFields).toEqual([...result.truncatedFields].sort())
    expect(new Set(result.truncatedFields).size).toBe(result.truncatedFields.length)
    expect(result.truncatedFields).toEqual(
      expect.arrayContaining(['big', 'stack', 'nested.big', 'raw']),
    )
    expect(result.logPayloadTruncated).toBe(true)
    expect(JSON.stringify(result.fields)).not.toContain('secret-value')
    expect(String(result.fields.stack).length).toBeLessThanOrEqual(4000)
    expect(String(result.fields.raw).length).toBeLessThanOrEqual(512)
    expect(String(result.fields.big).length).toBeLessThanOrEqual(8192)
    expect(result.fields.small).toBe('ok')
  })

  it('enforces the 32768-byte event budget while retaining required and correlation fields', () => {
    const event: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level: 'error',
      event: 'test_event',
      service: 'gateway',
      pid: 1234,
      requestId: 'req-keep',
      addonRequestId: 'addon-keep',
      jobId: 'job-keep',
      instanceId: 'inst-keep',
      huge: 'x'.repeat(60000),
      nested: { arr: Array.from({ length: 100 }, () => 'y'.repeat(500)) },
      extra: { a: 1, b: 2 },
    }
    const out = enforceEventBudget(event)
    const line = JSON.stringify(out)
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(EVENT_MAX_BYTES)
    expect(out).toMatchObject({
      ts: event.ts,
      level: 'error',
      event: 'test_event',
      service: 'gateway',
      pid: 1234,
      requestId: 'req-keep',
      addonRequestId: 'addon-keep',
      jobId: 'job-keep',
      instanceId: 'inst-keep',
      log_payload_truncated: true,
    })
    expect(Array.isArray(out.truncatedFields)).toBe(true)
    expect(out.truncatedFields).toEqual([...(out.truncatedFields as string[])].sort())
    expect(new Set(out.truncatedFields as string[]).size).toBe(
      (out.truncatedFields as string[]).length,
    )
  })

  it('uses sanitizeTracebackField for traceback fields', () => {
    const s = sanitizeTracebackField(
      'Traceback (most recent call last):\n  File "x.py", line 1\nValueError: bad',
    )
    expect(s).toContain('Traceback')
    expect(s).toContain('ValueError')
  })
})

describe('observability defaults and config', () => {
  it('noop logger has no side effects and accepts all calls', async () => {
    const before = process.env.DSH_BLENDER_LOG_LEVEL
    process.env.DSH_BLENDER_LOG_LEVEL = 'debug'
    const logger = createNoopLogger()
    expect(() => {
      logger.debug('evt')
      logger.info('evt', { nested: { token: 'secret' } })
      logger.child({ jobId: 'job-1' }).warn('evt2')
      logger.error('evt3')
    }).not.toThrow()
    expect(await logger.whenReady()).toBe(true)
    expect(await logger.flush()).toBe(true)
    await expect(logger.close()).resolves.toBeUndefined()
    expect(logger.status()).toMatchObject({ ready: true, degraded: false, dir: null })
    expect(process.env.DSH_BLENDER_LOG_LEVEL).toBe('debug')
    process.env.DSH_BLENDER_LOG_LEVEL = before
  })

  it('parses log env defaults, ranges and invalid fallbacks', () => {
    expect(parseLoggerConfig({})).toMatchObject({
      level: 'info',
      maxBytes: 5000000,
      keep: 3,
      warnings: [],
    })
    expect(
      parseLoggerConfig({
        DSH_BLENDER_LOG_LEVEL: 'debug',
        DSH_BLENDER_LOG_MAX_BYTES: '4096',
        DSH_BLENDER_LOG_KEEP: '5',
      }),
    ).toMatchObject({
      level: 'debug',
      maxBytes: 4096,
      keep: 5,
      warnings: [],
    })
    const bad = parseLoggerConfig({
      DSH_BLENDER_LOG_LEVEL: 'verbose',
      DSH_BLENDER_LOG_MAX_BYTES: '10',
      DSH_BLENDER_LOG_KEEP: '1000',
    })
    expect(bad.level).toBe('info')
    expect(bad.maxBytes).toBe(5000000)
    expect(bad.keep).toBe(3)
    expect(bad.warnings.length).toBe(3)
  })
})
