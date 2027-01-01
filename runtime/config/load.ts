/**
 * Config loading: layered files -> env -> probes -> defaults.
 *
 * `loadConfig` takes every ambient input as a parameter (env, home, pkgRoot,
 * readFile) and returns the resolved values plus their provenance. Importing
 * this module performs no I/O; calling loadConfig performs only what the
 * supplied dependencies allow.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isRecord, readString } from '../core/json.js'
import { errorMessage } from '../core/json.js'
import { homeProfileView, resolveHome } from '../home.js'
import { GATEWAY_DEFAULT_PORT } from '../transport/gateway-schema.generated.js'
import {
  detectBlenderExe,
  homeLayout,
  linuxDistroName,
  resolveWorkDir,
  wslPathShared,
} from './probe.js'
import {
  DEFAULT_ADDON_HOST,
  DEFAULT_LAUNCH_AGENT_URL,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_VIRTUAL_GUI_MAX,
  DEFAULT_WORKER_PORT,
} from './defaults.js'
import { DISTRO, IS_MAC, IS_WIN, isWsl } from './platform.js'
import type {
  Config,
  ConfigFeatures,
  WorkDirInfo,
  ConfigLayer,
  ConfigWarning,
  DnnEnvLock,
  LoadedConfig,
  MergedConfig,
} from './types.js'

export interface FileConfig {
  [key: string]: unknown
}

/** A missing file is a normal absent layer; a file that exists but cannot be used gets a warning. */
function readJson(
  readFile: (p: string) => string,
  p: string,
  warnings?: ConfigWarning[],
): Record<string, unknown> | null {
  let text: string
  try {
    text = readFile(p)
  } catch {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (isRecord(parsed)) return parsed
    warnings?.push('配置文件不是 JSON 对象，已忽略这一层：' + p)
  } catch (error) {
    warnings?.push(
      '配置文件不是合法 JSON，已忽略这一层：' + p + '：' + errorMessage(error).slice(0, 160),
    )
  }
  return null
}

export function configLayerFiles(options: {
  env: NodeJS.ProcessEnv
  home: string
  pkgRoot: string
}): {
  package: string
  home: string
  explicit: string | null
} {
  return {
    package: path.join(options.pkgRoot, 'dsh-blender.config.json'),
    home: path.join(options.home, 'dsh-blender.config.json'),
    explicit: (readString(options.env.DSH_BLENDER_CONFIG) || '').trim() || null,
  }
}

/**
 * Parse DSH_BLENDER_PLUGIN_CONFIG (the serialized DSH plugin settings).
 * Invalid JSON is a warning, not a crash: the plugin still starts.
 */
export function pluginSettingsFromEnv(raw: unknown): {
  cfg: Record<string, unknown> | null
  warning: string | null
} {
  const text = readString(raw)
  if (!text) return { cfg: null, warning: null }
  try {
    const parsed = JSON.parse(text)
    if (!isRecord(parsed)) {
      return { cfg: null, warning: 'DSH_BLENDER_PLUGIN_CONFIG 不是 JSON 对象，已忽略这一层' }
    }
    return { cfg: parsed, warning: null }
  } catch (error) {
    return {
      cfg: null,
      warning:
        'DSH_BLENDER_PLUGIN_CONFIG 不是合法 JSON，已忽略这一层：' +
        errorMessage(error).slice(0, 160),
    }
  }
}

function readLayer(
  readFile: (p: string) => string,
  id: string,
  file: string | null,
  warnings?: ConfigWarning[],
): ConfigLayer | null {
  if (!file) return null
  const resolved = path.resolve(file)
  const cfg = readJson(readFile, resolved, warnings)
  if (!cfg) return null
  return { id, path: resolved, label: id + ':' + resolved, cfg }
}

/** Low -> high. Missing layers stay absent; the same path counts once, at its highest layer. */
export function loadConfigLayers(options: {
  env: NodeJS.ProcessEnv
  home: string
  pkgRoot: string
  readFile: (p: string) => string
  warnings?: ConfigWarning[]
}): ConfigLayer[] {
  const files = configLayerFiles(options)
  const layers: ConfigLayer[] = []
  const seen = new Set<string>()
  const candidates: Array<[string, string | null]> = [
    ['package', files.package],
    ['home', files.home],
    ['file', files.explicit],
  ]
  for (const [id, file] of candidates) {
    if (!file) continue
    const resolved = path.resolve(file)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    const layer = readLayer(options.readFile, id, resolved, options.warnings)
    if (layer) layers.push(layer)
  }
  const plugin = pluginSettingsFromEnv(options.env.DSH_BLENDER_PLUGIN_CONFIG)
  if (plugin.warning) options.warnings?.push(plugin.warning)
  if (plugin.cfg) {
    layers.push({
      id: 'plugin',
      path: null,
      label: 'plugin:DSH_BLENDER_PLUGIN_CONFIG',
      cfg: plugin.cfg,
    })
  }
  return layers
}

