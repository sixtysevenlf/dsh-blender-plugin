/**
 * One-time migration of legacy configs into a profile-private home.
 *
 * Inputs (read-only):
 *   - old user config: <homedir>/.dsh/dsh-blender.config.json
 *   - old shared home config: $DSH_HOME/dsh-blender/dsh-blender.config.json
 *
 * The old user config is merged first, then the old shared config overrides
 * the same keys, but never overwrites keys already present in the current
 * profile config. Only recognized, valid, non-port/listen settings are copied.
 * Port/listen keys and unknown/removed/invalid keys are recorded in the marker.
 * The marker is written last and makes the migration once per profile.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isAbsolute } from 'node:path'

export const CONFIG_MIGRATION_MARKER = '.dsh-blender-config-migration.json'

const MIB = 1024 * 1024
const GIB = 1024 * MIB
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const PORT_KEYS = new Set(['gatewayPort', 'httpPort', 'workerPort', 'addonHost', 'addonPort'])
const DNN_BACKENDS = new Set(['opencv', 'onnxruntime'])
const DNN_DEVICES = new Set(['cpu', 'auto', 'gpu'])

export interface ConfigMigrationMarker {
  version: 1
  completedAt: number
  sources: string[]
  ignoredPortKeys: string[]
  ignoredKeys: string[]
}

export interface ConfigMigrationSuccess {
  ok: true
  status: 'migrated' | 'already_migrated'
  marker: ConfigMigrationMarker | null
}

export interface ConfigMigrationFailure {
  ok: false
  status: 'retryable'
  error: { code: string; message: string; path?: string }
}

export type ConfigMigrationResult = ConfigMigrationSuccess | ConfigMigrationFailure

export interface MigrateLegacyConfigOptions {
  home: string
  env?: NodeJS.ProcessEnv
  homedir?: string
  now?: () => number
}

interface CandidateEntries {
  entries: Map<string, unknown>
  ignoredPortKeys: Set<string>
  ignoredKeys: Set<string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanEnv(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

function legacyPaths(
  env: NodeJS.ProcessEnv,
  homedir: string,
): {
  userConfig: string
  sharedConfig: string
} {
  const dshHome = cleanEnv(env.DSH_HOME)
  const sharedRoot = dshHome
    ? path.resolve(dshHome, 'dsh-blender')
    : path.join(homedir, '.dsh', 'dsh-blender')
  return {
    userConfig: path.join(homedir, '.dsh', 'dsh-blender.config.json'),
    sharedConfig: path.join(sharedRoot, 'dsh-blender.config.json'),
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function validVenv(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value === '') return true
  return isAbsolute(value) || path.win32.isAbsolute(value)
}

function collectSource(
  source: Record<string, unknown>,
  out: CandidateEntries,
  prefix: string,
): void {
  const ignore = (dot: string): void => {
    out.ignoredKeys.add(dot)
  }
  const set = (dot: string, value: unknown): void => {
    out.entries.set(dot, value)
  }

  for (const [key, value] of Object.entries(source)) {
    const dot = prefix ? prefix + '.' + key : key
    if (!prefix && PORT_KEYS.has(key)) {
      out.ignoredPortKeys.add(key)
      continue
    }
    if (!prefix) {
      switch (key) {
        case 'blenderExe':
        case 'blenderUserConfig':
        case 'blenderUserScripts':
        case 'workDir':
        case 'holder':
        case 'launchAgentUrl':
          if (nonEmptyString(value)) set(dot, value)
          else ignore(dot)
          break
        case 'leaseTtlMs':
          if (typeof value === 'number' && Number.isFinite(value) && value > 0) set(dot, value)
          else ignore(dot)
          break
        case 'features':
          if (isRecord(value)) {
            for (const [childKey, childValue] of Object.entries(value)) {
              const childDot = 'features.' + childKey
              if (childKey === 'dnn') {
                if (typeof childValue === 'boolean') set(childDot, childValue)
                else ignore(childDot)
              } else if (childKey === 'virtualGui') {
                if (nonEmptyString(childValue)) set(childDot, childValue)
                else ignore(childDot)
              } else if (childKey === 'virtualGuiMax') {
                if (
                  typeof childValue === 'number' &&
                  Number.isInteger(childValue) &&
                  childValue >= 1 &&
                  childValue <= 16
                ) {
                  set(childDot, childValue)
                } else {
                  ignore(childDot)
                }
              } else {
                ignore(childDot)
              }
            }
          } else {
            ignore('features')
          }
          break
        case 'cache':
          if (isRecord(value)) {
            for (const [cacheKey, cacheValue] of Object.entries(value)) {
              const cacheDot = 'cache.' + cacheKey
              if (cacheKey !== 'render') {
                ignore(cacheDot)
                continue
              }
              if (!isRecord(cacheValue)) {
                ignore('cache.render')
                continue
              }
              for (const [renderKey, renderValue] of Object.entries(cacheValue)) {
                const renderDot = 'cache.render.' + renderKey
                if (renderKey === 'maxEntries') {
                  if (
                    typeof renderValue === 'number' &&
                    Number.isInteger(renderValue) &&
                    renderValue >= 1 &&
                    renderValue <= 32
                  ) {
                    set(renderDot, renderValue)
                  } else {
                    ignore(renderDot)
                  }
                } else if (renderKey === 'maxBytes') {
                  if (
                    typeof renderValue === 'number' &&
                    Number.isInteger(renderValue) &&
                    renderValue >= 512 * MIB &&
                    renderValue <= 16 * GIB
                  ) {
                    set(renderDot, renderValue)
                  } else {
                    ignore(renderDot)
                  }
                } else if (renderKey === 'ttlDays') {
                  if (
                    typeof renderValue === 'number' &&
                    Number.isInteger(renderValue) &&
                    renderValue >= 1 &&
                    renderValue <= 30
                  ) {
                    set(renderDot, renderValue)
                  } else {
                    ignore(renderDot)
                  }
                } else {
                  ignore(renderDot)
                }
              }
            }
          } else {
            ignore('cache')
          }
          break
        case 'vision':
          if (isRecord(value)) {
            let backend: string | null = null
            let device: string | null = null
            for (const [visionKey, visionValue] of Object.entries(value)) {
              const visionDot = 'vision.' + visionKey
              if (visionKey === 'python') {
                if (typeof visionValue === 'string') set(visionDot, visionValue)
                else ignore(visionDot)
              } else if (visionKey === 'venv') {
                if (validVenv(visionValue)) set(visionDot, visionValue)
                else ignore(visionDot)
              } else if (visionKey === 'model') {
                if (typeof visionValue === 'string' && MODEL_ID.test(visionValue)) {
                  set(visionDot, visionValue)
                } else {
                  ignore(visionDot)
                }
              } else if (visionKey === 'dnn') {
                if (!isRecord(visionValue)) {
                  ignore('vision.dnn')
                  continue
                }
                for (const [dnnKey, dnnValue] of Object.entries(visionValue)) {
                  const dnnDot = 'vision.dnn.' + dnnKey
                  if (dnnKey === 'backend') {
                    if (typeof dnnValue === 'string' && DNN_BACKENDS.has(dnnValue)) {
                      backend = dnnValue
                    } else {
                      ignore(dnnDot)
                    }
                  } else if (dnnKey === 'device') {
                    if (typeof dnnValue === 'string' && DNN_DEVICES.has(dnnValue)) {
                      device = dnnValue
                    } else {
                      ignore(dnnDot)
                    }
                  } else {
                    ignore(dnnDot)
                  }
                }
                if (backend !== null && device !== null) {
                  if (backend === 'opencv' && device !== 'cpu') {
                    ignore('vision.dnn.device')
                  } else {
                    set('vision.dnn.backend', backend)
                    set('vision.dnn.device', device)
                  }
                } else {
                  if (backend !== null) set('vision.dnn.backend', backend)
                  if (device !== null) set('vision.dnn.device', device)
                }
              } else {
                ignore(visionDot)
              }
            }
          } else {
            ignore('vision')
          }
          break
        default:
          ignore(dot)
          break
      }
    }
  }
}

function hasOwnPath(target: Record<string, unknown>, segments: string[]): boolean {
  let current: unknown = target
  for (const segment of segments) {
    if (!isRecord(current) || !Object.prototype.hasOwnProperty.call(current, segment)) return false
    current = current[segment]
  }
  return true
}

function setPath(target: Record<string, unknown>, segments: string[], value: unknown): void {
  let current: Record<string, unknown> = target
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i]
    if (!isRecord(current[segment])) current[segment] = {}
    current = current[segment] as Record<string, unknown>
  }
  current[segments[segments.length - 1]] = value
}

function writeAtomic(file: string, value: unknown): void {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = file + '.tmp-' + String(process.pid) + '-' + String(Date.now())
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* ignore cleanup failure */
    }
    throw error
  }
}

