// Blender persistent kernel startup script
import { ENV_SETTINGS, PY_ROOT, WIN_TMP } from '../../paths.js'
import { CFG, IS_WSL } from '../../config.js'
import { kernelBootstrap } from '../../kernel/python-source.js'

/**
 * Kernel injection script.
 *
 * The Python side has one loading path: the package root (`<plugin>/blender/python`)
 * is on `sys.path`, and `K.api("<domain>.<module>")` imports the module named in
 * `blender/python/dsh_blender_runtime/modules.json` and reads its module-level `API`.
 */
export const KERNEL_BOOTSTRAP = kernelBootstrap({
  winTmp: WIN_TMP,
  pyRoot: PY_ROOT,
  envSettings: ENV_SETTINGS,
  blenderExe: CFG.blenderExe,
  isWsl: IS_WSL,
})
