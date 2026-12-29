import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createLocalLogger } from '../../../shared/observability/logger.js'
import { runWithObservationContext } from '../../../shared/observability/context.js'

const dirs: string[] = []
function tempDir(prefix = 'dsh-obs-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()!
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best-effort Windows cleanup
    }
  }
})

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function readJsonl(files: string[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    if (!text) continue
    expect(text.endsWith('\n')).toBe(true)
    for (const line of text.trimEnd().split('\n')) {
      if (!line) continue
      out.push(JSON.parse(line) as Record<string, unknown>)
    }
  }
  return out
}

describe('Local pino logger lifecycle', () => {
  it('writes JSONL with required fields, context mixin, redaction and level filtering', async () => {
    const root = tempDir()
    const dir = path.join(root, 'logs', 'gateway')
    const logger = createLocalLogger({ service: 'gateway', dir, level: 'info' })
    expect(await logger.whenReady(5000)).toBe(true)
    logger.debug('hidden_debug', { n: 1 })
    logger.info('gateway_event', {
      nested: { authorization: 'Bearer top-secret-token', apiKey: 'sk-secret-123456' },
      note: 'password=hunter2',
      big: 'x'.repeat(12000),
    })
    await runWithObservationContext(
      { requestId: 'req-ctx', addonRequestId: 'addon-ctx', jobId: 'job-ctx', sessionId: 'sess-1' },
      async () => {
        await Promise.resolve()
        logger.info('context_event', { outcome: 'success' })
      },
    )
    expect(await logger.flush(5000)).toBe(true)
    await logger.close(5000)
    expect(logger.status()).toMatchObject({ ready: true, degraded: false, dir })
    const files = readdirSync(dir).map((f) => path.join(dir, f))
    expect(files.length).toBeGreaterThanOrEqual(1)
    const events = readJsonl(files)
    const info = events.find((e) => e.event === 'gateway_event')
    expect(info).toBeTruthy()
    expect(info).toMatchObject({ level: 'info', event: 'gateway_event', service: 'gateway' })
    expect(typeof info!.ts).toBe('string')
    expect(new Date(String(info!.ts)).toISOString()).toBe(info!.ts)
    expect(typeof info!.pid).toBe('number')
    expect(JSON.stringify(info)).not.toContain('top-secret-token')
    expect(JSON.stringify(info)).not.toContain('sk-secret-123456')
    expect(JSON.stringify(info)).not.toContain('hunter2')
    expect(JSON.stringify(info)).toContain('[REDACTED]')
    const ctxEvent = events.find((e) => e.event === 'context_event')
    expect(ctxEvent).toMatchObject({
      requestId: 'req-ctx',
      addonRequestId: 'addon-ctx',
      jobId: 'job-ctx',
      sessionId: 'sess-1',
      outcome: 'success',
    })
    expect(events.find((e) => e.event === 'hidden_debug')).toBeUndefined()
    expect(events.every((e) => e.event !== undefined && e.service === 'gateway')).toBe(true)
  })

  it('keeps single events within the 32768-byte JSON line budget', async () => {
    const root = tempDir()
    const logger = createLocalLogger({ service: 'host', dir: path.join(root, 'host') })
    expect(await logger.whenReady(5000)).toBe(true)
    const huge: Record<string, unknown> = {
      requestId: 'req-huge',
      token: 'Bearer ' + 's'.repeat(40000),
      payload: 'z'.repeat(80000),
      nested: { deep: Array.from({ length: 100 }, () => ({ text: 'q'.repeat(1000) })) },
    }
    logger.error('huge_event', huge)
    await logger.flush(5000)
    await logger.close(5000)
    const dir = path.join(root, 'host')
    const files = readdirSync(dir).map((f) => path.join(dir, f))
    for (const file of files) {
      for (const line of readFileSync(file, 'utf8').trimEnd().split('\n')) {
        expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(32768)
        const obj = JSON.parse(line) as Record<string, unknown>
        expect(obj).toMatchObject({ event: 'huge_event', service: 'host', requestId: 'req-huge' })
        expect(obj.log_payload_truncated).toBe(true)
        expect(Array.isArray(obj.truncatedFields)).toBe(true)
      }
    }
  })

  it('rotates with real pino-roll and keeps all lines valid JSON under soft size threshold', async () => {
    const root = tempDir()
    const dir = path.join(root, 'gateway')
    const logger = createLocalLogger({
      service: 'gateway',
      dir,
      maxBytes: 1800,
      keep: 2,
      level: 'info',
    })
    expect(await logger.whenReady(5000)).toBe(true)
    for (let i = 0; i < 80; i++) {
      logger.info('rotate_event', { i, data: 'x'.repeat(120) })
      await sleep(3)
    }
    expect(await logger.flush(5000)).toBe(true)
    await logger.close(5000)
    const files = readdirSync(dir).filter((f) => f.endsWith('.log'))
    expect(files.length).toBeGreaterThanOrEqual(2)
    expect(files.length).toBeLessThanOrEqual(3)
    let count = 0
    const seenIndexes = new Set<number>()
    for (const file of files) {
      const events = readJsonl([path.join(dir, file)])
      count += events.length
      for (const e of events) {
        expect(e.event).toBe('rotate_event')
        seenIndexes.add(Number(e.i))
      }
    }
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThan(80)
    expect(seenIndexes.has(79)).toBe(true)
  })

  it('degrades visibly when directory cannot be opened and writes synchronous emergency without throwing', async () => {
    const root = tempDir()
    const blocked = path.join(root, 'not-a-dir')
    writeFileSync(blocked, 'file')
    const emergencyDir = path.join(root, 'bootstrap')
    const logger = createLocalLogger({
      service: 'host',
      dir: blocked,
      emergency: { dir: emergencyDir, file: 'host-emergency.log' },
    })
    expect(await logger.whenReady(1500)).toBe(false)
    expect(() => logger.error('startup_failed', { reason: 'blocked' })).not.toThrow()
    expect(() => logger.info('still_alive')).not.toThrow()
    expect(await logger.flush(1000)).toBe(false)
    await logger.close(1000)
    const status = logger.status()
    expect(status.ready).toBe(false)
    expect(status.degraded).toBe(true)
    expect(status.lastError).toBeTruthy()
    const emergency = path.join(emergencyDir, 'host-emergency.log')
    expect(existsSync(emergency)).toBe(true)
    expect(readFileSync(emergency, 'utf8')).toContain('startup_failed')
  })

  it('writes events before ready to emergency, masks raw service separation and child fields', async () => {
    const root = tempDir()
    const dir = path.join(root, 'gateway')
    const emergency = path.join(root, 'bootstrap')
    const logger = createLocalLogger({
      service: 'gateway',
      dir,
      emergency: { dir: emergency, file: 'gateway-emergency.log' },
    })
    logger.warn('early_event', { reason: 'before_ready' })
    const child = logger.child({ jobId: 'job-child', password: 'secret-child' })
    expect(await logger.whenReady(5000)).toBe(true)
    child.info('child_event', { ok: true })
    await logger.flush(5000)
    await logger.close(5000)
    const emergencyFile = path.join(emergency, 'gateway-emergency.log')
    expect(existsSync(emergencyFile)).toBe(true)
    expect(readFileSync(emergencyFile, 'utf8')).toContain('early_event')
    const dirFiles = readdirSync(dir).map((f) => path.join(dir, f))
    const events = readJsonl(dirFiles)
    const childEvent = events.find((e) => e.event === 'child_event')
    expect(childEvent).toMatchObject({ jobId: 'job-child', ok: true })
    expect(JSON.stringify(events)).not.toContain('secret-child')
    expect(events.some((e) => e.event === 'early_event')).toBe(false)
  })

  it('flush/close are idempotent and do not hang', async () => {
    const root = tempDir()
    const logger = createLocalLogger({ service: 'gateway', dir: path.join(root, 'gw') })
    expect(await logger.whenReady(5000)).toBe(true)
    logger.info('once')
    await logger.close(5000)
    await logger.close(5000)
    expect(await logger.flush(500)).toBe(true)
    logger.info('late')
    expect(() => logger.error('late')).not.toThrow()
  })
})