/**
 * Deep merge (objects recurse, arrays and scalars replace) and record the
 * source of every leaf. Pure: tests feed synthetic layer lists directly.
 */
export function mergeConfigLayers(layers: ConfigLayer[]): MergedConfig {
  const cfg: Record<string, unknown> = {}
  const sources: Record<string, string> = {}
  const walk = (
    target: Record<string, unknown>,
    source: Record<string, unknown>,
    label: string,
    prefix: string,
  ): void => {
    for (const [key, value] of Object.entries(source)) {
      const dot = prefix ? prefix + '.' + key : key
      if (isRecord(value)) {
        const existing = target[key]
        const next = isRecord(existing) ? existing : {}
        target[key] = next
        walk(next, value, label, dot)
        continue
      }
      target[key] = value
      sources[dot] = label
    }
  }
  for (const layer of layers) walk(cfg, layer.cfg, layer.label, '')
  let from: string | null = null
  for (const layer of layers) if (layer.path) from = layer.path
  return {
    cfg,
    sources,
    layers: layers.map((layer) => ({ id: layer.id, path: layer.path, label: layer.label })),
    from,
  }
}

export function parseDnnEnvLock(raw: unknown): DnnEnvLock {
  const value = (readString(raw) || '').trim().toLowerCase()
  if (!value) return { lock: null, value: null, invalid: null }
  if (value === 'on' || value === 'true' || value === '1') {
    return { lock: 'on', value: true, invalid: null }
  }
  if (value === 'off' || value === 'false' || value === '0') {
    return { lock: 'off', value: false, invalid: null }
  }
  return { lock: null, value: null, invalid: value }
}

function num(v: unknown, d: number): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : d
}

function portValue(v: unknown): number | null {
  if (typeof v === 'number') {
    return Number.isInteger(v) && v >= 1 && v <= 65535 ? v : null
  }
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim())
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null
  }
  return null
}

function assembleConfig(input: {
  env: NodeJS.ProcessEnv
  fileCfg: Record<string, unknown>
  merged: MergedConfig
  warnings: ConfigWarning[]
  features: ConfigFeatures
  blender: { exe: string | null; from: string }
  work: WorkDirInfo
  resolution: ReturnType<typeof resolveHome>
  home: string
  portCfg: Record<string, unknown>
}): Config {
  const { env, fileCfg, merged, warnings, features, blender, work, resolution, home, portCfg } =
    input
  const envGatewayPort = portValue(env.DSH_BLENDER_GATEWAY_PORT)
  const envAliasPort = portValue(env.DSH_BLENDER_HTTP_PORT)
  const fileGatewayPort = portValue(portCfg.gatewayPort)
  const fileHttpPort = portValue(portCfg.httpPort)
  const effectiveGatewayPort =
    envGatewayPort ?? envAliasPort ?? fileGatewayPort ?? fileHttpPort ?? GATEWAY_DEFAULT_PORT
  const effectiveHttpPort =
    envGatewayPort ?? envAliasPort ?? fileHttpPort ?? fileGatewayPort ?? GATEWAY_DEFAULT_PORT
  return {
    addonHost:
      readString(env.DSH_BLENDER_ADDON_HOST) || readString(fileCfg.addonHost) || DEFAULT_ADDON_HOST,
    addonPort: num(env.DSH_BLENDER_ADDON_PORT || readString(fileCfg.addonPort), 9876),
    httpPort: effectiveHttpPort,
    gatewayPort: effectiveGatewayPort,
    launchAgentUrl: String(
      env.DSH_BLENDER_LAUNCH_AGENT_URL ||
        readString(fileCfg.launchAgentUrl) ||
        DEFAULT_LAUNCH_AGENT_URL,
    ).replace(/\/+$/, ''),
    holder:
      readString(env.DSH_BLENDER_HOLDER) ||
      readString(fileCfg.holder) ||
      'plugin-pid-' + String(process.pid),
    leaseTtlMs: num(
      env.DSH_BLENDER_LEASE_TTL_MS || readString(fileCfg.leaseTtlMs),
      DEFAULT_LEASE_TTL_MS,
    ),
    workDirWin: work.win,
    workDirWsl: work.wsl,
    workDirFallback: work.fallback || null,
    workDirWritable: work.writable !== false,
    blenderExe: blender.exe,
    blenderUserConfig:
      readString(env.DSH_BLENDER_USER_CONFIG) ||
      readString(env.BLENDER_USER_CONFIG) ||
      readString(fileCfg.blenderUserConfig) ||
      null,
    blenderUserScripts:
      readString(env.DSH_BLENDER_USER_SCRIPTS) ||
      readString(env.BLENDER_USER_SCRIPTS) ||
      readString(fileCfg.blenderUserScripts) ||
      null,
    workerPort: num(
      env.DSH_BLENDER_WORKER_PORT || readString(fileCfg.workerPort),
      DEFAULT_WORKER_PORT,
    ),
    features,
    cache: {
      render: isRecord(fileCfg.cache)
        ? (fileCfg.cache as Record<string, unknown>).render
        : undefined,
    },
    fileConfig: fileCfg,
    source: {
      configFile: merged.from,
      configLayers: merged.layers,
      configSources: merged.sources,
      workDir: work.from,
      blenderExe: blender.from,
      home: {
        ...resolution,
        home,
        /** Lazy getter: reading the config must never create directories. */
        get layout() {
          const created = homeLayout(home, warnings)
          return created.ok ? { ok: true as const } : { ok: false as const, error: created.error }
        },
      },
      warnings,
    },
  }
}

