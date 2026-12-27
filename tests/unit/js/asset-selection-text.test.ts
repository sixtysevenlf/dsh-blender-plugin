import { describe, expect, it } from 'vitest'
import { selectionMessageText } from '../../../src/surfaces/core/selection.js'
import {
  selectionChipTitle,
  selectionMessageText as tuiSelectionMessageText,
} from '../../../src/tui/selection.js'
import { createSelection } from '../../../src/surfaces/web/data/selection.js'

// D9 shared draft text and TUI chip title for kind=asset selections.
// Web and TUI must consume the same shared selectionMessageText implementation;
// legacy objects/collection/sub text must stay byte-for-byte unchanged.

interface AssetRef {
  source: 'dsh' | 'user' | 'essentials' | 'current_file'
  library: string | null
  id_type: string
  name: string
}

function assetPayload(assets: AssetRef[], overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    source: 'blender-addon',
    sent_at: 1710000000000,
    selection: {
      kind: 'asset',
      count: assets.length,
      names: assets.map((asset) => asset.name),
      assets,
      ...overrides,
    },
    scene: { name: 'Scene', file: '/tmp/asset.blend' },
    activity: { state: 'idle', human_active: true, agent_active: false },
  }
}

const REFS: Record<AssetRef['source'], AssetRef> = {
  dsh: { source: 'dsh', library: 'D:/dsh-assets', id_type: 'OBJECT', name: 'Chair' },
  user: { source: 'user', library: '/tmp/user-lib', id_type: 'OBJECT', name: 'Lamp' },
  essentials: {
    source: 'essentials',
    library: null,
    id_type: 'NODETREE',
    name: 'Smooth by Angle',
  },
  current_file: { source: 'current_file', library: null, id_type: 'OBJECT', name: 'LiveCube' },
}

describe('shared asset selection draft text', () => {
  it('renders source labels, names, counts and import/get hints for all four sources', () => {
    const messages = (Object.keys(REFS) as AssetRef['source'][]).map((source) => {
      const message = selectionMessageText(assetPayload([REFS[source]]))
      expect(message, source).toBeTruthy()
      expect(message, source).toContain('资产')
      expect(message, source).toContain(REFS[source].name)
      expect(message, source).toContain('asset_import')
      expect(message, source).toContain('asset_get')
      return message
    })
    expect(new Set(messages).size).toBe(4)
    expect(messages[0]).toContain('DSH')
    expect(messages[1]).toContain('用户库')
    expect(messages[2]).toContain('Essentials')
    expect(messages[3]).toContain('当前文件')
  })

  it('shows both source labels and the count for multiple assets', () => {
    const message = selectionMessageText(assetPayload([REFS.dsh, REFS.essentials]))
    expect(message).toBeTruthy()
    expect(message).toContain('Chair')
    expect(message).toContain('Smooth by Angle')
    expect(message).toContain('2')
    expect(message).toContain('DSH')
    expect(message).toContain('Essentials')
    expect(message).toContain('asset_import')
    expect(message).toContain('asset_get')
  })

  it('returns null for an empty asset selection', () => {
    expect(selectionMessageText(assetPayload([]))).toBeNull()
    expect(selectionMessageText({ selection: { kind: 'asset', count: 0, names: [] } })).toBeNull()
  })

  it('Web, TUI and core share the exact same message implementation', () => {
    const web = createSelection()
    expect(tuiSelectionMessageText).toBe(selectionMessageText)
    for (const payload of [
      assetPayload([REFS.dsh]),
      assetPayload([REFS.dsh, REFS.essentials]),
      {
        selection: {
          kind: 'objects',
          count: 1,
          names: ['Cube'],
          active: 'Cube',
          mode: 'OBJECT',
        },
      },
      { selection: { kind: 'collection', collection: 'COL_Engine', count: 3, names: ['A', 'B'] } },
    ]) {
      expect(tuiSelectionMessageText(payload)).toBe(selectionMessageText(payload))
      expect(web.selectionMessageText(payload)).toBe(selectionMessageText(payload))
      expect(web.selectionMessageText(payload)).toBe(tuiSelectionMessageText(payload))
    }
  })

  it('does not call an empty asset selection "对象名" in the web draft failure reason', async () => {
    const web = createSelection()
    const result = await web.applySelectionToDraft(
      {
        sessionId: 'session-1',
        inputActions: {
          captureInsertion: () => ({ token: 1 }),
          insertText: () => true,
        },
      },
      assetPayload([]),
    )
    expect(result.ok).toBe(false)
    expect(result.reason).toBeTruthy()
    expect(result.reason).not.toContain('对象名')
  })
})

