import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll } from 'vitest'
import { resetHomeCache } from '../../runtime/home.js'

/**
 * Give one test file its own persistent home for the whole run.
 *
 * `getHome()` resolves once per process, so integration files that build a
 * Gateway or persist job state share the real `~/.dsh/dsh-blender` queue when
 * the environment is untouched. This creates a unique temporary
 * `DSH_BLENDER_HOME` when the file is loaded, applies it before the first test,
 * and restores the previous environment afterwards. Call it at module top level
 * so the hooks are registered before any `getHome()` call or Gateway is built.
 */
export function useIsolatedHome(prefix: string): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const previous = process.env.DSH_BLENDER_HOME
  const previousShared = process.env.DSH_BLENDER_SHARED_HOME

  beforeAll(() => {
    process.env.DSH_BLENDER_HOME = home
    process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 'shared')
    resetHomeCache()
  })

  afterAll(() => {
    if (previous === undefined) delete process.env.DSH_BLENDER_HOME
    else process.env.DSH_BLENDER_HOME = previous
    if (previousShared === undefined) delete process.env.DSH_BLENDER_SHARED_HOME
    else process.env.DSH_BLENDER_SHARED_HOME = previousShared
    resetHomeCache()
    fs.rmSync(home, { recursive: true, force: true })
  })

  return home
}
