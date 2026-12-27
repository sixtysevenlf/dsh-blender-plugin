/**
 * Managed-runtime real verification orchestrator (task 5.6).
 *
 * Invokes `worker/runtime_smoke.py` inside the isolated target venv with a
 * runtime-generated tiny ONNX model. Reads advertised providers only as
 * diagnostics: readiness requires the strict session's actual first provider to
 * match the target and a finite forward output. Explicit GPU/CUDA/DirectML
 * failures never fall back to CPU or another provider.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runVisionProcess } from './process-run.js'
import { readRuntimeLock, runtimeCatalog, type ManagedRuntimeTarget } from './runtime-catalog.js'

export const RUNTIME_VERIFY_TIMEOUT_MS = 120_000
export const RUNTIME_SMOKE_SCOPE = 'runtime-smoke' as const

const EXPECTED_PROVIDERS: Record<ManagedRuntimeTarget, string> = {
  cpu: 'CPUExecutionProvider',
  cuda: 'CUDAExecutionProvider',
  directml: 'DmlExecutionProvider',
}

export interface RuntimeSmokeSuccess {
  ok: true
  target: ManagedRuntimeTarget
  provider: string
  actualProviders: string[]
  availableProviders: string[]
  ortVersion: string
  opencvVersion: string
  cv2Version?: string
  numpyVersion: string
  finite: boolean
  outputs: number[]
  modelSha256: string
  modelBytes: number
  strictFallbackDisabled: boolean
  limitations: string[]
  verificationScope?: string
}

export interface RuntimeSmokeFailure {
  ok: false
  code: string
  stage?: string
  target?: string
  message?: string
  details?: {
    reason?: string
    message?: string
    expectedProvider?: string
    actualProviders?: string[]
    availableProviders?: string[]
    [key: string]: unknown
  }
}

export interface RuntimeVerifyCommandResult {
  exitCode: number | null
  stdout: string
  stderr: string
}

export type RuntimeVerifyRunner = (
  command: string,
  args: string[],
  options: { env: Record<string, string>; timeoutMs: number; windowsHide: boolean },
) => RuntimeVerifyCommandResult | Promise<RuntimeVerifyCommandResult>

export interface RuntimeVerifyOptions {
  target: string
  python: string
  runner?: RuntimeVerifyRunner
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  smokeScript?: string
}

export interface RuntimeVerifySuccess {
  ok: true
  target: ManagedRuntimeTarget
  provider: string
  actualProviders: string[]
  availableProviders: string[]
  ortVersion: string
  opencvVersion: string
  cv2Version?: string
  numpyVersion: string
  outputs: number[]
  finite: true
  modelSha256: string
  modelBytes: number
  strictFallbackDisabled: boolean
  limitations: string[]
  durationMs: number
  verification: {
    scope: typeof RUNTIME_SMOKE_SCOPE
    level: 'verified'
    target: ManagedRuntimeTarget
    provider: string
    expectedProvider: string
    actualProviders: string[]
    availableProviders: string[]
    ortVersion: string
    opencvVersion: string
    cv2Version?: string
    numpyVersion: string
    modelSha256: string
    modelBytes: number
    strictFallbackDisabled: boolean
    limitations: string[]
    verified: true
  }
}

export interface RuntimeVerifyFailure {
  ok: false
  code: 'vision_runtime_verify_failed' | 'vision_runtime_unsupported'
  stage: 'verify'
  message: string
  target: string
  details: {
    target: string
    expectedProvider?: string
    actualProviders?: string[]
    availableProviders?: string[]
    reason: string
    message?: string
    exitCode?: number | null
    smokeSha256?: string
    [key: string]: unknown
  }
  durationMs: number
}

export type RuntimeVerifyResult = RuntimeVerifySuccess | RuntimeVerifyFailure

export function expectedProviderFor(target: string): string {
  const provider = EXPECTED_PROVIDERS[target as ManagedRuntimeTarget]
  if (!provider) {
    throw new Error('unsupported managed runtime target: ' + target)
  }
  return provider
}

function expectedManagedVersions(target: ManagedRuntimeTarget): {
  ortVersion: string
  opencvVersion: string
  numpyVersion: string
} {
  const entry = runtimeCatalog().find((item) => item.target === target)
  if (!entry) throw new Error('managed runtime catalog entry missing: ' + target)
  const lock = readRuntimeLock(entry.locks[0].file)
  const numpy = lock.packages.find((pkg) => pkg.name === 'numpy')
  if (!numpy) throw new Error('managed runtime lock missing numpy: ' + entry.locks[0].file)
  return {
    ortVersion: entry.version,
    opencvVersion: entry.opencvVersion,
    numpyVersion: numpy.version,
  }
}

export function resolveRuntimeSmokeScript(): string {
  const candidates = [
    fileURLToPath(new URL('./worker/runtime_smoke.py', import.meta.url)),
    fileURLToPath(new URL('../../../runtime/vision/worker/runtime_smoke.py', import.meta.url)),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const SECRET_KEY = /(TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL)/i
const SECRET_ASSIGNMENT =
  /\b[A-Za-z0-9_]*(?:token|secret|password|key|credential)[A-Za-z0-9_]*\s*[=:]\s*\S+/gi

function sanitizeText(value: unknown, env: NodeJS.ProcessEnv = {}, limit = 300): string {
  let text = String(value ?? '')
  for (const [key, envValue] of Object.entries(env)) {
    if (typeof envValue === 'string' && envValue.length >= 4 && SECRET_KEY.test(key)) {
      text = text.split(envValue).join('<redacted>')
    }
  }
  text = text.replace(SECRET_ASSIGNMENT, '<redacted>')
  text = text.replace(/[\r\n]+/g, ' ').trim()
  return text.length > limit ? text.slice(0, limit) : text
}

function sanitizedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const allow = new Set([
    'PATH',
    'PATH_EXT',
    'PATHEXT',
    'HOME',
    'USERPROFILE',
    'SYSTEMROOT',
    'SYSTEMDRIVE',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'COMSPEC',
    'CUDA_PATH',
    'CUDA_HOME',
    'CUDNN_PATH',
  ])
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string') continue
    if (allow.has(key.toUpperCase()) || key.toUpperCase().startsWith('PYTHON')) {
      if (!SECRET_KEY.test(key)) out[key] = value
    }
  }
  out.PYTHONDONTWRITEBYTECODE = '1'
  out.PYTHONIOENCODING = 'utf-8'
  out.PYTHONUTF8 = '1'
  return out
}

async function defaultRunner(
  command: string,
  args: string[],
  options: { env: Record<string, string>; timeoutMs: number; windowsHide: boolean },
): Promise<RuntimeVerifyCommandResult> {
  const result = await runVisionProcess({
    command,
    args,
    env: options.env,
    timeoutMs: options.timeoutMs,
    logCap: 1_000_000,
  })
  return {
    exitCode: result.timedOut ? 124 : result.code,
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

export function parseSmokeResult(stdout: string): RuntimeSmokeSuccess | RuntimeSmokeFailure | null {
  const trimmed = String(stdout || '').trim()
  if (!trimmed) return null
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim())
  for (const candidate of [trimmed, ...lines.reverse()]) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (!isRecord(parsed)) continue
      if (parsed.ok === true) return parsed as unknown as RuntimeSmokeSuccess
      if (parsed.ok === false) return parsed as unknown as RuntimeSmokeFailure
    } catch {
      /* try next candidate */
    }
  }
  return null
}

