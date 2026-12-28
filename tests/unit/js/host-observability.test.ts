import { afterEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createHostLogger,
  createHostObservability,
  hostLogPaths,
} from '../../../src/host/observability/index.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-host-obs-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()!
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort on Windows
    }
  }
})

function jsonl(dir: string): Record<string, unknown>[] {
  if (!existsSync(dir)) return []
  const out: Record<string, unknown>[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.log')) continue
    for (const line of readFileSync(path.join(dir, name), 'utf8').trimEnd().split('\n')) {
      if (line) out.push(JSON.parse(line) as Record<string, unknown>)
    }
  }
  return out
}

describe('Host observability composition', () => {
  it('writes Host logs to profile home logs/host and flushes on close', async () => {
    const home = tempDir()
    const paths = hostLogPaths(home)
    expect(paths).toEqual({
      hostDir: path.join(home, 'logs', 'host'),
      bootstrapDir: path.join(home, 'logs', 'bootstrap'),
      emergencyFile: path.join(home, 'logs', 'bootstrap', 'host-emergency.log'),
      bootstrapCaptureFile: path.join(home, 'logs', 'bootstrap', 'gateway-bootstrap.log'),
    })
    const obs = createHostObservability({ home })
    expect(obs.paths).toEqual(paths)
    expect(await obs.whenReady()).toBe(true)
    obs.logger.info('host_started', { port: 12345, profile: 'p' })
    obs.logger.warn('host_probe_issue', { reason: 'test' })
    expect(await obs.logger.flush(3000)).toBe(true)
    await obs.close()
    const events = jsonl(paths.hostDir)
    expect(events.find((e) => e.event === 'host_started')).toMatchObject({
      level: 'info',
      event: 'host_started',
      service: 'host',
      port: 12345,
    })
    expect(events.find((e) => e.event === 'host_probe_issue')).toMatchObject({
      level: 'warn',
      service: 'host',
    })
    expect(obs.logger.status()).toMatchObject({ ready: true, degraded: false, dir: paths.hostDir })
    expect(existsSync(path.join(home, 'logs', 'bootstrap', 'gateway-emergency.log'))).toBe(false)
  })

  it('uses synchronous host-emergency.log when the Host writer cannot open', async () => {
    const home = tempDir()
    const paths = hostLogPaths(home)
    mkdirSync(path.dirname(paths.hostDir), { recursive: true })
    writeFileSync(paths.hostDir, 'blocked by a file')
    const obs = createHostObservability({ home, readyTimeoutMs: 1200 })
    expect(await obs.whenReady()).toBe(false)
    expect(() => obs.logger.error('host_emergency_probe', { reason: 'blocked' })).not.toThrow()
    expect(() => obs.logger.info('host_still_alive')).not.toThrow()
    await obs.close()
    expect(obs.logger.status()).toMatchObject({ ready: false, degraded: true })
    expect(obs.logger.status().lastError).toBeTruthy()
    expect(existsSync(paths.emergencyFile)).toBe(true)
    const emergency = readFileSync(paths.emergencyFile, 'utf8')
    expect(emergency).toContain('host_emergency_probe')
    expect(emergency).toContain('host_still_alive')
    expect(emergency).toContain('service=host')
    expect(emergency).toMatch(/pid=/)
    expect(existsSync(path.join(paths.bootstrapDir, 'gateway-emergency.log'))).toBe(false)
  })

  it('appends run separators and retains previous emergency history across logger instances', async () => {
    const home = tempDir()
    const paths = hostLogPaths(home)
    mkdirSync(path.dirname(paths.hostDir), { recursive: true })
    writeFileSync(paths.hostDir, 'blocked')
    const first = createHostLogger({ home, readyTimeoutMs: 200 })
    await first.whenReady(200)
    first.error('first_run_crash', { reason: 'boom1' })
    await first.close(300)
    writeFileSync(paths.hostDir, 'still blocked')
    const second = createHostLogger({ home, readyTimeoutMs: 200 })
    await second.whenReady(200)
    second.error('second_run_crash', { reason: 'boom2' })
    await second.close(300)
    const text = readFileSync(paths.emergencyFile, 'utf8')
    expect(text).toContain('first_run_crash')
    expect(text).toContain('second_run_crash')
    expect((text.match(/--- \[/g) || []).length).toBeGreaterThanOrEqual(2)
  })

  it('accepts an injected EventLogger for tests without creating files', async () => {
    const home = tempDir()
    const seen: string[] = []
    const fake = {
      debug: () => {},
      info: (event: string) => seen.push(event),
      warn: (event: string) => seen.push(event),
      error: (event: string) => seen.push(event),
      child: () => fake,
      whenReady: async () => true,
      flush: async () => true,
      close: async () => {},
      status: () => ({
        service: 'host',
        ready: true,
        degraded: false,
        dir: null,
        file: null,
        level: 'info' as const,
        maxBytes: 5000000,
        keep: 3,
        lastError: null,
      }),
    }
    const obs = createHostObservability({ home, logger: fake as never })
    obs.logger.info('host_started')
    await obs.close()
    expect(seen).toContain('host_started')
    expect(existsSync(path.join(home, 'logs'))).toBe(false)
  })
})
