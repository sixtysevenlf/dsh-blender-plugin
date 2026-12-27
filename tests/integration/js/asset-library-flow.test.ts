import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startBackend, type Backend } from '../../helpers/backend'
import { selectionMessageText } from '../../../src/surfaces/core/selection.js'
import { selectionChipTitle } from '../../../src/tui/selection.js'

// Asset library v1 cross-source/gate/selection integration.
// Runs against the real built Gateway (no Blender executable required for the
// local help path, session gates, selection store and draft text).

let backend: Backend

beforeAll(async () => {
  backend = await startBackend()
})
afterAll(async () => {
  await backend.stop()
})

const caller = {
  'x-dsh-host-id': 'host-asset-it',
  'x-dsh-session-id': 'dsh-asset-it',
  'x-dsh-agent-id': 'agent-asset',
  'x-dsh-agent-role': 'main',
}

const SIX_OPS = [
  'asset_get',
  'asset_help',
  'asset_import',
  'asset_list',
  'asset_save',
  'asset_selftest',
]

const DSH_REF = {
  source: 'dsh',
  library: 'D:/dsh-assets',
  id_type: 'OBJECT',
  name: 'Chair',
}
const ESSENTIALS_REF = {
  source: 'essentials',
  library: null,
  id_type: 'NODETREE',
  name: 'Smooth by Angle',
}

function assetPayload(assets: unknown[], extra: Record<string, unknown> = {}) {
  return {
    v: 1,
    source: 'blender-addon',
    sent_at: 1710000000000,
    selection: {
      kind: 'asset',
      count: assets.length,
      names: assets.map((a) => (a as { name?: string }).name || ''),
      assets,
    },
    scene: { name: 'Scene', file: '' },
    activity: { state: 'idle', human_active: true, agent_active: false },
    ...extra,
  }
}

