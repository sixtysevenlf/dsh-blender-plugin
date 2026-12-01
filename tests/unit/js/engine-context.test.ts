/**
 * 6.1: the engine constructor takes an explicit context. A missing App
 * supervisor or vision owner must fail construction instead of building a
 * second copy behind the caller's back.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProcessSupervisor } from '../../../runtime/capabilities/process-supervisor.js'
import { createEngineContext } from '../../../runtime/core/engine/context.js'
import type { VisionService } from '../../../runtime/vision/service.js'

const addon = { send: async () => ({}) } as never

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-engine-context-'))
}

describe('createEngineContext', () => {
  it('requires the App supervisor', () => {
    expect(() =>
      createEngineContext({ addonClient: addon, vision: {} as VisionService }),
    ).toThrow(/ProcessSupervisor/)
  })

  it('requires the App vision owner', () => {
    const supervisor = createProcessSupervisor({ homeDir: tempHome(), preflight: false })
    expect(() => createEngineContext({ addonClient: addon, supervisor })).toThrow(
      /VisionService/,
    )
  })

  it('keeps the injected supervisor and vision instance', () => {
    const supervisor = createProcessSupervisor({ homeDir: tempHome(), preflight: false })
    const vision = { op: async () => ({}) } as unknown as VisionService
    const ctx = createEngineContext({ addonClient: addon, supervisor, vision })
    expect(ctx.supervisor).toBe(supervisor)
    expect(ctx.vision).toBe(vision)
  })
})
