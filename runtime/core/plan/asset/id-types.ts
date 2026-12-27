// Asset ID type -> bpy.data collection mirror of workflow/asset/ref.py (36 entries).
// Keep in sync with ID_TYPE_COLLECTIONS; contract test asserts both sides match.
export const ASSET_ID_TYPE_COLLECTIONS = {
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

export type AssetIdType = keyof typeof ASSET_ID_TYPE_COLLECTIONS

export const ASSET_ID_TYPES = Object.keys(ASSET_ID_TYPE_COLLECTIONS) as AssetIdType[]
