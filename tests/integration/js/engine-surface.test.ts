/**
 * Baseline characterization: engine surface shape with a fake addon.
 *
 * This pins the public surface, the `/status` and `/doctor` views, and the
 * catalog plan call before the explicit EngineContext refactor. It must keep
 * passing unchanged after `assemble.ts` drops the `E` bag.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engine-surface-'))
process.env.DSH_BLENDER_HOME = home

let engine: any

beforeAll(async () => {
  const { createEngine } = await import('../../../runtime/engine.js')
  const { createProcessSupervisor } = await import(
    '../../../runtime/capabilities/process-supervisor.js'
  )
  const fakeAddon = {
    send: async () => {
      throw new Error('no addon in engine-surface characterization')
    },
    close: () => {},
    instances: [],
  }
  const supervisor = createProcessSupervisor({
    homeDir: path.join(home, 'supervisor'),
    preflight: false,
  })
  const vision = {
    statusReport: async () => ({}),
    ensureInstalled: async () => ({}),
    op: async () => ({}),
  }
  engine = createEngine(
    { addonClient: fakeAddon as never },
    { supervisor, vision: vision as never },
  )
})

afterAll(async () => {
  try {
    await engine?.stop()
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

describe('engine surface characterization', () => {
  it('keeps the frozen surface keys', () => {
    expect(Object.keys(engine)).toHaveLength(32)
    expect(engine.addon).toBeTruthy()
    expect(engine.vision).toBeTruthy()
    expect(Object.keys(engine.worker).sort()).toEqual([
      'exec',
      'list',
      'reset',
      'restart',
      'see',
      'snapshot',
      'start',
      'state',
      'status',
      'stop',
      'watch',
    ])
  })

  it('/status keeps the jobs/runs/ledger view', async () => {
    const status = await engine.status()
    expect(status).toMatchObject({
      region: null,
      virtualGui: expect.any(Object),
      readiness: expect.any(Object),
      plugin: { version: expect.any(String) },
      runs: [],
      jobs: [],
    })
    expect(typeof status.addonError).toBe('string')
    expect(status.ledger).toMatchObject({
      path: expect.any(String),
      recent: expect.any(Array),
      writable: expect.any(Boolean),
    })
    expect(status.session).toMatch(/^plugin-pid-\d+$/)
  })

  it('/doctor reports an unconnected addon without throwing', async () => {
    const doctor = await engine.doctor()
    expect(doctor.ok).toBe(false)
    expect(doctor.addon).toMatchObject({
      kind: expect.any(String),
      summary: expect.any(String),
    })
    expect(doctor.readiness).toMatchObject({
      gateway: { live: true },
      addon: { connected: false, ready_instances: 0 },
      bpy: { ok: false },
      ready: false,
    })
    expect(doctor.metrics).toMatchObject({ calls: expect.any(Number) })
  })

  it('a catalog plan call keeps its shape', async () => {
    const catalog = await engine.plan('catalog', {})
    expect(catalog).toMatchObject({
      ok: true,
      families: expect.any(Array),
      ops_count: 239,
      provenance: expect.any(Object),
    })
    expect(catalog.families).toHaveLength(36)
  })
})
