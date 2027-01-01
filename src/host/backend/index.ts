/** host/backend 公共入口：端口解析、暂停开关与子进程 helper 的再导出。 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HERE } from '../../constants.js'
import { resolveDnnHome } from '../../features/dnn/home.js'
import { asRecord } from '../../contracts/dynamic.js'

export { killBackendByCmd } from './process-scan.js'

export type PortSource =
  'env' | 'env_alias' | 'plugin' | 'config_file' | 'profile_config' | 'package_default' | 'default'

export interface EffectivePortResolution {
  port: number
  source: PortSource
  locked: boolean
  /** File layer that supplied a file-based port, or null for env/plugin/default. */
  file: string | null
}

export interface ResolveEffectivePortOptions {
  env?: NodeJS.ProcessEnv
  explicitPort?: unknown
  home?: string
  pkgRoot?: string
  homedir?: string
  readFile?: (file: string) => string
}

const DEFAULT_GATEWAY_PORT = 29877

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parsePortValue(value: unknown): number | null {
  let n: number
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) n = Number(value.trim())
  else return null
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null
}

function parseExplicitPluginPort(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
    ? value
    : null
}

function readFilePort(file: string, readFile: (file: string) => string): number | null {
  try {
    const parsed = asRecord(JSON.parse(readFile(file).replace(/^\uFEFF/, '')))
    if (Object.prototype.hasOwnProperty.call(parsed, 'gatewayPort')) {
      return parsePortValue(parsed.gatewayPort)
    }
    if (Object.prototype.hasOwnProperty.call(parsed, 'httpPort')) {
      return parsePortValue(parsed.httpPort)
    }
  } catch {
    /* missing or invalid JSON: this layer contributes no port */
  }
  return null
}

/**
 * Effective Gateway port priority (port priority):
 *   DSH_BLENDER_GATEWAY_PORT > DSH_BLENDER_HTTP_PORT > explicit plugin port >
 *   DSH_BLENDER_CONFIG > current profile home config > package config > default.
 * Old user/shared configs are never read here.
 */
export function resolveEffectivePort(
  options: ResolveEffectivePortOptions = {},
): EffectivePortResolution {
  const env = options.env || process.env
  const homedir = options.homedir || os.homedir()
  const readFile = options.readFile || ((file: string) => readFileSync(file, 'utf8'))

  const envGateway = parsePortValue(clean(env.DSH_BLENDER_GATEWAY_PORT))
  if (envGateway !== null) {
    return { port: envGateway, source: 'env', locked: true, file: null }
  }
  const envAlias = parsePortValue(clean(env.DSH_BLENDER_HTTP_PORT))
  if (envAlias !== null) {
    return { port: envAlias, source: 'env_alias', locked: true, file: null }
  }
  if (Object.prototype.hasOwnProperty.call(options, 'explicitPort')) {
    const pluginPort = parseExplicitPluginPort(options.explicitPort)
    if (pluginPort !== null) {
      return { port: pluginPort, source: 'plugin', locked: true, file: null }
    }
  }

  const explicitFile = clean(env.DSH_BLENDER_CONFIG)
  if (explicitFile) {
    const value = readFilePort(path.resolve(explicitFile), readFile)
    if (value !== null) {
      return {
        port: value,
        source: 'config_file',
        locked: true,
        file: path.resolve(explicitFile),
      }
    }
  }

  const resolution = resolveDnnHome(env, homedir)
  if (resolution.source === 'profile') {
    const profileHome = options.home || resolution.home
    const profileConfig = path.join(path.resolve(profileHome), 'dsh-blender.config.json')
    const value = readFilePort(profileConfig, readFile)
    if (value !== null) {
      return { port: value, source: 'profile_config', locked: false, file: profileConfig }
    }
  }

  const packageConfig = options.pkgRoot
    ? path.join(path.resolve(options.pkgRoot), 'dsh-blender.config.json')
    : path.join(HERE, '..', 'dsh-blender.config.json')
  const packagePort = readFilePort(packageConfig, readFile)
  if (packagePort !== null) {
    return { port: packagePort, source: 'package_default', locked: false, file: packageConfig }
  }

  return { port: DEFAULT_GATEWAY_PORT, source: 'default', locked: false, file: null }
}

/** Backward-compatible numeric helper; uses the same single resolver. */
export function resolveHttpPort(options: ResolveEffectivePortOptions = {}): number {
  return resolveEffectivePort(options).port
}

/** 用户用 op=stop 显式停过 → 看护不再自动拉起（op=start 解除） */
let paused = false

/** 用户用 op=stop 显式停过 → 看护不再自动拉起（op=start 解除）。跨模块经访问器读写，保持 live 状态只有一份。 */
export function isPaused(): boolean {
  return paused
}
export function setPaused(v: boolean): void {
  paused = v
}
