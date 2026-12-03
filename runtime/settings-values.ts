// Session preferences the host sends in the handshake settings block.
//
// Precedence is settings > `dsh-blender.config.json` > built-in default (design 决策 9 的
// 优先级). These helpers are the *host* half: they read the merged config and produce
// the values that travel in `handshake_ok.settings`. The add-on applies them
// without a schema library, so every value is validated here first.
import type { Config as RuntimeConfig } from './config/types.js'

/** Render engines the host accepts; `''` means "keep the scene engine". */
export const ENGINE_DEFAULT_CHOICES = ['', 'eevee', 'cycles', 'workbench'] as const
export type EngineDefault = (typeof ENGINE_DEFAULT_CHOICES)[number]

const SHADING_CHOICES = ['WIREFRAME', 'SOLID', 'MATERIAL', 'RENDERED']

export interface CaptureDefaults {
  overlays: boolean | null
  background: boolean
  color_management: boolean
  shading: string | null
}

export interface DiagnosticsDefaults {
  readback_probe: 'once' | 'always'
  timings: boolean
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** `engine.default`: preference only — the running Blender resolves the identifier. */
type FileConfig = Record<string, unknown>

export function engineDefaultFrom(config: FileConfig): EngineDefault {
  const raw = record(config.engine).default ?? config.engineDefault
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  const alias = text === 'blender_eevee' || text === 'blender_eevee_next' ? 'eevee' : text
  return (ENGINE_DEFAULT_CHOICES as readonly string[]).includes(alias)
    ? (alias as EngineDefault)
    : ''
}

/** Pause-safe capture defaults; the add-on and the dispatcher must agree on them. */
export function captureDefaultsFrom(config: FileConfig): CaptureDefaults {
  const raw = record(config.capture)
  const shadingText = typeof raw.shading === 'string' ? raw.shading.trim().toUpperCase() : ''
  const shading = SHADING_CHOICES.includes(shadingText) ? shadingText : null
  const overlays = typeof raw.overlays === 'boolean' ? raw.overlays : null
  return {
    overlays,
    background: bool(raw.background, true),
    color_management: bool(raw.colorManagement ?? raw.color_management, true),
    shading,
  }
}

export function diagnosticsDefaultsFrom(config: FileConfig): DiagnosticsDefaults {
  const raw = record(config.diagnostics)
  const probe = raw.readbackProbe ?? raw.readback_probe
  return {
    readback_probe: probe === 'always' ? 'always' : 'once',
    timings: bool(raw.timings, false),
  }
}

/**
 * Capabilities the host knows. The add-on intersects this list with its own and
 * reports the names it cannot serve; an unknown name is a degradation, never a
 * failed handshake（决策 9 的第 2 条）。
 */
export const HOST_FEATURES = [
  'settings.runtime',
  'settings.engine',
  'settings.capture',
  'settings.diagnostics',
  'reload',
] as const

export function featuresListFrom(config: FileConfig): string[] {
  const raw = config.features
  const extra = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string')
    : typeof raw === 'object' &&
        raw &&
        Array.isArray((raw as unknown as Record<string, unknown>).supported)
      ? ((raw as unknown as Record<string, unknown>).supported as unknown[]).filter(
          (item): item is string => typeof item === 'string',
        )
      : []
  return [...new Set([...HOST_FEATURES, ...extra])].sort()
}

export function engineDefault(config: RuntimeConfig): EngineDefault {
  return engineDefaultFrom(config.fileConfig)
}

export function captureDefaults(config: RuntimeConfig): CaptureDefaults {
  return captureDefaultsFrom(config.fileConfig)
}

export function diagnosticsDefaults(config: RuntimeConfig): DiagnosticsDefaults {
  return diagnosticsDefaultsFrom(config.fileConfig)
}

export function featuresList(config: RuntimeConfig): string[] {
  return featuresListFrom(config.fileConfig)
}
