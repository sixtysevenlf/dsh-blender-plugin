import { afterAll, describe, expect, it } from 'vitest'
import { createEngine } from '../../../runtime/engine.js'
import { createProcessSupervisor } from '../../../runtime/capabilities/process-supervisor.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fakeAddon = {
  send: async () => ({}),
  close: () => {},
  instances: [],
}
const supervisor = createProcessSupervisor({
  homeDir: mkdtempSync(join(tmpdir(), 'dsh-engine-surface-')),
  preflight: false,
})
const vision = {
  statusReport: async () => ({}),
  ensureInstalled: async () => ({}),
  op: async () => ({}),
} as any
const engine = createEngine({ addonClient: fakeAddon as any }, { supervisor, vision }) as any
afterAll(() => engine.stop())

describe('engine assembly', () => {
  it('exposes the frozen public surface', () => {
    expect(Object.keys(engine)).toHaveLength(33)
    expect(engine.addon).toBeTruthy()
    expect(engine.vision).toBeTruthy()
    expect(typeof engine.vision.statusReport).toBe('function')
    expect(typeof engine.vision.ensureInstalled).toBe('function')
    for (const k of [
      'plan',
      'txn',
      'preset',
      'launchBlender',
      'sceneEpoch',
      'renderFlag',
      'metrics',
      'protocol',
      'doctor',
      'status',
      'act',
      'cmd',
      'commands',
      'loopStart',
      'loopStop',
      'loopBoard',
      'loopExport',
      'loopHelp',
      'frameArea',
      'perf',
      'opt',
      'frame',
      'view',
      'hostSceneItems',
      'headless',
      'headlessJob',
      'start',
      'stop',
    ]) {
      expect(typeof engine[k], k).toBe('function')
    }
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

  it('serves catalog locally without an addon (36 families / 240 ops)', async () => {
    const c = await engine.plan('catalog', {})
    expect(c.ok).toBe(true)
    expect(c.families).toHaveLength(36)
    expect(c.ops_count).toBe(240)
    expect(c.provenance).toBeTruthy()
  })

  it('reports metrics and render flag shapes', async () => {
    const m = engine.metrics()
    for (const k of [
      'calls',
      'errors',
      'timeouts',
      'inflight',
      'views',
      'headlessRuns',
      'workerStarts',
      'workerExecs',
    ]) {
      expect(typeof m[k], k).toBe('number')
    }
    expect(typeof m.lastCmdAgeMs === 'number' || m.lastCmdAgeMs === null).toBe(true)
    const flag = engine.renderFlag()
    expect(flag).toMatchObject({ present: expect.any(Boolean), stale: expect.any(Boolean) })
  })
})
