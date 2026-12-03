/** Shared shapes for the config loader, probe helpers and the generated façade. */
import type { HomeResolution, HomeUnwritable } from '../home.js'

export interface ConfigLayer {
  id: 'package' | 'legacy-home' | 'home' | 'file' | 'plugin' | string
  path: string | null
  label: string
  cfg: Record<string, unknown>
}

export interface MergedConfig {
  cfg: Record<string, unknown>
  /** Dot path (including nesting, such as features.dnn) -> label of the layer that supplied it. */
  sources: Record<string, string>
  layers: Array<{ id: string; path: string | null; label: string }>
  /** Highest layer that has a path (doctor's configFile summary). */
  from: string | null
}

export type ConfigWarning = string

export interface PathShare {
  shared: boolean | null
  why: string
  source?: string
  fstype?: string
  mount?: string
}

export interface DnnEnvLock {
  lock: 'on' | 'off' | null
  value: boolean | null
  /** Raw value when it is not one of the accepted spellings (null otherwise). */
  invalid: string | null
}

export interface WorkDirFallback {
  requested: string
  requestedFrom: string
  why: string
  used: string
  usedFrom: string
  errs: string[]
}

export interface WorkDirInfo {
  win: string
  wsl: string
  from: string
  writable: boolean
  fallback: WorkDirFallback | null
}

export interface ProbeResult {
  ok: true | false
  why?: string
}

export interface ConfigFeatures {
  virtualGui: string
  source: string
  virtualGuiMax: number
  virtualGuiMaxSource: string
  dnn: boolean
  dnnSource: string
  dnnLocked: boolean
  dnnWarning: { code: string; value: string } | null
}

export interface ConfigSource {
  configFile: string | null
  configLayers: Array<{ id: string; path: string | null; label: string }>
  configSources: Record<string, string>
  workDir: string
  blenderExe: string
  home: HomeResolution & {
    /** Lazy getter: reading the config must never create directories. */
    readonly layout: { ok: true } | { ok: false; error: HomeUnwritable }
  }
  warnings: ConfigWarning[]
}

export interface Config {
  addonHost: string
  addonPort: number
  httpPort: number
  gatewayPort: number
  launchAgentUrl: string
  holder: string
  leaseTtlMs: number
  workDirWin: string
  workDirWsl: string
  workDirFallback: WorkDirFallback | null
  workDirWritable: boolean
  blenderExe: string | null
  blenderUserConfig: string | null
  blenderUserScripts: string | null
  workerPort: number
  features: ConfigFeatures
  cache: { render: unknown }
  /** Merged file layer (package/home/explicit), for subsystems that read raw keys. */
  fileConfig: Record<string, unknown>
  source: ConfigSource
}

export interface LoadedConfig {
  config: Config
  warnings: ConfigWarning[]
  layers: MergedConfig['layers']
  fileConfig: Record<string, unknown>
}
