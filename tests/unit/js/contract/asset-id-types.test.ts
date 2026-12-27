import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ASSET_ID_TYPES,
  ASSET_ID_TYPE_COLLECTIONS,
} from '../../../../runtime/core/plan/asset/id-types.js'

function pythonCollections(): Array<[string, string]> {
  const source = fs.readFileSync(
    'blender/python/dsh_blender_runtime/workflow/asset/ref.py',
    'utf8',
  )
  const block = source.match(/ID_TYPE_COLLECTIONS[^=]*=\s*\{([\s\S]*?)\n\}/)
  expect(block, 'ID_TYPE_COLLECTIONS literal in ref.py').toBeTruthy()
  const entries: Array<[string, string]> = []
  const re = /^\s*"([A-Z0-9_]+)"\s*:\s*"([a-z0-9_]+)",\s*$/gm
  let match: RegExpExecArray | null
  while ((match = re.exec(block![1])) !== null) {
    entries.push([match[1], match[2]])
  }
  return entries
}

describe('asset ID type mirror contract', () => {
  it('matches Python ID_TYPE_COLLECTIONS entry-by-entry with 36 assetable entries', () => {
    const python = pythonCollections()
    expect(python).toHaveLength(36)
    expect(ASSET_ID_TYPES).toHaveLength(36)
    expect(Object.keys(ASSET_ID_TYPE_COLLECTIONS)).toHaveLength(36)
    const tsEntries = Object.entries(ASSET_ID_TYPE_COLLECTIONS)
    expect(tsEntries).toHaveLength(36)
    for (const [idType, collection] of python) {
      expect(
        (ASSET_ID_TYPE_COLLECTIONS as Record<string, string>)[idType],
        idType,
      ).toBe(collection)
    }
    expect(new Set(ASSET_ID_TYPES)).toEqual(new Set(python.map(([idType]) => idType)))
    expect(new Set(ASSET_ID_TYPES).size).toBe(36)
    expect(new Set(Object.keys(ASSET_ID_TYPE_COLLECTIONS))).toEqual(
      new Set(python.map(([idType]) => idType)),
    )
    expect(ASSET_ID_TYPE_COLLECTIONS.GREASEPENCIL).toBe('grease_pencils')
    expect(ASSET_ID_TYPE_COLLECTIONS.GREASEPENCIL_V3).toBe('grease_pencils')
    expect(ASSET_ID_TYPE_COLLECTIONS.CURVES).toBe('hair_curves')
    expect(ASSET_ID_TYPE_COLLECTIONS.NODETREE).toBe('node_groups')
    // Blender 4.2.23 real probe: non-linkable IDs cannot be marked as assets.
    for (const idType of ['KEY', 'LIBRARY', 'WINDOWMANAGER']) {
      expect(ASSET_ID_TYPES).not.toContain(idType)
      expect(ASSET_ID_TYPE_COLLECTIONS).not.toHaveProperty(idType)
    }
  })
})
