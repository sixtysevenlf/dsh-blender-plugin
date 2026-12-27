import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLAN_CATALOG } from '../../../../runtime/catalog/data.generated.js'
import { expectedFamilyOps, catalogErrors, mergedOps } from '../../../../scripts/gen/catalog.mjs'

const ROOT = path.resolve(__dirname, '../../../..')
const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts/source/catalog.json'), 'utf8'))
const opsDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts/derived/ops.json'), 'utf8'))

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

const generated = new Map(PLAN_CATALOG.map((family) => [family.f, family]))
const sourceFamilies = source.families as Family[]

function synthetic(overrides: Partial<Family> = {}): Family {
  return {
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
    ...overrides,
  }
}

function syntheticOps() {
  return {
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
}

describe('real catalog and ops.json parity', () => {
  it('keeps 37 families and 246 catalog ops', () => {
    expect(sourceFamilies).toHaveLength(37)
    expect(PLAN_CATALOG).toHaveLength(37)
    expect(PLAN_CATALOG.flatMap((family) => family.ops)).toHaveLength(246)
    expect(catalogErrors(source, opsDoc)).toEqual([])
  })

  it('derives every generated op from ops.json, hostOps or an alias', () => {
    for (const family of sourceFamilies) {
      const expected = expectedFamilyOps(family, opsDoc)
      const actual = generated.get(family.f)?.ops ?? []
      expect(new Set(actual), family.f).toEqual(new Set(expected))
      expect(actual, family.f).toEqual(family.opOrder)
    }
    expect(
      sourceFamilies.reduce((sum, family) => sum + expectedFamilyOps(family, opsDoc).length, 0),
    ).toBe(246)
    expect(sourceFamilies.map((family: any) => family.f)).toContain('asset')
    const assetRows = opsDoc.ops.filter((row: { family?: string }) => row.family === 'asset')
    expect(assetRows.map((row: { op: string }) => row.op).sort()).toEqual([
      'get',
      'import',
      'list',
      'save',
      'selftest',
    ])
    expect(assetRows.find((row: { op: string }) => row.op === 'import')).toMatchObject({
      family: 'asset',
      op: 'import',
      full_name: 'asset_import',
      address: 'workflow.asset',
      target: 'import_asset',
      kind: 'api',
      catalog: true,
    })
    expect(
      opsDoc.ops.some(
        (row: { op?: string; full_name?: string }) =>
          row.op === 'import_asset' || row.full_name === 'asset_import_asset',
      ),
    ).toBe(false)
  })

  it('keeps (address, op) unique and render_help singular', () => {
    const apiRows = opsDoc.ops.filter((row: { kind?: string }) => row.kind === 'api')
    expect(apiRows).toHaveLength(340)
    expect(apiRows.filter((row: { catalog?: boolean }) => row.catalog === false)).toHaveLength(131)
    const keys = opsDoc.ops.map(
      (row: { address: string; op: string }) => row.address + '|' + row.op,
    )
    expect(new Set(keys).size).toBe(keys.length)
    const help = opsDoc.ops.filter(
      (row: { family: string; op: string; kind: string; full_name: string }) =>
        row.family === 'render' && row.op === 'help',
    )
    expect(help).toHaveLength(1)
    expect(help[0].kind).toBe('api')
    expect(help[0].full_name).toBe('render_help')
    expect(
      opsDoc.ops.some(
        (row: { family: string; op: string }) => row.family === 'qc_render' && row.op === 'help',
      ),
    ).toBe(false)
  })

  it('keeps host-only ops out of ops.json and every host op has a reason', () => {
    const keys = new Set(
      opsDoc.ops.map((row: { family: string; op: string }) => row.family + '.' + row.op),
    )
    for (const family of sourceFamilies) {
      for (const op of Object.keys(family.hostOps ?? {})) {
        expect(keys.has(family.f + '.' + op), family.f + '.' + op).toBe(false)
        expect(family.hostOps![op].trim(), family.f + '.' + op).not.toBe('')
      }
    }
    expect(keys.has('render.status')).toBe(false)
  })

  it('resolves every alias to an existing Python declaration', () => {
    const names = new Set(
      opsDoc.ops.flatMap((row: { op: string; full_name: string }) => [row.op, row.full_name]),
    )
    for (const family of sourceFamilies) {
      for (const [alias, target] of Object.entries(family.aliases ?? {})) {
        expect(names.has(target), family.f + '.' + alias + ' -> ' + target).toBe(true)
      }
    }
    expect(sourceFamilies.find((family) => family.f === 'render')?.aliases?.status).toBe(
      'render_status',
    )
    expect(sourceFamilies.find((family) => family.f === 'qc_render')?.aliases?.help).toBe(
      'render_help',
    )
  })

  it('treats opOrder as ordering only', () => {
    const family = synthetic()
    const reordered = { ...family, opOrder: ['host_op', 'alias_op', 'dispatch_op', 'api_op'] }
    expect(catalogErrors({ version: 1, families: [reordered] }, syntheticOps())).toEqual([])
    expect(mergedOps(reordered, syntheticOps())).toEqual(reordered.opOrder)
  })

  it('compares the animation metadata against the source catalog', () => {
    const animation = sourceFamilies.find((family) => family.f === 'animation')!
    const row = generated.get('animation')!
    for (const key of ['when', 'not', 'sk', 'key'] as const) expect(row[key]).toBe(animation[key])
    expect(row.requires_session).toBe(animation.requires_session)
  })
})

describe('catalog parity rejects drift', () => {
  it('fails when a Python op disappears', () => {
    const family = synthetic()
    const ops = syntheticOps()
    ops.ops = ops.ops.filter((row) => row.op !== 'api_op')
    expect(catalogErrors({ version: 1, families: [family] }, ops)).toContain(
      'families[0]: opOrder has no source for api_op',
    )
  })

  it('sees a new dispatch op when it is declared', () => {
    const family = synthetic({
      opOrder: ['api_op', 'dispatch_op', 'host_op', 'alias_op', 'new_op'],
    })
    const ops = syntheticOps()
    ops.ops.push({
      family: 'demo',
      op: 'new_op',
      full_name: 'demo_new_op',
      kind: 'dispatch',
      catalog: true,
    })
    expect(expectedFamilyOps(family, ops)).toContain('new_op')
    expect(catalogErrors({ version: 1, families: [family] }, ops)).toEqual([])
  })

  it('fails when a hostOp has no reason', () => {
    const family = synthetic({ hostOps: { host_op: ' ' } })
    expect(catalogErrors({ version: 1, families: [family] }, syntheticOps())).toContain(
      'families[0]: invalid hostOps entry host_op',
    )
  })

  it('fails when an alias points at a missing op', () => {
    const family = synthetic({ aliases: { alias_op: 'missing_op' } })
    expect(catalogErrors({ version: 1, families: [family] }, syntheticOps())).toContain(
      'families[0]: alias alias_op targets missing op missing_op',
    )
  })

  it('fails when opOrder has no source or omits a source', () => {
    const extra = synthetic({ opOrder: ['api_op', 'dispatch_op', 'host_op', 'alias_op', 'ghost'] })
    expect(catalogErrors({ version: 1, families: [extra] }, syntheticOps())).toContain(
      'families[0]: opOrder has no source for ghost',
    )
    const missing = synthetic({ opOrder: ['api_op', 'host_op', 'alias_op'] })
    expect(catalogErrors({ version: 1, families: [missing] }, syntheticOps())).toContain(
      'families[0]: opOrder is missing dispatch_op',
    )
  })
})
