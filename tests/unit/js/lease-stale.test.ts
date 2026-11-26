import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { LeaseStore, holderAlive } from '../../../runtime/http/lease-store.js'
import { createHttpState } from '../../../runtime/http/state.js'

const ME = 'plugin-pid-' + String(process.pid)

async function deadPid(): Promise<number> {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
    const pid = child.pid as number
    child.on('exit', () => setTimeout(() => resolve(pid), 150))
  })
}

function make(): LeaseStore {
  return new LeaseStore(600000, createHttpState().stats)
}

describe('stale write lease reclaim', () => {
  it('proves a dead holder dead, a live holder alive and an unknown scheme unknowable', async () => {
    const pid = await deadPid()
    expect(holderAlive('plugin-pid-' + String(pid))).toBe(false)
    expect(holderAlive(ME)).toBe(true)
    expect(holderAlive('orca-model-session')).toBeNull()
    expect(holderAlive('')).toBeNull()
  })

  it('reclaims a lease whose holder process no longer exists', async () => {
    const store = make()
    const dead = 'plugin-pid-' + String(await deadPid())
    expect('granted' in store.acquire(dead, 60000, true)).toBe(true)
    expect(store.view()).toMatchObject({ active: true, holderAlive: false })
    expect(store.releaseStale('probe')).toBe(dead)
    expect(store.view().active).toBe(false)
  })

  it('lets the next live writer in through the gate after the reclaim', async () => {
    const store = make()
    const dead = 'plugin-pid-' + String(await deadPid())
    store.acquire(dead, 60000, true)
    const before = store.view().staleReclaimed
    expect(store.gate(null, null, { holder: ME })).toBeNull()
    expect(store.view()).toMatchObject({ active: true, holder: ME, holderAlive: true })
    expect(store.view().staleReclaimed).toBe(before + 1)
  })

  it('keeps blocking a live holder without force', () => {
    const store = make()
    const other = 'plugin-pid-' + String(process.ppid || 1)
    expect('granted' in store.acquire(other, 60000)).toBe(true)
    const denied = store.gate(null, null, { holder: ME })
    expect(denied).toMatchObject({ ok: false, error: 'leased' })
    expect(denied && String(denied.hint)).toContain('force')
  })

  it('stays conservative for non-conventional holder names', () => {
    const store = make()
    store.acquire('orca-model-session', 60000, true)
    expect(store.view().holderAlive).toBeNull()
    expect(store.gate(null, null, { holder: ME })).toMatchObject({ ok: false, error: 'leased' })
  })

  it('releases stale leases only when the holder is provably dead', () => {
    const store = make()
    store.acquire(ME, 60000)
    expect(store.releaseStale('probe')).toBeNull()
    expect(store.view()).toMatchObject({ active: true, holder: ME })
  })
})
