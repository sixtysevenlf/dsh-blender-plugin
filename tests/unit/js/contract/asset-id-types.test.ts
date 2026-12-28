import { describe, expect, it } from 'vitest'
import {
  ASSET_ID_TYPES,
  ASSET_ID_TYPE_COLLECTIONS,
} from '../../../../runtime/core/plan/asset/id-types.js'

// Frozen expected mapping shared with the Python unit test in
// tests/unit/python/test_asset_ref.py (which asserts ID_TYPE_COLLECTIONS equals this map).
// Contract tests must not read .py source text; both sides are pinned to the same table.
const EXPECTED_ID_TYPE_COLLECTIONS = {
  ACTION: 'actions',
  ARMATURE: 'armatures',
  BRUSH: 'brushes',
  CACHEFILE: 'cache_files',
  CAMERA: 'cameras',
  COLLECTION: 'collections',
  CURVE: 'curves',
  CURVES: 'hair_curves',
  FONT: 'fonts',
  GREASEPENCIL: 'grease_pencils',
  GREASEPENCIL_V3: 'grease_pencils',
  IMAGE: 'images',
  LATTICE: 'lattices',
  LIGHT: 'lights',
  LIGHT_PROBE: 'lightprobes',
  LINESTYLE: 'linestyles',
  MASK: 'masks',
  MATERIAL: 'materials',
  MESH: 'meshes',
  META: 'metaballs',
  MOVIECLIP: 'movieclips',
  NODETREE: 'node_groups',
  OBJECT: 'objects',
  PAINTCURVE: 'paint_curves',
  PALETTE: 'palettes',
  PARTICLE: 'particles',
  POINTCLOUD: 'pointclouds',
  SCENE: 'scenes',
  SCREEN: 'screens',
  SOUND: 'sounds',
  SPEAKER: 'speakers',
  TEXT: 'texts',
  TEXTURE: 'textures',
  VOLUME: 'volumes',
  WORKSPACE: 'workspaces',
  WORLD: 'worlds',
} as const

describe('asset ID type mirror contract', () => {
  it('matches the frozen 36-entry assetable ID type map shared with ref.py', () => {
    expect(ASSET_ID_TYPE_COLLECTIONS).toEqual(EXPECTED_ID_TYPE_COLLECTIONS)
    expect(Object.keys(ASSET_ID_TYPE_COLLECTIONS)).toEqual(
      Object.keys(EXPECTED_ID_TYPE_COLLECTIONS),
    )
    expect(ASSET_ID_TYPES).toEqual(Object.keys(EXPECTED_ID_TYPE_COLLECTIONS))
    expect(ASSET_ID_TYPES).toHaveLength(36)
    expect(new Set(ASSET_ID_TYPES).size).toBe(36)
    expect(ASSET_ID_TYPE_COLLECTIONS.GREASEPENCIL).toBe('grease_pencils')
    expect(ASSET_ID_TYPE_COLLECTIONS.GREASEPENCIL_V3).toBe('grease_pencils')
    expect(ASSET_ID_TYPE_COLLECTIONS.CURVES).toBe('hair_curves')
    expect(ASSET_ID_TYPE_COLLECTIONS.NODETREE).toBe('node_groups')
    for (const idType of ['KEY', 'LIBRARY', 'WINDOWMANAGER']) {
      expect(ASSET_ID_TYPES).not.toContain(idType)
      expect(ASSET_ID_TYPE_COLLECTIONS).not.toHaveProperty(idType)
    }
  })
})
