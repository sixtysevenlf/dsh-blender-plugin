/** Shared web constants (kept out of data.ts so the slices can import them). */
export const DEFAULT_BACKEND = 'http://127.0.0.1:39877'
export const LS_BACKEND_KEY = 'dsh-blender-plugin:backend'
export const SELECTION_POLL_MS = 100
export { SELECTION_DRAFT_NAME_LIMIT, SUB_DRAFT_INDEX_LIMIT } from '../../core/selection.js'
export const PRESENCE_POLL_MS = 2000
export const VIRTUAL_GUI_COLOR = '#A855F7'
export const PRESENCE_PANEL_ID = 'blender-presence'
export const PRESENCE_TAB_KIND = 'blender-presence'
export const PLUGIN_CONFIG_ID = 'blender'
/** 已安装插件行配置 key：由 package.json 包名 `dsh-blender-plugin` 与 `cordis.patch.yml` 的行 id `dsh-blender-plugin` 组成。 */
export const PLUGIN_ROW_CONFIG_KEY = 'dsh-blender-plugin#dsh-blender-plugin'