describe('asset library cross-source flow', () => {
  it('serves static asset_help without a GUI session and lists six projected ops', async () => {
    const res = await backend.post('/plan', { op: 'asset_help', args: {} }, caller)
    expect(res.status).toBe(200)
    expect(res.json.ok).toBe(true)
    expect(res.json.op).toBe('asset_help')
    expect(res.json.result.ok).toBe(true)
    expect(res.json.result.op).toBe('asset_help')
    expect(Object.keys(res.json.result.ops || {}).sort()).toEqual(SIX_OPS)
  })

  it('keeps current_file list/get behind the session-read gate even for dry_run', async () => {
    const calls = [
      ['asset_list', { source: 'current_file', dry_run: true }],
      [
        'asset_get',
        {
          ref: { source: 'current_file', library: null, id_type: 'OBJECT', name: 'Cube' },
          dry_run: true,
        },
      ],
    ] as const
    for (const [op, args] of calls) {
      const res = await backend.post('/plan', { op, args }, caller)
      expect(res.status, op).toBe(409)
      expect(res.json.ok, op).toBe(false)
      expect(String(res.json.code || res.json.error), op).toMatch(
        /^session_(required|unavailable)$/,
      )
    }
  })

  it('keeps asset_save/import/selftest behind the write/session gate', async () => {
    const calls = [
      ['asset_save', { object: 'Cube' }],
      ['asset_import', { ref: DSH_REF }],
      ['asset_selftest', {}],
    ] as const
    for (const [op, args] of calls) {
      const res = await backend.post('/plan', { op, args }, caller)
      expect(res.status, op).toBe(409)
      expect(res.json.ok, op).toBe(false)
    }
  })

  it('stores a valid kind=asset selection and derives count/names without pixels', async () => {
    const pushed = await backend.post('/host/selection', assetPayload([DSH_REF, ESSENTIALS_REF]))
    expect(pushed.status).toBe(200)
    expect(pushed.json.ok).toBe(true)
    const seq = pushed.json.seq
    expect(typeof seq).toBe('number')

    const latest = await backend.get('/host/selection/latest')
    expect(latest.status).toBe(200)
    expect(latest.json.unconsumed).toBe(true)
    expect(latest.json.selection.kind).toBe('asset')
    expect(latest.json.selection.count).toBe(2)
    expect(latest.json.selection.names).toEqual(['Chair', 'Smooth by Angle'])
    expect(latest.json.selection.assets).toEqual([DSH_REF, ESSENTIALS_REF])
    expect(JSON.stringify(latest.json.selection)).not.toContain('thumbnail')
    expect(JSON.stringify(latest.json.selection)).not.toContain('pixels')

    const consumed = await backend.post('/host/selection/consume', { seq, ok: true, how: 'asset' })
    expect(consumed.status).toBe(200)
    expect(consumed.json.ok).toBe(true)
    const after = await backend.get('/host/selection/latest')
    expect(after.json.unconsumed).toBe(false)
  })

  it('rejects malformed kind=asset selections with invalid_asset_selection and no seq advance', async () => {
    const before = await backend.get('/host/selection/latest')
    const refs = Array.from({ length: 21 }, (_, i) => ({
      ...DSH_REF,
      name: 'Chair' + i,
    }))
    const bad = [
      assetPayload([]),
      assetPayload(refs),
      assetPayload([{ ...DSH_REF, source: 'online' }]),
      assetPayload([{ ...DSH_REF, id_type: 'NOT_A_TYPE' }]),
      assetPayload([{ ...DSH_REF, library: 'relative/path' }]),
      assetPayload([DSH_REF], {
        selection: { kind: 'asset', count: 1, names: ['Chair'], assets: [DSH_REF], extra: true },
      }),
    ]
    for (const body of bad) {
      const res = await fetch(backend.base + '/host/selection', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(res.status).toBe(400)
      const json = (await res.json()) as { ok?: boolean; error?: string }
      expect(json.ok).toBe(false)
      expect(json.error).toBe('invalid_asset_selection')
    }
    const after = await backend.get('/host/selection/latest')
    expect(after.json.seq).toBe(before.json.seq)
  })

  it('drafts asset references with source labels and import hints shared by Web and TUI', () => {
    const payload = assetPayload([DSH_REF, ESSENTIALS_REF])
    const message = selectionMessageText(payload)
    expect(message).toBeTruthy()
    expect(message).toContain('Chair')
    expect(message).toContain('Smooth by Angle')
    expect(message).toContain('2')
    expect(message).toContain('DSH')
    expect(message).toContain('Essentials')
    expect(message).toContain('asset_import')
    expect(message).toContain('asset_get')

    const single = selectionMessageText(assetPayload([DSH_REF]))
    const user = selectionMessageText(
      assetPayload([{ source: 'user', library: '/tmp/user-lib', id_type: 'OBJECT', name: 'Lamp' }]),
    )
    const current = selectionMessageText(
      assetPayload([{ source: 'current_file', library: null, id_type: 'OBJECT', name: 'Live' }]),
    )
    expect(single).toBeTruthy()
    expect(user).toBeTruthy()
    expect(current).toBeTruthy()
    expect(new Set([single, user, current]).size).toBe(3)
    expect(user).toContain('用户库')
    expect(current).toContain('当前文件')

    expect(
      selectionChipTitle({ kind: 'asset', count: 1, names: ['Chair'], assets: [DSH_REF] }),
    ).toContain('资产')
    expect(
      selectionChipTitle({ kind: 'asset', count: 1, names: ['Chair'], assets: [DSH_REF] }),
    ).toContain('Chair')
    expect(
      selectionChipTitle({ kind: 'asset', count: 1, names: ['Chair'], assets: [DSH_REF] }),
    ).toContain('dsh')
    const two = selectionChipTitle({
      kind: 'asset',
      count: 2,
      names: ['Chair', 'Smooth by Angle'],
      assets: [DSH_REF, ESSENTIALS_REF],
    })
    expect(two).toContain('资产')
    expect(two).toContain('2')
  })
})
