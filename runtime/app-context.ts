// Composition-root inputs for the Gateway: one config + one paths value,
// computed once per process. Engine and job code receive this object instead
// of reading module-level CFG/PATHS singletons.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config/load.js'
import { linuxDistroName } from './config/probe.js'
import { resolvePkgRoot, resolvePyRoot } from './config/defaults.js'
import { isWsl } from './config/platform.js'
import { getHome } from './home.js'
import { createPaths } from './paths/create.js'
import type { RuntimePaths } from './paths/create.js'
import { readPyManifest } from './paths/manifest.js'
import type { Config } from './config/types.js'

export interface RuntimeEnv {
  config: Config
  paths: RuntimePaths
}

export type { RuntimePaths }

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function createRuntimeEnv(): RuntimeEnv {
  const pkgRoot = resolvePkgRoot(HERE)
  const pyRoot = resolvePyRoot(pkgRoot)
  const home = getHome()
  const env = process.env
  const loaded = loadConfig({
    env,
    home,
    pkgRoot,
    readFile: (p) => fs.readFileSync(p, 'utf8'),
  })
  const manifest = readPyManifest(
    JSON.parse(fs.readFileSync(path.join(pyRoot, 'dsh_blender_runtime', 'modules.json'), 'utf8')),
  )
  const paths = createPaths({
    pkgRoot,
    pyRoot,
    config: loaded.config,
    env,
    isWsl: isWsl(),
    distro: linuxDistroName(),
    hasWindowsMount: fs.existsSync('/mnt/c'),
    manifest,
    exists: fs.existsSync,
  })
  return { config: loaded.config, paths }
}