const SHA256 = /^[a-f0-9]{64}$/

type VerifyFail = (
  reason: string,
  extra?: Partial<RuntimeVerifyFailure['details']>,
  message?: string,
) => RuntimeVerifyFailure

function createVerifyFail(startedAt: number, target: string, expected: string): VerifyFail {
  return (
    reason: string,
    extra: Partial<RuntimeVerifyFailure['details']> = {},
    message?: string,
  ): RuntimeVerifyFailure => ({
    ok: false,
    code: 'vision_runtime_verify_failed',
    stage: 'verify',
    message: 'managed runtime verification failed for ' + target + ': ' + (message ?? reason),
    target,
    details: {
      target,
      expectedProvider: expected,
      reason,
      ...extra,
    },
    durationMs: Date.now() - startedAt,
  })
}

function unsupportedTargetResult(startedAt: number, target: string): RuntimeVerifyFailure {
  return {
    ok: false,
    code: 'vision_runtime_unsupported',
    stage: 'verify',
    message: 'unsupported managed runtime target: ' + target,
    target,
    details: { target, reason: 'unsupported_target' },
    durationMs: Date.now() - startedAt,
  }
}

function smokeFailureFromBody(
  body: RuntimeSmokeFailure,
  fail: VerifyFail,
  env: NodeJS.ProcessEnv,
  smokeSha256: string,
): RuntimeVerifyFailure {
  const details = isRecord(body.details) ? body.details : {}
  const reason =
    typeof details.reason === 'string' && details.reason ? details.reason : 'smoke_failed'
  const actualProviders = Array.isArray(details.actualProviders)
    ? details.actualProviders.map(String)
    : undefined
  const availableProviders = Array.isArray(details.availableProviders)
    ? details.availableProviders.map(String)
    : undefined
  const diagnostics: Record<string, string> = {}
  for (const key of ['field', 'expectedVersion', 'actualVersion'] as const) {
    if (typeof details[key] === 'string' && details[key]) {
      diagnostics[key] = sanitizeText(details[key], env, 80)
    }
  }
  return fail(
    reason,
    {
      ...(actualProviders ? { actualProviders } : {}),
      ...(availableProviders ? { availableProviders } : {}),
      ...diagnostics,
      ...(typeof details.message === 'string'
        ? { message: sanitizeText(details.message, env) }
        : {}),
      smokeSha256,
    },
    sanitizeText(details.message || body.message || reason, env),
  )
}

