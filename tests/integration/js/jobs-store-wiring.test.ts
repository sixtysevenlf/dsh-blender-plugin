/**
 * JobStore wiring: one store per App, selected by DSH_JOBS_STORE. Both modes
 * must still answer /job start/status while the route migration is in flight.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildGatewayApp } from '../../../runtime/gateway/build.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { ensureHomeLayout } from '../../../runtime/home.js'
import type { App } from '../../../runtime/app.js'

const HOME_DIR = vi.hoisted(() => {
  const raw = String(process.env.TEMP || process.env.TMPDIR || '/tmp')
  const base = raw.endsWith('/') || raw.endsWith(String.fromCharCode(92)) ? raw.slice(0, -1) : raw
  const dir = base + '/dsh-jobs-wiring-' + String(process.pid)
  process.env.DSH_BLENDER_HOME = dir
  return dir
})

beforeAll(() => {
  fs.rmSync(HOME_DIR, { recursive: true, force: true })
  fs.mkdirSync(HOME_DIR, { recursive: true })
})

const apps: App[] = []

afterEach(() => {
  delete process.env.DSH_JOBS_STORE
  for (const app of apps.splice(0)) app.close()
  vi.useRealTimers()
})

function makeApp(): App {
  const app = buildGatewayApp({
    runtime: createRuntimeEnv(),
    host: '127.0.0.1',
    homeLayout: ensureHomeLayout(),
    port: 0,
    heartbeatMs: 60000,
  })
  apps.push(app)
  return app
}

const headers = {
  'content-type': 'application/json',
  'x-dsh-host-id': 'host-wiring',
  'x-dsh-session-id': 'dsh-wiring',
  'x-dsh-agent-id': 'agent-main',
  'x-dsh-agent-role': 'main',
}

async function post(port: number, body: Record<string, unknown>): Promise<any> {
  const res = await fetch('http://127.0.0.1:' + port + '/job', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
  return res.json()
}

describe('jobs store wiring', () => {
  it('gives each App its own store instance under the next flag', () => {
    process.env.DSH_JOBS_STORE = 'next'
    const first = makeApp()
    const second = makeApp()
    expect(first.jobQueue).not.toBe(second.jobQueue)
    const a = (first.jobQueue as unknown as { store: unknown }).store
    const b = (second.jobQueue as unknown as { store: unknown }).store
    expect(a).toBeTruthy()
    expect(b).toBeTruthy()
    expect(a).not.toBe(b)
  })

  it('serves start/status under both flags', async () => {
    for (const mode of ['legacy', 'next'] as const) {
      process.env.DSH_JOBS_STORE = mode
      const app = makeApp()
      const started = await app.start()
      expect(started.ok).toBe(true)
      const submit = await post(started.port, {
        surface: 'queue',
        op: 'start',
        kind: 'headless',
        script: 'print(1)',
      })
      expect(submit.ok).toBe(true)
      expect(submit.job.id).toMatch(/^job-/)
      const status = await post(started.port, {
        surface: 'queue',
        op: 'status',
        id: submit.job.id,
      })
      expect(status.ok).toBe(true)
      expect(status.job.id).toBe(submit.job.id)
    }
  })
})