function resolveFeatures(
  env: NodeJS.ProcessEnv,
  fileCfg: Record<string, unknown>,
  warnings: ConfigWarning[],
  configSourceOf: (key: string) => string,
): ConfigFeatures {
  const featureVirtualGui = (() => {
    const value = readString(env.DSH_BLENDER_VIRTUAL_GUI)
    if (value) return { value, source: 'env:DSH_BLENDER_VIRTUAL_GUI' }
    const features = isRecord(fileCfg.features) ? fileCfg.features : null
    const file = features ? readString(features.virtualGui) : ''
    if (file) return { value: file, source: 'config:' + configSourceOf('features.virtualGui') }
    return { value: '', source: 'default' }
  })()

  const featureVirtualGuiMax = (() => {
    const value = readString(env.DSH_BLENDER_VIRTUAL_GUI_MAX)
    if (value) return { value, source: 'env:DSH_BLENDER_VIRTUAL_GUI_MAX' }
    const features = isRecord(fileCfg.features) ? fileCfg.features : null
    const file = features ? String(features.virtualGuiMax ?? '') : ''
    if (file) return { value: file, source: 'config:' + configSourceOf('features.virtualGuiMax') }
    return { value: '', source: 'default' }
  })()

  const featureDnn = (() => {
    const raw = readString(env.DSH_BLENDER_DNN)
    const locked = parseDnnEnvLock(raw)
    const warning = locked.invalid ? { code: 'dnn_env_invalid', value: locked.invalid } : null
    if (locked.lock !== null) {
      return {
        value: locked.value === true,
        source: 'env:DSH_BLENDER_DNN',
        locked: true,
        warning,
      }
    }
    if (locked.invalid) {
      warnings.push(
        'dnn_env_invalid: DSH_BLENDER_DNN=' +
          JSON.stringify(locked.invalid) +
          ' 不是 on/true/1 或 off/false/0，已忽略该环境锁并沿用配置值',
      )
    }
    const features = isRecord(fileCfg.features) ? fileCfg.features : null
    if (features && Object.prototype.hasOwnProperty.call(features, 'dnn')) {
      const value = features.dnn
      const source = 'config:' + configSourceOf('features.dnn')
      if (typeof value === 'boolean') return { value, source, locked: false, warning }
      if (value === 'true' || value === 'false') {
        warnings.push('features.dnn 必须是布尔值（收到字符串 ' + JSON.stringify(value) + '）')
        return { value: value === 'true', source, locked: false, warning }
      }
      warnings.push(
        'features.dnn 不是布尔值（' +
          JSON.stringify(value) +
          '），按 false 处理；请在插件设置中修改',
      )
    }
    return { value: false, source: 'default', locked: false, warning }
  })()
  return {
    virtualGui: featureVirtualGui.value,
    source: featureVirtualGui.source,
    virtualGuiMax: Number(featureVirtualGuiMax.value || DEFAULT_VIRTUAL_GUI_MAX),
    virtualGuiMaxSource: featureVirtualGuiMax.source,
    dnn: featureDnn.value,
    dnnSource: featureDnn.source,
    dnnLocked: featureDnn.locked,
    dnnWarning: featureDnn.warning,
  }
}