function hasValidSmokeMetadata(body: RuntimeSmokeSuccess): boolean {
  const requiredVersions = ['opencvVersion', 'numpyVersion', 'ortVersion'] as const
  return !(
    typeof body.modelSha256 !== 'string' ||
    !SHA256.test(body.modelSha256) ||
    typeof body.modelBytes !== 'number' ||
    !Number.isSafeInteger(body.modelBytes) ||
    body.modelBytes <= 0 ||
    requiredVersions.some((key) => typeof body[key] !== 'string' || !body[key].trim())
  )
}

function validateSmokeVersions(
  body: RuntimeSmokeSuccess,
  typedTarget: ManagedRuntimeTarget,
  env: NodeJS.ProcessEnv,
  smokeSha256: string,
  fail: VerifyFail,
): RuntimeVerifyFailure | null {
  let expectedVersions: ReturnType<typeof expectedManagedVersions>
  try {
    expectedVersions = expectedManagedVersions(typedTarget)
  } catch (error) {
    return fail('invalid_smoke_result', {
      smokeSha256,
      message: sanitizeText(error instanceof Error ? error.message : String(error), env),
    })
  }
  for (const [key, expectedVersion] of [
    ['opencvVersion', expectedVersions.opencvVersion],
    ['numpyVersion', expectedVersions.numpyVersion],
    ['ortVersion', expectedVersions.ortVersion],
  ] as const) {
    if (body[key].trim() !== expectedVersion) {
      return fail(
        'version_mismatch',
        {
          field: key,
          expectedVersion,
          actualVersion: sanitizeText(body[key], env, 80),
          smokeSha256,
        },
        key +
          ' mismatch: expected ' +
          expectedVersion +
          ', got ' +
          sanitizeText(body[key], env, 80),
      )
    }
  }
  return null
}

interface SmokeChecksSuccess {
  ok: true
  actualProviders: string[]
  availableProviders: string[]
  outputs: number[]
}

function validateSmokeProvidersAndOutputs(
  body: RuntimeSmokeSuccess,
  expected: string,
  fail: VerifyFail,
  smokeSha256: string,
): SmokeChecksSuccess | RuntimeVerifyFailure {
  const actualProviders = Array.isArray(body.actualProviders)
    ? body.actualProviders.map(String)
    : []
  const availableProviders = Array.isArray(body.availableProviders)
    ? body.availableProviders.map(String)
    : []
  if (
    body.provider !== expected ||
    actualProviders.length === 0 ||
    actualProviders[0] !== expected ||
    !actualProviders.includes(expected)
  ) {
    return fail('provider_mismatch', {
      actualProvider: body.provider ?? null,
      actualProviders,
      availableProviders,
      smokeSha256,
    })
  }
  const rawOutputs = Array.isArray(body.outputs) ? body.outputs : []
  const outputs = rawOutputs.map((value) => (typeof value === 'number' ? value : Number.NaN))
  const finite =
    body.finite === true && outputs.length > 0 && outputs.every((value) => Number.isFinite(value))
  if (!finite) {
    return fail('nonfinite_output', { outputs: outputs.length, smokeSha256 })
  }
  return { ok: true, actualProviders, availableProviders, outputs }
}

