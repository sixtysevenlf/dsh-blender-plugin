import { describe, expect, it } from 'vitest'
import { catalogErrors, expectedFamilyOps } from '../../../../scripts/gen/catalog.mjs'

type Family = {
  f: string
  prefix: string
  requires_session: boolean
  write_scope: 'exclusive' | 'none'
  when: string
  not: string
  sk: string
  key: string
  opOrder: string[]
  hostOps?: Record<string, string>
  aliases?: Record<string, string>
}

const family: Family = {
  f: 'demo',
  prefix: 'demo_',
  requires_session: false,
  write_scope: 'none',
  when: '',
  not: '',
  sk: '',
  key: '',
  opOrder: ['api_op', 'dispatch_op', 'host_op', 'alias_op'],
  hostOps: { host_op: 'host-side reason' },
  aliases: { alias_op: 'api_op' },
}

const ops = {
  version: 1,
  ops: [
    { family: 'demo', op: 'api_op', full_name: 'demo_api_op', kind: 'api', catalog: true },
    {
      family: 'demo',
      op: 'dispatch_op',
      full_name: 'demo_dispatch_op',
      kind: 'dispatch',
      catalog: true,
    },
  ],
}

const config = { version: 1, families: [family] }

describe('catalog op source (synthetic)', () => {
  it('derives membership from ops rows, hostOps and aliases, not opOrder', () => {
    expect(expectedFamilyOps(family, ops)).toEqual(['api_op', 'dispatch_op', 'host_op', 'alias_op'])
    expect(catalogErrors(config, ops)).toEqual([])
  })

  it('does not let opOrder add a member without a declaration', () => {
    const changed = { ...family, opOrder: [...family.opOrder, 'ghost'] }
    expect(catalogErrors({ version: 1, families: [changed] }, ops)).toContain(
      'families[0]: opOrder has no source for ghost',
    )
  })

  it('fails when a declared Python op is omitted from opOrder', () => {
    const changed = { ...family, opOrder: ['api_op', 'host_op', 'alias_op'] }
    expect(catalogErrors({ version: 1, families: [changed] }, ops)).toContain(
      'families[0]: opOrder is missing dispatch_op',
    )
  })

  it('fails when a host operation has no reason', () => {
    const changed = { ...family, hostOps: { host_op: '' } }
    expect(catalogErrors({ version: 1, families: [changed] }, ops)).toContain(
      'families[0]: invalid hostOps entry host_op',
    )
  })

  it('fails when an alias target is missing', () => {
    const changed = { ...family, aliases: { alias_op: 'missing' } }
    expect(catalogErrors({ version: 1, families: [changed] }, ops)).toContain(
      'families[0]: alias alias_op targets missing op missing',
    )
  })
})
