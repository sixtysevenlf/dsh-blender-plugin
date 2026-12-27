import { describe, expect, it } from 'vitest'
import {
  createSelectionStore,
  sanitizeSelectionPayload,
} from '../../../runtime/selectionstore.js'
import { ASSET_ID_TYPES } from '../../../runtime/core/plan/asset/id-types.js'

// D9 asset selection contract: kind=asset only accepts valid AssetRef entries
// (1..20, strict fields, deduped, count/names derived), while legacy
// objects/collection sanitisation keeps its truncation semantics.

interface AssetRefView {
  source: string
  library: string | null
  id_type: string
  name: string
  tags?: string[]
}
interface AssetSelectionView {
  kind: string
  count: number
  names: string[]
  truncated?: boolean
  objects?: unknown[]
  collections?: unknown[]
  active?: string | null
  mode?: string | null
  collection?: string | null
  assets?: AssetRefView[]
  sub?: unknown
  [key: string]: unknown
}

const ref = (overrides: Record<string, unknown> = {}): AssetRefView =>
  ({
    source: 'dsh',
    library: '/assets/dsh-library.blend',
    id_type: 'OBJECT',
    name: 'Chair',
    ...overrides,
  }) as unknown as AssetRefView

const payload = (assets: unknown, extra: Record<string, unknown> = {}) => ({
  source: 'blender-addon',
  sent_at: 1710000000000,
  selection: {
    kind: 'asset',
    count: 999,
    names: ['ignored-by-host'],
    assets,
    objects: [{ name: 'StaleObject', type: 'MESH' }],
    collections: [{ name: 'StaleCollection', count: 9 }],
    ...extra,
  },
  scene: { name: 'Scene', file: '/tmp/current.blend' },
  activity: { state: 'idle', human_active: true, agent_active: false },
})

const selectionOf = (sanitized: unknown): AssetSelectionView =>
  (sanitized as { selection: AssetSelectionView }).selection

