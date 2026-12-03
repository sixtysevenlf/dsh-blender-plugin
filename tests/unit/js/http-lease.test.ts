import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { LeaseStore, normalizeScope } from '../../../runtime/http/lease-store.js'
import { createHttpState } from '../../../runtime/http/state.js'
import { isReadOnly } from '../../../runtime/http/read-only.js'

function make(): LeaseStore {
  return new LeaseStore(600000, createHttpState().stats)
}

afterEach(() => {
  /* each test owns its store */
})

describe('lease store', () => {
  it('starts at the default TTL and accepts the composition-root TTL', () => {
    const store = make()
    store.configure(undefined)
    expect(store.rec.ttlMs).toBe(600000)
    store.configure(1234)
    expect(store.rec.ttlMs).toBe(1234)
    store.acquire('ttl-holder', null, false)
    expect(store.view().ttlMs).toBe(1234)
  })

  it('normalizes collection and prefix scopes', () => {
    expect(normalizeScope('collection:COL_Lights, prefix:LGT-')).toEqual([
      { kind: 'collection', value: 'COL_Lights' },
      { kind: 'prefix', value: 'LGT-' },
    ])
    expect(normalizeScope(['COL_Assets', 'LGT-*'])).toEqual([
      { kind: 'collection', value: 'COL_Assets' },
      { kind: 'prefix', value: 'LGT-' },
    ])
    expect(normalizeScope('   ')).toBeNull()
  })

  it('grants, denies another holder, and allows force takeover', () => {
    const store = make()
    const a = store.acquire('plugin-a', null, false)
    expect('granted' in a).toBe(true)
    expect(store.view().holder).toBe('plugin-a')

    const b = store.acquire('plugin-b', null, false)
    expect('denied' in b).toBe(true)
    expect('holder' in b && b.holder).toBe('plugin-a')

    expect('granted' in store.acquire('plugin-a', null, false)).toBe(true)
    expect(store.view().renewals).toBe(1)

    const forced = store.acquire('plugin-b', 5 * 60 * 1000, true)
    expect('granted' in forced).toBe(true)
    expect(store.view().holder).toBe('plugin-b')
    expect(store.view().ttlMs).toBe(5 * 60 * 1000)
  })

  it('returns 409 envelope from gate for a foreign holder', () => {
    const store = make()
    store.acquire('plugin-a', null, false)
    const gate = store.gate(null, null, { holder: 'plugin-b' })
    expect(gate).toMatchObject({ ok: false, error: 'leased', holder: 'plugin-a' })
    expect(gate?.holderScope).toBeNull()
    expect(store.gate(null, null, { holder: 'plugin-a' })).toBeNull()
  })

  it('reclaims the lease of a dead holder', () => {
    const store = make()
    const dead = spawnSync(process.execPath, ['-e', ''])
    expect(dead.pid).toBeGreaterThan(0)
    store.acquire('plugin-pid-' + String(dead.pid), null, false)
    expect(store.view().holderAlive).toBe(false)
    expect(store.releaseStale('unit test')).toBe('plugin-pid-' + String(dead.pid))
    expect(store.view().active).toBe(false)
  })

  it('keeps the read-only op table', () => {
    expect(isReadOnly('/plan', 'catalog')).toBe(true)
    expect(isReadOnly('/txn', 'list')).toBe(true)
    expect(isReadOnly('/job', 'collect')).toBe(true)
    expect(isReadOnly('/act', 'anything')).toBe(false)
    expect(isReadOnly('/loop', 'start')).toBe(false)
  })
})