describe('TUI asset chip title', () => {
  it('shows name and raw source for a single asset', () => {
    for (const source of Object.keys(REFS) as AssetRef['source'][]) {
      const title = selectionChipTitle({
        kind: 'asset',
        count: 1,
        names: [REFS[source].name],
        assets: [REFS[source]],
      })
      expect(title).toContain('资产')
      expect(title).toContain(REFS[source].name)
      expect(title).toContain(source)
    }
    expect(
      selectionChipTitle({
        kind: 'asset',
        count: 1,
        names: ['Chair'],
        assets: [REFS.dsh],
      }),
    ).toBe('Blender 资产 · Chair（dsh）')
  })

  it('shows the count for multiple assets', () => {
    const title = selectionChipTitle({
      kind: 'asset',
      count: 2,
      names: ['Chair', 'Smooth by Angle'],
      assets: [REFS.dsh, REFS.essentials],
    })
    expect(title).toBe('Blender 资产 · 2 件')
  })
})

describe('legacy selection text remains unchanged', () => {
  it('keeps exact objects, collection and sub-selection text', () => {
    expect(
      selectionMessageText({
        selection: {
          kind: 'objects',
          count: 1,
          names: ['Cube'],
          active: 'Cube',
          mode: 'OBJECT',
        },
      }),
    ).toBe(
      'Blender 选中：Cube。活动对象：Cube。模式：OBJECT。用户说"这个/这些"时指它们；对象名在 bpy.data.objects 里可直接用。',
    )
    expect(
      selectionMessageText({
        selection: { kind: 'collection', collection: 'COL_Engine', count: 3, names: ['A', 'B'] },
      }),
    ).toBe(
      'Blender 集合：COL_Engine（3 件，前 2 件：A、B…）。集合成员用 bpy.data.collections[\'COL_Engine\'].objects 取；用户说"这个集合/这批"时指它。',
    )
    expect(
      selectionMessageText({
        selection: {
          kind: 'objects',
          count: 1,
          names: ['Cube'],
          sub: {
            type: 'MESH',
            object: 'Cube',
            mode: 'EDIT',
            counts: { vertices: 8 },
            indices: { vertices: [1, 2, 3] },
          },
        },
      }),
    ).toBe(
      'Blender 编辑模式（网格）「Cube」：已选 8 顶点 / 0 边 / 0 面。顶点索引：1,2,3。用 bpy / BMesh 精确修改这些元素；用户说"这些点/线/面"时指它们。',
    )
  })

  it('keeps exact legacy chip titles', () => {
    expect(selectionChipTitle({ kind: 'objects', count: 1, names: ['Cube'] })).toBe(
      'Blender 选中 · Cube',
    )
    expect(selectionChipTitle({ kind: 'objects', count: 3, names: [] })).toBe(
      'Blender 选中 · 3 件',
    )
    expect(
      selectionChipTitle({ kind: 'collection', collection: 'Engine', count: 57 }),
    ).toBe('Blender 集合 · Engine（57 件）')
    expect(
      selectionChipTitle({ kind: 'objects', sub: { type: 'MESH', object: 'Cube' } }),
    ).toBe('Blender 子元素 · Cube')
  })
})
