/** Pure defaults and the package-root resolver used by the config loader. */
import fs from 'node:fs'
import path from 'node:path'
import { VIRTUAL_GUI_DEFAULT_MAX } from '../display/limits.js'

export const DEFAULT_ADDON_HOST = '127.0.0.1'
export const DEFAULT_LAUNCH_AGENT_URL = 'http://127.0.0.1:9878'
export const DEFAULT_LEASE_TTL_MS = 600000
export const DEFAULT_WORKER_PORT = 9879
export const DEFAULT_VIRTUAL_GUI_MAX = VIRTUAL_GUI_DEFAULT_MAX

/**
 * Package root — source and build layouts both must find package.json:
 * - source: <pkg>/runtime/config/load.ts -> parent of HERE is the package root
 * - build:  <pkg>/lib/runtime/config.js -> two levels up (lib/ in between)
 */
export function resolvePkgRoot(here: string): string {
  if (fs.existsSync(path.join(here, 'package.json'))) return here
  const parent = path.join(here, '..')
  if (fs.existsSync(path.join(parent, 'package.json'))) return parent
  return path.resolve(here, '..', '..')
}

/** Python package root; missing is a hard error (the wheel build would be broken too). */
export function resolvePyRoot(pkgRoot: string): string {
  const pyRoot = path.join(pkgRoot, 'blender', 'python')
  if (!fs.existsSync(pyRoot)) {
    throw new Error('blender/python 不存在：' + pyRoot)
  }
  return pyRoot
}