function fail(code: string, message: string, file?: string): ConfigMigrationFailure {
  return {
    ok: false,
    status: 'retryable',
    error: file ? { code, message, path: file } : { code, message },
  }
}

function readObjectFile(file: string):
  | { ok: true; value: Record<string, unknown> | null }
  | {
      ok: false
      error: string
    } {
  if (!fs.existsSync(file)) return { ok: true, value: null }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!isRecord(parsed)) return { ok: false, error: '不是 JSON 对象' }
    return { ok: true, value: parsed }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export function migrateLegacyConfig(options: MigrateLegacyConfigOptions): ConfigMigrationResult {
  const home = path.resolve(options.home)
  const env = options.env || process.env
  const homedir = options.homedir || os.homedir()
  const now = options.now || (() => Date.now())
  const markerPath = path.join(home, CONFIG_MIGRATION_MARKER)
  const configPath = path.join(home, 'dsh-blender.config.json')
  const paths = legacyPaths(env, homedir)

  if (fs.existsSync(markerPath)) {
    try {
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
      return {
        ok: true,
        status: 'already_migrated',
        marker: isRecord(marker) ? (marker as unknown as ConfigMigrationMarker) : null,
      }
    } catch {
      return { ok: true, status: 'already_migrated', marker: null }
    }
  }

  try {
    const existingProfile = readObjectFile(configPath)
    if (!existingProfile.ok) {
      return fail('profile_config_invalid', existingProfile.error, configPath)
    }
    const profileConfig: Record<string, unknown> = existingProfile.value
      ? JSON.parse(JSON.stringify(existingProfile.value))
      : {}

    const out: CandidateEntries = {
      entries: new Map(),
      ignoredPortKeys: new Set(),
      ignoredKeys: new Set(),
    }
    const sources: string[] = []
    for (const file of [paths.userConfig, paths.sharedConfig]) {
      if (!fs.existsSync(file)) continue
      const parsed = readObjectFile(file)
      if (!parsed.ok || !parsed.value) {
        return fail(
          'legacy_config_invalid',
          parsed.ok ? 'legacy config is not an object' : parsed.error,
          file,
        )
      }
      sources.push(file)
      collectSource(parsed.value, out, '')
    }

    let changed = false
    for (const [dot, value] of out.entries) {
      const segments = dot.split('.')
      if (hasOwnPath(profileConfig, segments)) continue
      setPath(profileConfig, segments, value)
      changed = true
    }

    if (changed) writeAtomic(configPath, profileConfig)

    const marker: ConfigMigrationMarker = {
      version: 1,
      completedAt: now(),
      sources,
      ignoredPortKeys: Array.from(out.ignoredPortKeys).sort(),
      ignoredKeys: Array.from(out.ignoredKeys).sort(),
    }
    writeAtomic(markerPath, marker)
    return { ok: true, status: 'migrated', marker }
  } catch (error) {
    return fail('config_migration_failed', error instanceof Error ? error.message : String(error))
  }
}