function buildVerifySuccess(
  startedAt: number,
  typedTarget: ManagedRuntimeTarget,
  expected: string,
  body: RuntimeSmokeSuccess,
  env: NodeJS.ProcessEnv,
  outputs: number[],
  actualProviders: string[],
  availableProviders: string[],
): RuntimeVerifySuccess {
  const cv2Version =
    typeof body.cv2Version === 'string' && body.cv2Version.trim()
      ? sanitizeText(body.cv2Version, env, 80)
      : undefined
  const strictFallbackDisabled = body.strictFallbackDisabled === true
  const limitations = Array.isArray(body.limitations) ? body.limitations.map(String) : []
  return {
    ok: true,
    target: typedTarget,
    provider: expected,
    actualProviders,
    availableProviders,
    ortVersion: body.ortVersion,
    opencvVersion: body.opencvVersion,
    ...(cv2Version !== undefined ? { cv2Version } : {}),
    numpyVersion: body.numpyVersion,
    outputs,
    finite: true,
    modelSha256: body.modelSha256,
    modelBytes: body.modelBytes,
    strictFallbackDisabled,
    limitations,
    durationMs: Date.now() - startedAt,
    verification: {
      scope: RUNTIME_SMOKE_SCOPE,
      level: 'verified',
      target: typedTarget,
      provider: expected,
      expectedProvider: expected,
      actualProviders,
      availableProviders,
      ortVersion: body.ortVersion,
      opencvVersion: body.opencvVersion,
      ...(cv2Version !== undefined ? { cv2Version } : {}),
      numpyVersion: body.numpyVersion,
      modelSha256: body.modelSha256,
      modelBytes: body.modelBytes,
      strictFallbackDisabled,
      limitations,
      verified: true,
    },
  }
}

export async function verifyManagedRuntime(
  options: RuntimeVerifyOptions,
): Promise<RuntimeVerifyResult> {
  const startedAt = Date.now()
  const env = options.env ?? process.env
  const target = String(options.target ?? '')
  if (!(target in EXPECTED_PROVIDERS)) return unsupportedTargetResult(startedAt, target)
  const typedTarget = target as ManagedRuntimeTarget
  const expected = expectedProviderFor(target)
  const fail = createVerifyFail(startedAt, target, expected)
  if (typeof options.python !== 'string' || !options.python.trim()) {
    return fail('invalid_python', { message: 'empty runtime interpreter path' })
  }
  const smokeScript = options.smokeScript ?? resolveRuntimeSmokeScript()
  if (!fs.existsSync(smokeScript)) {
    return fail('smoke_script_missing', { smokeScript: path.basename(smokeScript) })
  }
  const smokeSha256 = crypto.createHash('sha256').update(fs.readFileSync(smokeScript)).digest('hex')
  const timeoutMs = options.timeoutMs ?? RUNTIME_VERIFY_TIMEOUT_MS
  const runner = options.runner ?? defaultRunner
  let expectedVersions: ReturnType<typeof expectedManagedVersions>
  try {
    expectedVersions = expectedManagedVersions(typedTarget)
  } catch (error) {
    return fail('invalid_smoke_result', {
      smokeSha256,
      message: sanitizeText(error instanceof Error ? error.message : String(error), env),
    })
  }
  const args = [
    '-B',
    smokeScript,
    '--target',
    target,
    '--expected-opencv-version',
    expectedVersions.opencvVersion,
    '--expected-numpy-version',
    expectedVersions.numpyVersion,
    '--expected-ort-version',
    expectedVersions.ortVersion,
  ]
  let result: RuntimeVerifyCommandResult
  try {
    result = await runner(options.python, args, {
      env: sanitizedEnv(env),
      timeoutMs,
      windowsHide: true,
    })
  } catch (error) {
    return fail('spawn_failed', {
      message: sanitizeText(error instanceof Error ? error.message : String(error), env),
      smokeSha256,
    })
  }
  const body = parseSmokeResult(result.stdout)
  if (body && body.ok === false) return smokeFailureFromBody(body, fail, env, smokeSha256)
  if (result.exitCode !== 0) {
    const stderrTail = sanitizeText(result.stderr, env, 200)
    return fail(
      'smoke_exit_nonzero',
      {
        exitCode: result.exitCode,
        ...(stderrTail ? { stderrTail } : {}),
        smokeSha256,
      },
      'exit code ' + String(result.exitCode),
    )
  }
  if (!body || body.ok !== true) {
    return fail('invalid_smoke_result', {
      smokeSha256,
      message: sanitizeText(result.stdout, env, 160),
    })
  }
  if (body.target !== target) {
    return fail('target_mismatch', {
      actualTarget: body.target,
      smokeSha256,
    })
  }
  const checked = validateSmokeProvidersAndOutputs(body, expected, fail, smokeSha256)
  if (!checked.ok) return checked
  const { actualProviders, availableProviders, outputs } = checked
  if (!hasValidSmokeMetadata(body)) {
    return fail('invalid_smoke_result', { smokeSha256 })
  }
  const versionFailure = validateSmokeVersions(body, typedTarget, env, smokeSha256, fail)
  if (versionFailure) return versionFailure
  return buildVerifySuccess(
    startedAt,
    typedTarget,
    expected,
    body,
    env,
    outputs,
    actualProviders,
    availableProviders,
  )
}
