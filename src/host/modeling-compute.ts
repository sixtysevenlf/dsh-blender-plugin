/**
 * Host-side pure modeling compute boundary.
 *
 * Resolves the fixed packaged Python worker and a trusted interpreter (the
 * DSH_BLENDER_EXE adjacent Blender 4.2 python, or a configured existing python
 * with numpy), preflights the worker and runtime modules, and runs the worker
 * with fixed `-I -B <absolute worker>` arguments through the Host process
 * boundary. No path, executable or script ever comes from modeling input.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { HERE } from '../constants.js'
import { runBoundedProcess } from './process-start.js'

export const PURE_COMPUTE_TIMEOUT_MS = 10_000
export const PURE_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
export const PURE_MAX_INPUT_BYTES = 2 * 1024 * 1024
const MAX_STDERR_BYTES = 16 * 1024
const RUNTIME_MODULES = [
  'blender/python/dsh_blender_runtime/__init__.py',
  'blender/python/dsh_blender_runtime/modeling/__init__.py',
  'blender/python/dsh_blender_runtime/modeling/adapters/surface.py',
  'blender/python/dsh_blender_runtime/modeling/adapters/shape.py',
  'blender/python/dsh_blender_runtime/geometry/__init__.py',
  'blender/python/dsh_blender_runtime/geometry/shapegen.py',
  'blender/python/dsh_blender_runtime/geometry/surface/__init__.py',
  'blender/python/dsh_blender_runtime/geometry/surface/common.py',
  'blender/python/dsh_blender_runtime/geometry/surface/build.py',
  'blender/python/dsh_blender_runtime/geometry/surface/objects.py',
  'blender/python/dsh_blender_runtime/geometry/surface/api.py',
  'blender/python/dsh_blender_runtime/geometry/surface/validate.py',
  'blender/python/dsh_blender_runtime/kernel/__init__.py',
  'blender/python/dsh_blender_runtime/kernel/kit.py',
  'blender/python/dsh_blender_runtime/kernel/result.py',
] as const

export interface PureComputeReadinessOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly here?: string
  readonly platform?: NodeJS.Platform
  readonly exists?: (file: string) => boolean
  readonly readText?: (file: string) => string
}

export interface PureComputeReadiness {
  readonly ready: boolean
  readonly workerPath: string
  readonly pythonPath: string | null
}

/** Absolute packaged worker path; `here` is <pkg>/src in dev or <pkg>/lib when built. */
export function pureWorkerPath(here: string = HERE): string {
  return path.join(
    path.resolve(here, '..'),
    'blender',
    'python',
    'dsh_blender_runtime',
    'pure_modeling.py',
  )
}

export function pureRuntimeModulePaths(here: string = HERE): string[] {
  const root = path.resolve(here, '..')
  return RUNTIME_MODULES.map((relative) => path.join(root, ...relative.split('/')))
}

/** Trusted python candidates: configured Blender 4.2, then host-configured python overrides. */
export function purePythonCandidates(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const out: string[] = []
  const add = (candidate: string | undefined): void => {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : ''
    if (!trimmed) return
    const resolved = path.resolve(trimmed)
    if (!out.includes(resolved)) out.push(resolved)
  }
  const blender = typeof env.DSH_BLENDER_EXE === 'string' ? env.DSH_BLENDER_EXE.trim() : ''
  if (blender) {
    const dir = path.dirname(path.resolve(blender))
    const names =
      platform === 'win32'
        ? ['python.exe']
        : ['python3.11', 'python3.12', 'python3.13', 'python3.10', 'python3', 'python']
    for (const name of names) add(path.join(dir, '4.2', 'python', 'bin', name))
  }
  add(env.DSH_BLENDER_PYTHON)
  add(env.PYTHON)
  return out
}

function pythonRoot(pythonExe: string): string {
  const dir = path.dirname(pythonExe)
  const base = path.basename(dir).toLowerCase()
  return base === 'bin' || base === 'scripts' ? path.dirname(dir) : dir
}

