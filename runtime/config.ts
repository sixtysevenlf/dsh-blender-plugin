/**
 * Compatibility façade for the config loader.
 *
 * The config values are resolved once at import for existing consumers; the
 * pure modules in runtime/config/ own the logic. a later slice removes this file and the
 * entry passes the loaded config explicitly.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getHome } from './home.js'
import { resolvePkgRoot } from './config/defaults.js'
import {
  loadConfig,
  parseDnnEnvLock,
  configLayerFiles as loadConfigLayerFiles,
  configSource as sourceOf,
  describeConfig as describeLoadedConfig,
  loadConfigLayers as loadLayers,
  mergeConfigLayers as mergeLayers,
  pluginSettingsFromEnv as pluginFromEnv,
} from './config/load.js'
import {
  homeLayout as probeHomeLayout,
  legacyWorkDirs as probeLegacyWorkDirs,
  wslPathShared,
} from './config/probe.js'
import {
  DISTRO,
  IS_MAC,
  IS_WIN,
  blenderPath as platformBlenderPath,
  blenderUsesWindowsPaths,
  detectWsl,
  isWsl,
  winToWsl,
  wslToWin,
} from './config/platform.js'
import type { Config, ConfigLayer, ConfigWarning, DnnEnvLock } from './config/types.js'
export type { PathShare } from './config/types.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const PKG_ROOT = resolvePkgRoot(HERE)
export { DISTRO, IS_MAC, IS_WIN, blenderUsesWindowsPaths, detectWsl, winToWsl, wslToWin }
export type { ConfigLayer, DnnEnvLock }

export const IS_WSL = isWsl()

const LOADED = loadConfig({
  env: process.env,
  home: getHome(),
  pkgRoot: PKG_ROOT,
  readFile: (file) => fs.readFileSync(file, 'utf8'),
})
export const CFG: Config = LOADED.config
export const FILE_CONFIG: Record<string, unknown> = LOADED.fileConfig
export const CONFIG_WARNINGS: ConfigWarning[] = LOADED.warnings

export function configLayerFiles(env: NodeJS.ProcessEnv = process.env) {
  return loadConfigLayerFiles({ env, home: getHome(), pkgRoot: PKG_ROOT })
}

export function loadConfigLayers(env: NodeJS.ProcessEnv = process.env): ConfigLayer[] {
  return loadLayers({
    env,
    home: getHome(),
    pkgRoot: PKG_ROOT,
    readFile: (file) => fs.readFileSync(file, 'utf8'),
  })
}

export function mergeConfigLayers(layers: ConfigLayer[]) {
  return mergeLayers(layers)
}

export { parseDnnEnvLock }

export const pluginSettingsFromEnv = pluginFromEnv

export function homeLayout() {
  return probeHomeLayout(getHome(), CONFIG_WARNINGS)
}

export function configSource(key: string): string {
  return sourceOf(CFG, key)
}

export { wslPathShared }

export function legacyWorkDirs(): string[] {
  return probeLegacyWorkDirs()
}

export function blenderPath(
  p: unknown,
  blenderExe: unknown = CFG.blenderExe,
  wsl: boolean = IS_WSL,
): string {
  return platformBlenderPath(p, blenderExe, wsl)
}

export function describeConfig(over: { httpPort?: number | string } = {}) {
  return describeLoadedConfig(CFG, over, process.env)
}