describe('asset selection sanitising', () => {
  it('accepts 1 and 20 refs and derives kind/count/names while clearing legacy arrays', () => {
    for (const count of [1, 20]) {
      const refs = Array.from({ length: count }, (_v, i) =>
        ref({ name: `Asset${String(i)}`, id_type: 'OBJECT' }),
      )
      const store = createSelectionStore(() => 1000)
      const result = store.put(payload(refs))
      expect(result).toMatchObject({ ok: true, seq: 1 })
      const snap = store.snapshot()
      const selection = selectionOf(snap)
      expect(selection.kind).toBe('asset')
      expect(selection.count).toBe(count)
      expect(selection.names).toEqual(refs.map((r) => r.name))
      expect(selection.assets).toEqual(refs)
      expect(selection.objects).toEqual([])
      expect(selection.collections).toEqual([])
      expect(selection.sub).toBeNull()
      expect(selection).not.toHaveProperty('sourceVersion')
      expect(selection).not.toHaveProperty('thumbnail')
      expect(selection).not.toHaveProperty('pixels')
      expect(selection.assets!.every((a) => !('sourceVersion' in a))).toBe(true)
    }

    const out = sanitizeSelectionPayload(payload([ref()]))
    expect(out).toMatchObject({
      v: 1,
      source: 'blender-addon',
      sent_at: 1710000000000,
      scene: { name: 'Scene', file: '/tmp/current.blend' },
      activity: { state: 'idle', human_active: true, agent_active: false },
    })
    const sel = selectionOf(out)
    expect(sel.kind).toBe('asset')
    expect(sel.count).toBe(1)
    expect(sel.names).toEqual(['Chair'])
    expect(sel.assets).toEqual([ref()])
  })

  it('accepts all four sources and Windows-drive / POSIX / UNC absolute dsh-or-user libraries', () => {
    const refs = [
      ref({ source: 'dsh', name: 'DshAsset', library: 'C:\\Users\\me\\assets\\dsh.blend' }),
      ref({ source: 'user', name: 'UserPosix', library: '/home/me/user-assets.blend' }),
      ref({ source: 'user', name: 'UserDriveSlash', library: 'D:/user/assets.blend' }),
      ref({ source: 'essentials', name: 'Essential', library: null, id_type: 'MATERIAL' }),
      ref({
        source: 'current_file',
        name: 'Live',
        library: '\\\\fileserver\\share\\live.blend',
        id_type: 'COLLECTION',
      }),
      ref({ source: 'current_file', name: 'Unsaved', library: null, id_type: 'SCENE' }),
    ]
    const store = createSelectionStore()
    expect(store.put(payload(refs))).toMatchObject({ ok: true, seq: 1 })
    const selection = selectionOf(store.snapshot())
    expect(selection.kind).toBe('asset')
    expect(selection.count).toBe(refs.length)
    expect(selection.assets).toEqual(refs)
  })

  it('accepts every one of the 36 assetable host asset ID types and rejects non-assetable ones', () => {
    expect(ASSET_ID_TYPES).toHaveLength(36)
    const store = createSelectionStore()
    for (const idType of ASSET_ID_TYPES) {
      const one = ref({ name: `Type_${idType}`, id_type: idType })
      expect(store.put(payload([one])), idType).toMatchObject({ ok: true })
      expect(selectionOf(store.snapshot()).assets).toEqual([one])
    }
    for (const idType of ['KEY', 'LIBRARY', 'WINDOWMANAGER']) {
      const rejected = ref({ name: `Rejected_${idType}`, id_type: idType })
      expect(store.put(payload([rejected])), idType).toMatchObject({
        ok: false,
        error: 'invalid_asset_selection',
      })
    }
  })

  it('enforces name non-empty <=200 and validates optional tags (array, <=20, item<=100, dedup)', () => {
    const store = createSelectionStore()
    const okName = ref({ name: 'x'.repeat(200) })
    expect(store.put(payload([okName]))).toMatchObject({ ok: true })
    expect(selectionOf(store.snapshot()).names).toEqual([okName.name])

    const tags = Array.from({ length: 20 }, (_v, i) => `tag${String(i)}`)
    expect(store.put(payload([ref({ tags })]) )).toMatchObject({ ok: true })
    expect(selectionOf(store.snapshot()).assets![0].tags).toEqual(tags)

    const deduped = store.put(payload([ref({ tags: ['wood', 'chair', 'wood'] })]))
    expect(deduped).toMatchObject({ ok: true })
    expect(selectionOf(store.snapshot()).assets![0].tags).toEqual(['wood', 'chair'])

    expect(store.put(payload([ref({ tags: ['x'.repeat(100)] })]) )).toMatchObject({ ok: true })

    const invalidRefs: unknown[] = [
      ref({ name: '' }),
      ref({ name: 'x'.repeat(201) }),
      ref({ name: 42 }),
      ref({ tags: 'not-an-array' }),
      ref({ tags: ['x'.repeat(101)] }),
      ref({ tags: [...tags, 'one-too-many'] }),
      ref({ tags: [1] }),
      ref({ tags: null }),
    ]
    for (const bad of invalidRefs) {
      const seqBefore = store.currentSeq()
      expect(store.put(payload([bad]))).toEqual({
        ok: false,
        error: 'invalid_asset_selection',
      })
      expect(store.currentSeq()).toBe(seqBefore)
    }
  })

  it('enforces library null or <=500 and absolute non-empty paths for dsh/user', () => {
    const store = createSelectionStore()
    const longAbs = '/' + 'x'.repeat(499)
    expect(store.put(payload([ref({ library: longAbs })]) )).toMatchObject({ ok: true })

    const invalidRefs = [
      ref({ source: 'dsh', library: null }),
      ref({ source: 'user', library: '' }),
      ref({ source: 'dsh', library: 'relative/assets.blend' }),
      ref({ source: 'user', library: 'C:relative.blend' }),
      ref({ source: 'dsh', library: 123 }),
      ref({ source: 'essentials', library: 'x'.repeat(501) }),
      ref({ source: 'current_file', library: 'x'.repeat(501) }),
    ]
    for (const bad of invalidRefs) {
      expect(store.put(payload([bad]))).toEqual({
        ok: false,
        error: 'invalid_asset_selection',
      })
    }
  })

  it('deduplicates refs in selection order and ignores client count/names', () => {
    const a = ref({ name: 'A', library: '/assets/a.blend' })
    const b = ref({ name: 'B', library: '/assets/b.blend' })
    const store = createSelectionStore()
    expect(store.put(payload([a, b, { ...a }]))).toMatchObject({ ok: true })
    const selection = selectionOf(store.snapshot())
    expect(selection.assets).toEqual([a, b])
    expect(selection.count).toBe(2)
    expect(selection.names).toEqual(['A', 'B'])
    expect(selection.objects).toEqual([])
    expect(selection.collections).toEqual([])
  })

  it('rejects empty, >20, unknown source/id_type, non-plain items and forbidden extra fields wholesale', () => {
    const store = createSelectionStore()
    expect(store.put(payload([]))).toEqual({ ok: false, error: 'invalid_asset_selection' })
    expect(
      store.put(payload(Array.from({ length: 21 }, (_v, i) => ref({ name: `A${String(i)}` })))),
    ).toEqual({ ok: false, error: 'invalid_asset_selection' })
    const twentyOneDuplicates = Array.from({ length: 21 }, () => ref())
    expect(store.put(payload(twentyOneDuplicates))).toEqual({
      ok: false,
      error: 'invalid_asset_selection',
    })

    const invalid: unknown[] = [
      ref({ source: 'scene' }),
      ref({ id_type: 'object' }),
      ref({ id_type: 'NOT_A_TYPE' }),
      ref({ sourceVersion: '1', thumbnail: 'x', pixels: [1, 2, 3] }),
      { ...ref(), extra: 1 },
      null,
      [ref()],
      'not-an-object',
      { source: 'dsh', library: '/x.blend', id_type: 'OBJECT' },
    ]
    for (const bad of invalid) {
      expect(store.put(payload([bad]))).toEqual({
        ok: false,
        error: 'invalid_asset_selection',
      })
      expect(store.currentSeq()).toBe(0)
      expect(store.snapshot().selection).toBeNull()
    }

    expect(store.put(payload(ref() as unknown as unknown[]))).toEqual({
      ok: false,
      error: 'invalid_asset_selection',
    })
    expect(store.put(payload({ assets: [] }))).toEqual({
      ok: false,
      error: 'invalid_asset_selection',
    })
    expect(store.put(payload([ref()], { extra: true }))).toEqual({
      ok: false,
      error: 'invalid_asset_selection',
    })
  })

  it('does not regress legacy objects/collection sanitising, truncation or empty selection', () => {
    const store = createSelectionStore()
    const objectsPayload = {
      source: 'blender-addon',
      selection: {
        kind: 'objects',
        count: 9,
        names: ['Cube'],
        objects: [{ name: 'Cube', type: 'MESH' }],
      },
    }
    expect(store.put(objectsPayload)).toMatchObject({ ok: true, seq: 1 })
    const objectsSelection = selectionOf(store.snapshot())
    expect(objectsSelection.kind).toBe('objects')
    expect(objectsSelection.truncated).toBe(true)
    expect(objectsSelection.assets).toBeUndefined()
    expect(objectsSelection.objects).toEqual([{ name: 'Cube', type: 'MESH' }])

    expect(
      store.put({
        selection: { kind: 'collection', collection: 'COL', count: 2, names: ['A', 'B'] },
      }),
    ).toMatchObject({ ok: true, seq: 2 })
    const collectionSelection = selectionOf(store.snapshot())
    expect(collectionSelection.kind).toBe('collection')
    expect(collectionSelection.collection).toBe('COL')
    expect(collectionSelection.assets).toBeUndefined()

    const empty = selectionOf(sanitizeSelectionPayload(null))
    expect(empty.kind).toBe('objects')
    expect(empty.count).toBe(0)
    expect(empty.names).toEqual([])
  })
})
