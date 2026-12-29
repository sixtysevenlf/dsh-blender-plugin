import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createTrajectory } from '../../../runtime/execution/trajectory/index.js'
import { runWithObservationContext } from '../../../shared/observability/context.js'
import type { EventLogger } from '../../../shared/observability/types.js'

const roots: string[] = []
afterEach(() => {
  while (roots.length) {
    try {
      fs.rmSync(roots.pop()!, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})
function fakeLogger() {
  const events: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
  const make = (): EventLogger => ({
    debug: (event, fields) => events.push({ level: 'debug', event, fields: fields || {} }),
    info: (event, fields) => events.push({ level: 'info', event, fields: fields || {} }),
    warn: (event, fields) => events.push({ level: 'warn', event, fields: fields || {} }),
    error: (event, fields) => events.push({ level: 'error', event, fields: fields || {} }),
    child: () => make(),
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({
      service: 'gateway',
      level: 'debug',
      ready: true,
      degraded: false,
      dir: null,
      file: null,
      maxBytes: 1024,
      keep: 1,
      lastError: null,
    }),
  })
  return { logger: make(), events }
}

function trajectoryFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('blender_rt-') && f.endsWith('.jsonl'))
    .map((f) => path.join(dir, f))
}
function lastRow(dir: string): any {
  const files = trajectoryFiles(dir)
  expect(files.length).toBeGreaterThan(0)
  const line = fs.readFileSync(files[0], 'utf8').trim().split('\n').at(-1)!
  return JSON.parse(line)
}

describe('trajectory observability', () => {
  it('redacts/bounds args and records request/caller/job/instance IDs', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-traj-obs-'))
    roots.push(root)
    const { logger } = fakeLogger()
    const traj = createTrajectory({ paths: { WIN_TMP: root }, logger, clock: () => 1234567890 })
    const wrapped = traj.withTrajectory({
      ping: async (_args: unknown) => ({ ok: true, jobId: 'job-tra-1', instanceId: 'inst-tra-1' }),
    }) as { ping: (a: unknown) => Promise<unknown> }
    const result = await runWithObservationContext(
      {
        requestId: 'req-tra-1',
        hostId: 'h-tra',
        sessionId: 's-tra',
        agentId: 'a-tra',
        callId: 'c-tra',
      },
      async () =>
        wrapped.ping({
          apiKey: 'sk-secret-123456',
          script: 'x'.repeat(1000),
          note: 'Bearer abcdef.ghijkl',
        }),
    )
    expect(result).toEqual({ ok: true, jobId: 'job-tra-1', instanceId: 'inst-tra-1' })
    const row = lastRow(traj.TRAJ_DIR)
    expect(row).toMatchObject({
      route: 'ping',
      ok: true,
      requestId: 'req-tra-1',
      jobId: 'job-tra-1',
      instanceId: 'inst-tra-1',
      hostId: 'h-tra',
      sessionId: 's-tra',
      agentId: 'a-tra',
      callId: 'c-tra',
    })
    expect(row.args_head).not.toContain('sk-secret-123456')
    expect(row.args_head).not.toContain('abcdef.ghijkl')
    expect(row.args_head).toContain('[REDACTED]')
    expect(row.args_head.length).toBeLessThanOrEqual(300)
    expect(row.args_truncated).toBe(true)
    expect(row.truncatedFields).toEqual(['args_head'])
    expect(traj.status.failures).toBe(0)
  })

  it('counts/logs write failures without changing tool success', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-traj-fail-'))
    roots.push(root)
    const notDir = path.join(root, 'blocked')
    fs.writeFileSync(notDir, 'file')
    const { logger, events } = fakeLogger()
    const traj = createTrajectory({ paths: { WIN_TMP: notDir }, logger, clock: () => 42 })
    const wrapped = traj.withTrajectory({
      ping: async () => ({ ok: true, jobId: 'job-fail-1' }),
    }) as { ping: () => Promise<unknown> }
    const result = await runWithObservationContext({ requestId: 'req-fail-1' }, async () =>
      wrapped.ping(),
    )
    expect(result).toEqual({ ok: true, jobId: 'job-fail-1' })
    expect(traj.status.failures).toBeGreaterThan(0)
    expect(traj.status.writeFailures).toBe(traj.status.failures)
    expect(traj.status.lastError).toBeTruthy()
    expect(traj.status.lastErrorAt).toBe(42)
    const ev = events.find((e) => e.event === 'trajectory_write_failed')
    expect(ev?.fields).toMatchObject({
      errorCode: 'trajectory_write_failed',
      route: 'ping',
      requestId: 'req-fail-1',
      at: 42,
    })
    expect(traj.getStatus().failures).toBe(traj.status.failures)
  })
})