function hasNumpy(pythonExe: string, exists: (file: string) => boolean): boolean {
  const root = pythonRoot(pythonExe)
  const candidates = [
    path.join(root, 'Lib', 'site-packages', 'numpy', '__init__.py'),
    path.join(root, 'lib', 'site-packages', 'numpy', '__init__.py'),
    ...['3.10', '3.11', '3.12', '3.13', '3.14', '3.15'].flatMap((version) => [
      path.join(root, 'lib', `python${version}`, 'site-packages', 'numpy', '__init__.py'),
      path.join(root, 'lib64', `python${version}`, 'site-packages', 'numpy', '__init__.py'),
    ]),
  ]
  return candidates.some((candidate) => exists(candidate))
}

export function resolvePureComputeReadiness(
  options: PureComputeReadinessOptions = {},
): PureComputeReadiness {
  const env = options.env ?? process.env
  const exists = options.exists ?? existsSync
  const readText = options.readText ?? ((file: string) => readFileSync(file, 'utf8'))
  const workerPath = pureWorkerPath(options.here)
  let workerReady: boolean
  try {
    workerReady = exists(workerPath) && readText(workerPath).trim().length > 0
  } catch {
    workerReady = false
  }
  const modulesReady = pureRuntimeModulePaths(options.here).every((file) => exists(file))
  const pythonPath =
    purePythonCandidates(env, options.platform).find(
      (candidate) => exists(candidate) && hasNumpy(candidate, exists),
    ) ?? null
  return { ready: workerReady && modulesReady && pythonPath !== null, workerPath, pythonPath }
}

export interface PureComputeRequest {
  readonly op: string
  readonly input: Record<string, unknown>
  readonly signal?: AbortSignal
  readonly readiness?: PureComputeReadiness
  readonly timeoutMs?: number
  readonly maxStdoutBytes?: number
}

export type PureComputeOutcome =
  | { readonly ok: true; readonly domain: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'invalid_params' | 'unsupported' }

function workerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  const keys =
    process.platform === 'win32'
      ? (['SystemRoot', 'WINDIR', 'TEMP', 'TMP'] as const)
      : (['LANG', 'LC_ALL', 'LC_CTYPE'] as const)
  for (const key of keys) if (typeof env[key] === 'string') out[key] = env[key]
  return out
}

function parseWorkerDomain(op: string, text: string): Record<string, unknown> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, '').trim())
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const domain = parsed as Record<string, unknown>
  return domain.op === op ? domain : null
}

export async function runPureCompute(request: PureComputeRequest): Promise<PureComputeOutcome> {
  const readiness = request.readiness ?? resolvePureComputeReadiness()
  if (!readiness.ready || !readiness.pythonPath) return { ok: false, code: 'unsupported' }
  let payload: string
  try {
    payload = JSON.stringify({ op: request.op, input: request.input })
  } catch {
    return { ok: false, code: 'invalid_params' }
  }
  if (Buffer.byteLength(payload, 'utf8') > PURE_MAX_INPUT_BYTES) {
    return { ok: false, code: 'invalid_params' }
  }
  const result = await runBoundedProcess({
    file: readiness.pythonPath,
    args: ['-I', '-B', readiness.workerPath],
    input: payload,
    env: workerEnv(),
    timeoutMs: request.timeoutMs ?? PURE_COMPUTE_TIMEOUT_MS,
    maxStdoutBytes: request.maxStdoutBytes ?? PURE_MAX_OUTPUT_BYTES,
    maxStderrBytes: MAX_STDERR_BYTES,
    ...(request.signal ? { signal: request.signal } : {}),
  })
  if (!result.ok) return { ok: false, code: 'unsupported' }
  const domain = parseWorkerDomain(request.op, result.stdout)
  return domain ? { ok: true, domain } : { ok: false, code: 'unsupported' }
}
