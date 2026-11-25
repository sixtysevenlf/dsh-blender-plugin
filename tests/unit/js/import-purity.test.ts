import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import childProcess from 'node:child_process'

const spies: Array<{ mockRestore: () => void }> = []

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
  vi.resetModules()
})

describe('config module import purity', () => {
  it('imports load.ts and platform.ts without filesystem or process I/O', async () => {
    for (const name of [
      'readFileSync',
      'existsSync',
      'mkdirSync',
      'writeFileSync',
      'unlinkSync',
      'readdirSync',
    ] as const) {
      spies.push(vi.spyOn(fs, name))
    }
    spies.push(vi.spyOn(childProcess, 'execFileSync'))
    spies.push(vi.spyOn(childProcess, 'spawnSync'))
    vi.resetModules()
    await import('../../../runtime/config/load.js')
    await import('../../../runtime/config/platform.js')
    await import('../../../runtime/paths/create.js')
    await import('../../../runtime/paths/manifest.js')
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })
})