/** Resolve every config value. Ambient inputs are explicit; probes are injectable. */
export function loadConfig(options: {
  env?: NodeJS.ProcessEnv
  home?: string
  pkgRoot: string
  readFile?: (p: string) => string
  detectBlender?: typeof detectBlenderExe
}): LoadedConfig {
  const env = options.env || process.env
  const resolution = resolveHome(env)
  const home = options.home || resolution.home
  const readFile = options.readFile || ((p: string) => fs.readFileSync(p, 'utf8'))
  const detectBlender = options.detectBlender || detectBlenderExe
  const warnings: ConfigWarning[] = []
  const layers = loadConfigLayers({
    env,
    home,
    pkgRoot: options.pkgRoot,
    readFile,
    warnings,
  })
  const merged = mergeConfigLayers(layers)
  const fileCfg = merged.cfg
  const configSourceOf = (key: string): string => merged.sources[key] || 'default'
  // port priority: only package, current profile home and explicit DSH_BLENDER_CONFIG
  // contribute port/listen values; explicit/legacy homes never fall back.
  const portCfg: Record<string, unknown> = {}
  for (const layer of layers) {
    const allowed =
      layer.id === 'package' ||
      layer.id === 'file' ||
      (layer.id === 'home' && resolution.source === 'profile')
    if (!allowed) continue
    for (const key of ['gatewayPort', 'httpPort']) {
      if (Object.prototype.hasOwnProperty.call(layer.cfg, key)) portCfg[key] = layer.cfg[key]
    }
  }

  const features = resolveFeatures(env, fileCfg, warnings, configSourceOf)

  const blender = detectBlender({ env, fileCfg })
  const work = resolveWorkDir({
    env,
    home,
    fileCfg,
    configSource: configSourceOf,
    blenderExe: blender.exe,
  })
  if (readString(env.DSH_BLENDER_WORKDIR)) {
    warnings.push(
      'DSH_BLENDER_WORKDIR 已弃用：持久数据（queue/jobs/sessions/logs/cache/vision）现在固定在 home；' +
        '该变量只覆盖临时产物目录，建议改用配置文件的 workDir 或删除它。',
    )
  }

  return {
    config: assembleConfig({
      env,
      fileCfg,
      merged,
      warnings,
      features,
      blender,
      work,
      resolution,
      home,
      portCfg,
    }),
    warnings,
    layers: merged.layers,
    fileConfig: fileCfg,
  }
}

/** Effective source of a dot path ('default' when no layer set it). */
export function configSource(config: Config, key: string): string {
  return config.source.configSources[key] || 'default'
}

/**
 * Config summary for doctor/diagnostics. `over.httpPort` follows the actual
 * listener port when the command line overrides the config value.
 */
export function describeConfig(
  config: Config,
  over: { httpPort?: number | string } = {},
  env: NodeJS.ProcessEnv = process.env,
) {
  const o = over || {}
  const profileView = homeProfileView(env)
  const homeSource = config.source.home
  return {
    platform: process.platform,
    distro: IS_WIN || IS_MAC ? null : isWsl() ? DISTRO : linuxDistroName(),
    addon: config.addonHost + ':' + String(config.addonPort),
    http: '127.0.0.1:' + String(o.httpPort || config.httpPort),
    gateway: '127.0.0.1:' + String(config.gatewayPort),
    workDir: {
      win: config.workDirWin,
      wsl: config.workDirWsl,
      from: config.source.workDir,
      fallback: config.workDirFallback,
      shared: wslPathShared(config.workDirWsl),
    },
    blenderExe: config.blenderExe,
    blenderFrom: config.source.blenderExe,
    blenderUserConfig: config.blenderUserConfig,
    blenderUserScripts: config.blenderUserScripts,
    workerPort: config.workerPort,
    configFile: config.source.configFile,
    configLayers: config.source.configLayers,
    sources: config.source.configSources,
    warnings: config.source.warnings,
    home: {
      path: homeSource.home,
      source: homeSource.source,
      requestedFrom: homeSource.requestedFrom,
      profile: homeSource.source === 'profile' ? profileView.profile : null,
      sharedRoot: profileView.sharedRoot,
      legacy: homeSource.source === 'dsh_home' || homeSource.source === 'default',
      legacyPaths: profileView.legacyPaths,
      layout: homeSource.layout,
    },
    features: {
      dnn: config.features.dnn,
      dnnSource: config.features.dnnSource,
      dnnLocked: config.features.dnnLocked,
      dnnWarning: config.features.dnnWarning,
    },
    holder: config.holder,
    leaseTtlMs: config.leaseTtlMs,
    env: {
      DSH_BLENDER_WORKDIR: env.DSH_BLENDER_WORKDIR || null,
      DSH_BLENDER_EXE: env.DSH_BLENDER_EXE || null,
      DSH_BLENDER_HTTP_PORT: env.DSH_BLENDER_HTTP_PORT || null,
      DSH_BLENDER_ADDON_PROTOCOL: env.DSH_BLENDER_ADDON_PROTOCOL || null,
      DSH_BLENDER_CONFIG: env.DSH_BLENDER_CONFIG || null,
      DSH_BLENDER_DNN: env.DSH_BLENDER_DNN || null,
      DSH_BLENDER_PLUGIN_CONFIG: env.DSH_BLENDER_PLUGIN_CONFIG ? '<set>' : null,
    },
  }
}
