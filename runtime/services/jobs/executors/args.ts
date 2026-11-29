// Job-argument helpers kept out of spawn-executor.ts (file budget): frame range
// parsing, headless CLI assembly, and the string coercion they share.
import fs from 'node:fs'
import path from 'node:path'

export function asString(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}

/** A rejected submission: the caller can fix these, Blender never starts. */
export class JobParamError extends Error {
  readonly code = 'invalid_params'
  /** The parameter to fix, so the receipt can name it instead of saying "a parameter". */
  readonly field: string | null
  constructor(message: string, field: string | null = null) {
    super(message)
    this.name = 'JobParamError'
    this.field = field
  }
}

/** What `engine=` accepts; aliases are normalised host-side so one call works on every era. */
export const ENGINE_CHOICES = [
  'eevee',
  'BLENDER_EEVEE',
  'BLENDER_EEVEE_NEXT',
  'CYCLES',
  'BLENDER_WORKBENCH',
] as const

/**
 * The EEVEE identifier depends on the running Blender: 4.2-4.9 renamed it to
 * BLENDER_EEVEE_NEXT, 5.0 renamed it back. Writing either literal (what the old
 * prelude did with the caller's string) silently loses raytracing/samples on the
 * other segment, so the alias becomes a version gate in the emitted Python.
 */
const EEVEE_ENGINE_EXPR =
  '("BLENDER_EEVEE_NEXT" if (4, 2, 0) <= bpy.app.version < (5, 0, 0) else "BLENDER_EEVEE")'

export interface EnginePlan {
  /** Python expression handed to `s.render.engine=`. */
  expr: string
  kind: 'eevee' | 'cycles' | 'workbench'
}

/**
 * '' / null / undefined = keep the scene engine (no assignment emitted), unless
 * *fallback* names one: the session preference (`settings.engine.default`) is
 * what makes "no engine= given" mean "the renderer the user configured".
 */
export function planEngine(value: unknown, fallback: unknown = ''): EnginePlan | null {
  const raw = asString(value).trim() || asString(fallback).trim()
  if (!raw) return null
  const key = raw.toLowerCase()
  if (key === 'eevee' || key === 'blender_eevee' || key === 'blender_eevee_next')
    return { expr: EEVEE_ENGINE_EXPR, kind: 'eevee' }
  if (key === 'cycles') return { expr: '"CYCLES"', kind: 'cycles' }
  if (key === 'workbench' || key === 'blender_workbench')
    return { expr: '"BLENDER_WORKBENCH"', kind: 'workbench' }
  throw new JobParamError(
    'engine=' +
      JSON.stringify(raw) +
      ' is not a known engine. Pass ' +
      ENGINE_CHOICES.join(' / ') +
      ', or leave engine out to keep the scene engine.',
    'engine',
  )
}

/**
 * frames accepts a single number, "N", "A-B", or [A, B], with A <= B.
 * The old parser split on '-' and read "1-2-3" as 1..2, "3-" as 3..0 and
 * "-5--1" as 0..5, silently rendering the wrong range.
 */
/** A fixed internal Python entry for render parameters: no caller script is ever accepted. */
export function frameRange(params: Record<string, unknown>): { start: number; end: number } | null {
  const raw = params.frames
  const span = (a: unknown, b: unknown): { start: number; end: number } | null => {
    const start = Number(a)
    const end = Number(b)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return null
    return { start, end }
  }
  if (Array.isArray(raw)) return raw.length === 2 ? span(raw[0], raw[1]) : null
  if (typeof raw === 'string') {
    const text = raw.trim()
    const m = /^(-?\d+)\s*-\s*(-?\d+)$/.exec(text)
    if (m) return span(m[1], m[2])
    if (/^-?\d+$/.test(text)) return span(text, text)
    return null
  }
  if (typeof raw === 'number') return span(raw, raw)
  return null
}

export function headlessArgs(
  params: Record<string, unknown>,
  tempDir: string,
  mapPath: (p: string) => string = (p: string): string => p,
  preloadExpr?: (addrs: readonly unknown[]) => string,
): string[] {
  const args: string[] = []
  const file = asString(params.file)
  // The scene path is opened by the Blender process, so it travels in that
  // process's form (WSL host + Windows Blender -> UNC). Callers pass
  // `blenderPath`; the identity default keeps this helper pure for tests.
  if (file) args.push(mapPath(file))
  args.push('-b', '--factory-startup')
  const scriptPath = path.join(tempDir, 'job.py')
  const script = asString(params.script)
  if (script) fs.writeFileSync(scriptPath, script, 'utf8')
  // preload: 地址（<domain>.<module>）在同一个新 Blender 里先装包根再 import。
  // 每个地址都按 modules.json 校验 —— 拼错在宿主侧就报，不会静默少装。
  const preload = asString(params.preload)
    .split(/[,\s]+/)
    .map((m) => m.trim())
    .filter(Boolean)
  if (preload.length) {
    if (!preloadExpr)
      throw new JobParamError('preload requires a runtime preload expression', 'preload')
    args.push('--python-expr', preloadExpr(preload))
  }
  const scriptFile = asString(params.script_file)
  if (scriptFile) args.push('--python', scriptFile)
  else if (script) args.push('--python', scriptPath)
  const extra = params.args
  if (Array.isArray(extra)) args.push(...extra.map(asString))
  return args
}
