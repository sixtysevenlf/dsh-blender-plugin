/**
 * Managed runtime installer contracts: fixed plan generation and strict
 * confirmation tokens (task 5.8). Transactional install/lifecycle functions are
 * added by tasks 5.10/5.12; nothing here downloads, spawns or starts an install
 * and plan/confirmation paths have no filesystem or process side effects.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  MANAGED_MACOS_MIN_MAJOR,
  MANAGED_RUNTIME_TARGETS,
  RUNTIME_PLATFORMS,
  macOsVersionSatisfiesMinimum,
  resolveManagedRuntimeTarget,
  type ManagedRuntimeEntry,
  type ManagedRuntimeTarget,
  type RuntimeLockFile,
  type RuntimeLockPackage,
  type RuntimePlatform,
} from './runtime-catalog.js'
import {
  acquireSharedVisionLock,
  SharedLockError,
  type SharedVisionLockHandle,
} from './shared-lock.js'
import {
  createEmptyRuntimeState,
  publishReadyPointer,
  readRuntimeInstallState,
  upsertInstallationRecord,
  writeRuntimeInstallState,
  type RuntimeInstallRecord,
  type RuntimeInstallState,
  type RuntimeVerifiedPointer,
} from './runtime-state.js'
import { discoverPython, venvPythonPath } from './python-detect.js'
import { runVisionProcess } from './process-run.js'
import {
  verifyManagedRuntime,
  type RuntimeVerifyResult,
  type RuntimeVerifySuccess,
} from './runtime-verify.js'

export const RUNTIME_INSTALL_PLAN_VERSION = 1 as const
export const RUNTIME_CONFIRMATION_TTL_MS = 10 * 60_000
export const DEFAULT_RUNTIME_CONFIRMATION_TTL_MS = RUNTIME_CONFIRMATION_TTL_MS

const CONFIRMATION_SECRET = crypto.randomBytes(32)

export interface RuntimePlanWheel {
  filename: string
  sha256: string
  size: number
  pythonTag: string
  abiTag: string
  url: string
}

export interface RuntimePlanPackage {
  name: string
  version: string
  requirement: string
  direct: boolean
  extras: string[]
  license: string
  licenseUrl: string
  proprietary: boolean
  source: string
  wheels: RuntimePlanWheel[]
}

export interface RuntimeInstallPlan {
  schemaVersion: typeof RUNTIME_INSTALL_PLAN_VERSION
  target: ManagedRuntimeTarget
  platform: RuntimePlatform
  supportLevel: 'verified' | 'candidate'
  provider: string
  package: {
    name: string
    version: string
    extras: string[]
    requirement: string
  }
  lock: {
    file: string
    sha256: string
  }
  packages: RuntimePlanPackage[]
  prerequisites: string[]
  proprietaryComponents: string[]
  includesProprietary: boolean
  estimatedCompressedBytes: number
  planDigest: string
}

export interface RuntimeInstallConfirmation {
  token: string
  target: ManagedRuntimeTarget
  planDigest: string
  issuedAt: string
  expiresAt: string
}

export type RuntimePlanResult =
  | { ok: true; plan: RuntimeInstallPlan }
  | {
      ok: false
      code: 'vision_runtime_unsupported' | 'vision_runtime_plan_invalid' | 'vision_runtime_invalid'
      message: string
    }

export type RuntimeConfirmationResult =
  | { ok: true; confirmation: RuntimeInstallConfirmation }
  | {
      ok: false
      code:
        | 'vision_runtime_plan_invalid'
        | 'vision_runtime_confirm_invalid'
        | 'vision_runtime_confirm_expired'
      message: string
    }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (isRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const item = value[key]
      if (item !== undefined) out[key] = canonicalize(item)
    }
    return out
  }
  return value
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function currentMacOsVersion(): string | null {
  if (process.platform !== 'darwin') return null
  const darwinMajor = Number(String(os.release() || '').split('.')[0])
  if (!Number.isInteger(darwinMajor)) return null
  if (darwinMajor >= 25) return String(darwinMajor + 1)
  if (darwinMajor >= 20) return String(darwinMajor - 9)
  return null
}

function currentPlatform(): RuntimePlatform | null {
  if (process.platform === 'win32' && process.arch === 'x64') return 'win32-x64'
  if (process.platform === 'win32' && process.arch === 'arm64') return 'win32-arm64'
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64'
  if (process.platform === 'linux' && process.arch === 'arm64') return 'linux-arm64'
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'darwin-arm64'
  return null
}

function lockRefFor(entry: ManagedRuntimeEntry, platform: RuntimePlatform): string | null {
  const ref = entry.locks.find((item) => item.platform === platform || item.platform === '*')
  return ref?.file ?? null
}

function planPackages(lock: RuntimeLockFile, platform: RuntimePlatform): RuntimePlanPackage[] {
  return lock.packages.map((pkg: RuntimeLockPackage) => ({
    name: pkg.name,
    version: pkg.version,
    requirement: pkg.requirement,
    direct: pkg.direct,
    extras: [...pkg.extras],
    license: pkg.license,
    licenseUrl: pkg.licenseUrl,
    proprietary: pkg.proprietary,
    source: pkg.source,
    wheels: pkg.files
      .filter((file) => file.platforms.includes(platform))
      .map((file) => ({
        filename: file.filename,
        sha256: file.sha256,
        size: file.size,
        pythonTag: file.pythonTag,
        abiTag: file.abiTag,
        url: file.url,
      }))
      .sort((left, right) => left.filename.localeCompare(right.filename)),
  }))
}

function buildPlanFor(
  target: ManagedRuntimeTarget,
  platform: RuntimePlatform,
  options: { osVersion?: string; skipOsGate?: boolean } = {},
): RuntimePlanResult {
  if (platform === 'darwin-arm64' && options.skipOsGate !== true) {
    if (!options.osVersion || !macOsVersionSatisfiesMinimum(options.osVersion)) {
      return {
        ok: false,
        code: 'vision_runtime_unsupported',
        message:
          'managed runtime target requires macOS ' +
          String(MANAGED_MACOS_MIN_MAJOR) +
          '+ arm64 (opencv-python-headless 5.1.0.95 wheel is macosx_15_0_arm64); got macOS ' +
          String(options.osVersion || 'unknown') +
          '; use the default OpenCV CPU path or a self-provided vision.venv/runtime',
      }
    }
  }
  const resolved = resolveManagedRuntimeTarget(target, platform, {
    osVersion: platform === 'darwin-arm64' ? (options.osVersion ?? '15.0') : options.osVersion,
  })
  if (!resolved.ok) {
    return { ok: false, code: resolved.code, message: resolved.message }
  }
  const { entry, lock } = resolved
  const lockFile = lockRefFor(entry, platform)
  if (!lockFile) {
    return {
      ok: false,
      code: 'vision_runtime_unsupported',
      message: 'no runtime lock for target ' + target + ' on ' + platform,
    }
  }
  const packages = planPackages(lock, platform)
  if (packages.some((pkg) => pkg.wheels.length === 0)) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'runtime lock has a package without wheels for ' + platform,
    }
  }
  const requirement =
    entry.package +
    (entry.extras.length ? '[' + entry.extras.join(',') + ']' : '') +
    '==' +
    entry.version
  const body = {
    schemaVersion: RUNTIME_INSTALL_PLAN_VERSION,
    target: entry.target,
    platform,
    supportLevel: entry.supportLevel,
    provider: entry.provider,
    package: {
      name: entry.package,
      version: entry.version,
      extras: [...entry.extras],
      requirement,
    },
    lock: {
      file: lockFile,
      sha256: sha256Text(canonicalJson(lock)),
    },
    packages,
    prerequisites: [...entry.prerequisites],
    proprietaryComponents: [...entry.proprietaryComponents],
    includesProprietary: entry.includesProprietary,
    estimatedCompressedBytes: packages.reduce(
      (total, pkg) => total + pkg.wheels.reduce((sum, wheel) => sum + wheel.size, 0),
      0,
    ),
  }
  const digest = sha256Text(canonicalJson(body))
  return { ok: true, plan: { ...body, planDigest: digest } }
}

export function planRuntimeInstall(
  request: unknown,
  options: { platform?: string; osVersion?: string } = {},
): RuntimePlanResult {
  if (!isRecord(request)) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'runtime install request must be an object with only a managed target id',
    }
  }
  const unknownKeys = Object.keys(request).filter((key) => key !== 'target')
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'runtime install request has unsupported field: ' + unknownKeys[0],
    }
  }
  if (typeof request.target !== 'string' || !request.target.trim()) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'runtime install target must be a managed target id',
    }
  }
  const platformValue = options.platform ?? currentPlatform()
  if (
    typeof platformValue !== 'string' ||
    !RUNTIME_PLATFORMS.includes(platformValue as RuntimePlatform)
  ) {
    return {
      ok: false,
      code: 'vision_runtime_unsupported',
      message: 'current platform cannot install a managed runtime target',
    }
  }
  const typedPlatform = platformValue as RuntimePlatform
  const osVersion =
    typedPlatform === 'darwin-arm64'
      ? (options.osVersion ?? currentMacOsVersion() ?? undefined)
      : options.osVersion
  return buildPlanFor(request.target as ManagedRuntimeTarget, typedPlatform, { osVersion })
}

export function validateRuntimeInstallPlan(plan: unknown): RuntimePlanResult {
  if (!isRecord(plan)) {
    return { ok: false, code: 'vision_runtime_plan_invalid', message: 'plan must be an object' }
  }
  if (plan.schemaVersion !== RUNTIME_INSTALL_PLAN_VERSION) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'plan schemaVersion must be 1',
    }
  }
  if (typeof plan.target !== 'string' || typeof plan.platform !== 'string') {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'plan target/platform missing',
    }
  }
  const allowed = new Set([
    'schemaVersion',
    'target',
    'platform',
    'supportLevel',
    'provider',
    'package',
    'lock',
    'packages',
    'prerequisites',
    'proprietaryComponents',
    'includesProprietary',
    'estimatedCompressedBytes',
    'planDigest',
  ])
  const unknown = Object.keys(plan).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'plan has unsupported field: ' + unknown[0],
    }
  }
  const expected = buildPlanFor(
    plan.target as ManagedRuntimeTarget,
    plan.platform as RuntimePlatform,
    { skipOsGate: true },
  )
  if (!expected.ok) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: expected.message,
    }
  }
  const withoutDigest: Record<string, unknown> = { ...plan }
  delete withoutDigest.planDigest
  const recomputed = sha256Text(canonicalJson(withoutDigest))
  if (plan.planDigest !== recomputed) {
    return { ok: false, code: 'vision_runtime_plan_invalid', message: 'plan digest mismatch' }
  }
  if (canonicalJson(plan) !== canonicalJson(expected.plan)) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: 'plan does not match fixed catalog/lock data',
    }
  }
  return { ok: true, plan: expected.plan }
}

function toMillis(value: unknown): number | null {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function signPayload(payload: string): string {
  return crypto.createHmac('sha256', CONFIRMATION_SECRET).update(payload).digest('base64url')
}

export function issueRuntimeInstallConfirmation(
  plan: RuntimeInstallPlan,
  options: { now?: string | number | Date; ttlMs?: number } = {},
): RuntimeConfirmationResult {
  const checked = validateRuntimeInstallPlan(plan)
  if (!checked.ok) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: checked.message,
    }
  }
  const now = toMillis(options.now) ?? Date.now()
  const ttlMs =
    typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? Math.floor(options.ttlMs)
      : DEFAULT_RUNTIME_CONFIRMATION_TTL_MS
  const exp = now + ttlMs
  const payload = {
    v: 1,
    target: checked.plan.target,
    planDigest: checked.plan.planDigest,
    iat: now,
    exp,
    nonce: crypto.randomBytes(9).toString('hex'),
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const token = payloadB64 + '.' + signPayload(payloadB64)
  const confirmation: RuntimeInstallConfirmation = {
    token,
    target: checked.plan.target,
    planDigest: checked.plan.planDigest,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(exp).toISOString(),
  }
  return { ok: true, confirmation }
}

export function verifyRuntimeInstallConfirmation(
  tokenOrConfirmation: unknown,
  plan: RuntimeInstallPlan,
  options: { now?: string | number | Date } = {},
): RuntimeConfirmationResult {
  const checkedPlan = validateRuntimeInstallPlan(plan)
  if (!checkedPlan.ok) {
    return {
      ok: false,
      code: 'vision_runtime_plan_invalid',
      message: checkedPlan.message,
    }
  }
  const token =
    typeof tokenOrConfirmation === 'string'
      ? tokenOrConfirmation
      : isRecord(tokenOrConfirmation) && typeof tokenOrConfirmation.token === 'string'
        ? tokenOrConfirmation.token
        : ''
  const invalid = (message: string): RuntimeConfirmationResult => ({
    ok: false,
    code: 'vision_runtime_confirm_invalid',
    message,
  })
  if (!token) return invalid('confirmation token is missing')
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1])
    return invalid('confirmation token is malformed')
  const expectedSignature = signPayload(parts[0])
  const actual = Buffer.from(parts[1], 'utf8')
  const expected = Buffer.from(expectedSignature, 'utf8')
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return invalid('confirmation token signature is invalid')
  }
  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
  } catch {
    return invalid('confirmation token payload is invalid')
  }
  if (!isRecord(payload) || payload.v !== 1) return invalid('confirmation token payload is invalid')
  if (
    typeof payload.target !== 'string' ||
    typeof payload.planDigest !== 'string' ||
    typeof payload.iat !== 'number' ||
    !Number.isFinite(payload.iat) ||
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp)
  ) {
    return invalid('confirmation token payload fields are invalid')
  }
  if (
    payload.target !== checkedPlan.plan.target ||
    payload.planDigest !== checkedPlan.plan.planDigest
  ) {
    return invalid('confirmation token does not match target/plan digest')
  }
  const now = toMillis(options.now) ?? Date.now()
  if (now > payload.exp) {
    return {
      ok: false,
      code: 'vision_runtime_confirm_expired',
      message: 'confirmation token has expired; request a fresh plan',
    }
  }
  return {
    ok: true,
    confirmation: {
      token,
      target: checkedPlan.plan.target,
      planDigest: checkedPlan.plan.planDigest,
      issuedAt: new Date(payload.iat).toISOString(),
      expiresAt: new Date(payload.exp).toISOString(),
    },
  }
}

// ---------------------------------------------------------------------------
// Transactional install (tasks 5.9/5.10). Everything network/process/file
// related is restricted to the fixed catalog plan, shared install.lock, and
// the installer-owned versioned runtime directory.
// ---------------------------------------------------------------------------

export const RUNTIME_INSTALL_LOG_FILE = 'runtime-install.log'
export const RUNTIME_FIXED_INDEX_URL = 'https://pypi.org/simple'
export const RUNTIME_VENV_TIMEOUT_MS = 120_000
export const RUNTIME_PIP_TIMEOUT_MS = 1_800_000
export const RUNTIME_VERIFY_TIMEOUT_MS = 120_000
export const RUNTIME_LOCK_TIMEOUT_MS = 5_000
const MAX_COMMAND_OUTPUT_BYTES = 65_536
const INSTALLATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export interface RuntimeInstallProgressEvent {
  target: ManagedRuntimeTarget
  installationId: string
  stage: string
  status: 'running' | 'verified' | 'failed' | 'cancelled'
  message: string
  at: string
}

export interface RuntimeInstallCommandOptions {
  env: NodeJS.ProcessEnv
  cwd: string
  timeoutMs: number
  signal: AbortSignal
}

export interface RuntimeInstallCommandResult {
  code: number | null
  stdout: string
  stderr: string
  signal?: string | null
  aborted?: boolean
}

export type RuntimeInstallCommandRunner = (
  command: string,
  args: string[],
  options: RuntimeInstallCommandOptions,
) => Promise<RuntimeInstallCommandResult>

export interface RuntimeInstallVerifyInput {
  target: ManagedRuntimeTarget
  python: string
  expectedProvider: string
  directory: string
  lockFile: string
  signal: AbortSignal
  timeoutMs: number
}

export type RuntimeInstallVerifier = (
  input: RuntimeInstallVerifyInput,
) => Promise<RuntimeVerifyResult> | RuntimeVerifyResult

export interface RuntimeInstallTransactionOptions {
  sharedRoot: string
  target: ManagedRuntimeTarget
  platform?: RuntimePlatform
  plan?: RuntimeInstallPlan
  confirmation: RuntimeInstallConfirmation | string
  basePython?: string
  run?: RuntimeInstallCommandRunner
  verify?: RuntimeInstallVerifier
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  now?: () => string | number | Date
  lockTimeoutMs?: number
  venvTimeoutMs?: number
  pipTimeoutMs?: number
  verifyTimeoutMs?: number
  generateInstallationId?: () => string
  onProgress?: (event: RuntimeInstallProgressEvent) => void
}

export type RuntimeInstallFailureCode =
  | 'vision_runtime_confirm_invalid'
  | 'vision_runtime_confirm_expired'
  | 'vision_runtime_plan_invalid'
  | 'vision_runtime_unsupported'
  | 'vision_install_busy'
  | 'vision_runtime_state_invalid'
  | 'vision_runtime_install_failed'
  | 'vision_runtime_install_cancelled'
  | 'vision_runtime_verify_failed'

export interface RuntimeInstallSuccess {
  ok: true
  target: ManagedRuntimeTarget
  installationId: string
  directory: string
  python: string
  provider: string
  plan: RuntimeInstallPlan
  pointer: RuntimeVerifiedPointer
  state: RuntimeInstallState
  logPath: string
  progress: RuntimeInstallProgressEvent[]
}

export interface RuntimeInstallFailure {
  ok: false
  code: RuntimeInstallFailureCode
  message: string
  stage: string
  installationId?: string
  details?: Record<string, unknown>
  logPath?: string
  progress: RuntimeInstallProgressEvent[]
}

export type RuntimeInstallResult = RuntimeInstallSuccess | RuntimeInstallFailure

export function runtimeInstallLogPath(sharedRoot: string): string {
  return path.join(path.resolve(sharedRoot), 'vision', RUNTIME_INSTALL_LOG_FILE)
}

export function runtimeInstallDir(
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  installationId: string,
): string {
  return path.join(path.resolve(sharedRoot), 'vision', 'runtimes', target, installationId)
}

export function generateRuntimeInstallationId(): string {
  return 'rt-' + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex')
}

const RUNTIME_ENV_ALLOW: RegExp[] = [
  /^PATH$/i,
  /^HOME$/i,
  /^USERPROFILE$/i,
  /^SYSTEMROOT$/i,
  /^SYSTEMDRIVE$/i,
  /^WINDIR$/i,
  /^TEMP$/i,
  /^TMP$/i,
  /^TMPDIR$/i,
  /^PYTHON[A-Z0-9_]*$/i,
  /^LANG$/i,
  /^LC_[A-Z]*$/i,
  /^USERNAME$/i,
  /^APPDATA$/i,
  /^LOCALAPPDATA$/i,
  /^COMSPEC$/i,
  /^PATHEXT$/i,
  /^NUMBER_OF_PROCESSORS$/i,
  /^PROCESSOR_ARCHITECTURE$/i,
  /^PROGRAMDATA$/i,
  /^PROGRAMFILES$/i,
  /^PROGRAMFILES\(X86\)$/i,
  /^PROGRAMW6432$/i,
  /^HTTP_PROXY$/i,
  /^HTTPS_PROXY$/i,
  /^NO_PROXY$/i,
  /^ALL_PROXY$/i,
  /^REQUESTS_CA_BUNDLE$/i,
  /^SSL_CERT_FILE$/i,
  /^SSL_CERT_DIR$/i,
]

/** Child environment for runtime venv/pip: fixed allow-list, never PIP_* or host tokens. */
export function runtimeInstallEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (RUNTIME_ENV_ALLOW.some((pattern) => pattern.test(key))) out[key] = value
  }
  out.PIP_DISABLE_PIP_VERSION_CHECK = '1'
  out.PYTHONDONTWRITEBYTECODE = '1'
  out.PYTHONIOENCODING = 'utf-8'
  out.PYTHONUTF8 = '1'
  return out
}

function sensitiveEnvValues(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.length < 3) continue
    if (/(TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i.test(key)) out[key] = value
  }
  return out
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function redactRuntimeInstallText(
  input: string,
  secrets: Record<string, string | undefined> = {},
): string {
  let text = String(input ?? '')
  for (const value of Object.values(secrets)) {
    if (typeof value === 'string' && value.length >= 3) {
      text = text.replace(new RegExp(escapeRegExp(value), 'g'), '[redacted]')
    }
  }
  text = text.replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]*@/gi, '$1[redacted]@')
  text = text.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
  text = text.replace(
    /(\b[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH)[A-Z0-9_]*\s*=\s*)([^\s]+)/gi,
    '$1[redacted]',
  )
  text = text.replace(/([?&](?:token|key|secret|password|auth|api_key)=)[^&\s]+/gi, '$1[redacted]')
  text = text.replace(/(--password\s+)(\S+)/gi, '$1[redacted]')
  return text
}

function sanitizeRecordValue(value: unknown): unknown {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(sanitizeRecordValue)
  if (isRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (/(token|secret|password|credential|auth)/i.test(key)) {
        out[key] = '[redacted]'
      } else {
        out[key] = sanitizeRecordValue(item)
      }
    }
    return out
  }
  return value
}

function isoFromNow(nowFn: () => string | number | Date): string {
  const raw = nowFn()
  if (raw instanceof Date) return raw.toISOString()
  if (typeof raw === 'number') return new Date(raw).toISOString()
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString()
}

function nowMillisFrom(options: RuntimeInstallTransactionOptions): number {
  const raw = options.now ? options.now() : Date.now()
  if (raw instanceof Date) return raw.getTime()
  if (typeof raw === 'number') return raw
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : Date.now()
}

function nodePlatformFor(platform: RuntimePlatform): NodeJS.Platform {
  if (platform.startsWith('win32-')) return 'win32'
  if (platform.startsWith('darwin-')) return 'darwin'
  return 'linux'
}

function appendRuntimeLog(
  sharedRoot: string,
  secrets: Record<string, string>,
  nowFn: () => string | number | Date,
  installationId: string,
  stage: string,
  message: string,
): void {
  try {
    const file = runtimeInstallLogPath(sharedRoot)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const clean = redactRuntimeInstallText(message, secrets).replace(/\r?\n/g, ' | ')
    fs.appendFileSync(
      file,
      isoFromNow(nowFn) + ' ' + installationId + ' [' + stage + '] ' + clean + '\n',
      { encoding: 'utf8', mode: 0o600 },
    )
  } catch {
    /* logging must never mask installation state */
  }
}

export function createRuntimeInstallCommandRunner(): RuntimeInstallCommandRunner {
  return async (command, args, options) => {
    const result = await runVisionProcess({
      command,
      args,
      cwd: options.cwd,
      env: options.env,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      logCap: MAX_COMMAND_OUTPUT_BYTES,
      detached: process.platform !== 'win32',
    })
    return {
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      signal: result.signal,
      aborted: result.aborted,
    }
  }
}

function defaultRuntimeVerifier(): RuntimeInstallVerifier {
  return async (input) => {
    if (input.signal.aborted) {
      return {
        ok: false,
        code: 'vision_runtime_verify_failed',
        stage: 'verify',
        target: input.target,
        message: 'verification cancelled',
        details: { target: input.target, reason: 'cancelled' },
        durationMs: 0,
      }
    }
    const runner = createRuntimeInstallCommandRunner()
    return await verifyManagedRuntime({
      target: input.target,
      python: input.python,
      env: process.env,
      timeoutMs: input.timeoutMs,
      runner: async (command, args, opts) => {
        const result = await runner(command, args, {
          env: opts.env,
          cwd: input.directory,
          timeoutMs: opts.timeoutMs,
          signal: input.signal,
        })
        return { exitCode: result.code, stdout: result.stdout, stderr: result.stderr }
      },
    })
  }
}

function planForTransaction(options: RuntimeInstallTransactionOptions): RuntimePlanResult {
  if (options.plan !== undefined) {
    const checked = validateRuntimeInstallPlan(options.plan)
    if (!checked.ok) return checked
    if (checked.plan.target !== options.target) {
      return {
        ok: false,
        code: 'vision_runtime_plan_invalid',
        message: 'plan target does not match requested managed target',
      }
    }
    if (options.platform !== undefined && checked.plan.platform !== options.platform) {
      return {
        ok: false,
        code: 'vision_runtime_plan_invalid',
        message: 'plan platform does not match requested platform',
      }
    }
    return checked
  }
  const platform = options.platform ?? currentPlatform()
  if (!platform) {
    return {
      ok: false,
      code: 'vision_runtime_unsupported',
      message: 'current platform cannot install a managed runtime target',
    }
  }
  return planRuntimeInstall({ target: options.target }, { platform })
}

function buildRequirementsText(plan: RuntimeInstallPlan): string {
  const lines: string[] = [
    '# Fixed runtime wheels selected from the signed catalog/lock (no URLs accepted from requests).',
  ]
  for (const pkg of plan.packages) {
    const requirement = pkg.direct ? pkg.requirement : pkg.name + '==' + pkg.version
    const hashes = pkg.wheels.map((wheel) => ' --hash=sha256:' + wheel.sha256).join('')
    lines.push(requirement + hashes)
  }
  return lines.join('\n') + '\n'
}

function installationReferenced(
  state: RuntimeInstallState,
  installationId: string,
  directory: string,
): boolean {
  const targetPath = path.resolve(directory)
  for (const target of Object.values(state.targets)) {
    for (const pointer of [target?.ready, ...(target?.history ?? [])]) {
      if (!pointer) continue
      if (pointer.installationId === installationId) return true
      if (path.resolve(pointer.directory) === targetPath) return true
    }
  }
  return false
}

function removeStagingDir(
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  installationId: string,
  directory: string,
  state: RuntimeInstallState,
): boolean {
  const expectedParent = path.resolve(path.join(sharedRoot, 'vision', 'runtimes', target))
  const resolved = path.resolve(directory)
  if (path.dirname(resolved) !== expectedParent) return false
  if (path.basename(resolved) !== installationId) return false
  if (!INSTALLATION_ID_RE.test(installationId)) return false
  if (installationReferenced(state, installationId, resolved)) return false
  try {
    if (!fs.existsSync(resolved)) return false
    fs.rmSync(resolved, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

interface RuntimeInstallContext {
  options: RuntimeInstallTransactionOptions
  plan: RuntimeInstallPlan
  nowFn: () => string | number | Date
  childEnv: NodeJS.ProcessEnv
  secrets: Record<string, string>
  progress: RuntimeInstallProgressEvent[]
  sharedRoot: string
  logPath: string
  logger: (installationId: string, stage: string, message: string) => void
  safeProgress: (
    installationId: string,
    stage: string,
    status: RuntimeInstallProgressEvent['status'],
    message: string,
  ) => void
  state: RuntimeInstallState
  installationId: string
  directory: string
  python: string
  basePython: string
  record: RuntimeInstallRecord | null
  run?: RuntimeInstallCommandRunner
  signal?: AbortSignal
}

function installFailureResult(
  progress: RuntimeInstallProgressEvent[],
  code: RuntimeInstallFailureCode,
  stage: string,
  message: string,
  extra: { installationId?: string; details?: Record<string, unknown>; logPath?: string } = {},
): RuntimeInstallFailure {
  return {
    ok: false,
    code,
    stage,
    message,
    progress: [...progress],
    ...extra,
  }
}

function runtimeFailure(
  ctx: RuntimeInstallContext,
  code: RuntimeInstallFailureCode,
  stage: string,
  message: string,
  extra: { installationId?: string; details?: Record<string, unknown>; logPath?: string } = {},
): RuntimeInstallFailure {
  return installFailureResult(ctx.progress, code, stage, message, extra)
}

function cancelRuntimeInstall(ctx: RuntimeInstallContext, message: string): RuntimeInstallFailure {
  return finishRuntimeInstallFailure(
    ctx,
    'vision_runtime_install_cancelled',
    'cancelled',
    message,
    { status: 'cancelled' },
  )
}

function resolveInstallPlan(
  options: RuntimeInstallTransactionOptions,
  progress: RuntimeInstallProgressEvent[],
): { plan: RuntimeInstallPlan } | { failure: RuntimeInstallFailure } {
  if (!options.sharedRoot || typeof options.sharedRoot !== 'string') {
    return {
      failure: installFailureResult(
        progress,
        'vision_runtime_plan_invalid',
        'config',
        'sharedRoot is required',
      ),
    }
  }
  const planned = planForTransaction(options)
  if (!planned.ok) {
    const code = (
      ['vision_runtime_unsupported', 'vision_runtime_plan_invalid'].includes(planned.code)
        ? planned.code
        : 'vision_runtime_plan_invalid'
    ) as RuntimeInstallFailureCode
    return { failure: installFailureResult(progress, code, 'plan', planned.message) }
  }
  const plan = planned.plan
  const confirmation = verifyRuntimeInstallConfirmation(options.confirmation, plan, {
    now: nowMillisFrom(options),
  })
  if (!confirmation.ok) {
    return {
      failure: installFailureResult(
        progress,
        confirmation.code,
        'confirmation',
        confirmation.message,
      ),
    }
  }
  if (options.signal?.aborted) {
    return {
      failure: installFailureResult(
        progress,
        'vision_runtime_install_cancelled',
        'cancelled',
        'runtime install cancelled before start',
      ),
    }
  }
  return { plan }
}

async function acquireRuntimeInstallLock(
  options: RuntimeInstallTransactionOptions,
  progress: RuntimeInstallProgressEvent[],
  sharedRoot: string,
): Promise<{ lock: SharedVisionLockHandle } | { failure: RuntimeInstallFailure }> {
  try {
    const lock = await acquireSharedVisionLock(sharedRoot, {
      timeoutMs: options.lockTimeoutMs ?? RUNTIME_LOCK_TIMEOUT_MS,
      env: options.env,
    })
    return { lock }
  } catch (error) {
    if (
      error instanceof SharedLockError ||
      (error as { code?: string }).code === 'vision_install_busy'
    ) {
      return {
        failure: installFailureResult(
          progress,
          'vision_install_busy',
          'lock',
          error instanceof Error ? error.message : String(error),
          {
            details: error instanceof SharedLockError ? error.details : { reason: 'lock_busy' },
          },
        ),
      }
    }
    return {
      failure: installFailureResult(
        progress,
        'vision_runtime_install_failed',
        'lock',
        'failed to acquire shared runtime install lock',
        { details: { reason: 'lock_failed' } },
      ),
    }
  }
}

function createRuntimeInstallContext(
  options: RuntimeInstallTransactionOptions,
  plan: RuntimeInstallPlan,
  nowFn: () => string | number | Date,
  childEnv: NodeJS.ProcessEnv,
  secrets: Record<string, string>,
  progress: RuntimeInstallProgressEvent[],
  sharedRoot: string,
): RuntimeInstallContext {
  return {
    options,
    plan,
    nowFn,
    childEnv,
    secrets,
    progress,
    sharedRoot,
    logPath: runtimeInstallLogPath(sharedRoot),
    logger: (installationId: string, stage: string, message: string): void => {
      appendRuntimeLog(sharedRoot, secrets, nowFn, installationId, stage, message)
    },
    safeProgress: (
      installationId: string,
      stage: string,
      status: RuntimeInstallProgressEvent['status'],
      message: string,
    ): void => {
      const clean = redactRuntimeInstallText(message, secrets)
      const event: RuntimeInstallProgressEvent = {
        target: plan.target,
        installationId,
        stage,
        status,
        message: clean,
        at: isoFromNow(nowFn),
      }
      progress.push(event)
      try {
        options.onProgress?.(event)
      } catch {
        /* progress consumers must not break the transaction */
      }
    },
    state: createEmptyRuntimeState(nowFn()),
    installationId: '',
    directory: '',
    python: '',
    basePython: '',
    record: null,
  }
}

function runtimeRun(ctx: RuntimeInstallContext): RuntimeInstallCommandRunner {
  ctx.run ??= ctx.options.run ?? createRuntimeInstallCommandRunner()
  return ctx.run
}

function runtimeSignal(ctx: RuntimeInstallContext): AbortSignal {
  ctx.signal ??= ctx.options.signal ?? new AbortController().signal
  return ctx.signal
}

function persistRuntimeRecord(
  ctx: RuntimeInstallContext,
  patch: Partial<RuntimeInstallRecord>,
): boolean {
  if (!ctx.record) return false
  ctx.record = { ...ctx.record, ...patch }
  ctx.state = upsertInstallationRecord(ctx.state, ctx.record)
  const written = writeRuntimeInstallState(ctx.sharedRoot, ctx.state)
  if (!written.ok) return false
  ctx.state = written.state
  return true
}

function finishRuntimeInstallFailure(
  ctx: RuntimeInstallContext,
  code: RuntimeInstallFailureCode,
  stage: string,
  message: string,
  opts: {
    status?: 'failed' | 'cancelled'
    errorCode?: string
    details?: Record<string, unknown>
  } = {},
): RuntimeInstallFailure {
  const cleanMessage = redactRuntimeInstallText(message, ctx.secrets)
  const status = opts.status ?? 'failed'
  const finishedAt = isoFromNow(ctx.nowFn)
  const removed = removeStagingDir(
    ctx.sharedRoot,
    ctx.plan.target,
    ctx.installationId,
    ctx.directory,
    ctx.state,
  )
  if (ctx.record) {
    const cleanDetails = opts.details
      ? (sanitizeRecordValue(opts.details) as Record<string, unknown>)
      : undefined
    ctx.record = {
      ...ctx.record,
      status,
      stage,
      finishedAt,
      error:
        status === 'cancelled'
          ? null
          : {
              code: opts.errorCode ?? code,
              stage,
              message: cleanMessage,
              retryable: true,
              details: cleanDetails,
            },
      removedAt: removed ? finishedAt : (ctx.record.removedAt ?? null),
    }
    ctx.state = upsertInstallationRecord(ctx.state, ctx.record)
    writeRuntimeInstallState(ctx.sharedRoot, ctx.state)
  }
  ctx.logger(ctx.installationId || 'unknown', stage, cleanMessage)
  ctx.safeProgress(ctx.installationId || 'unknown', stage, status, cleanMessage)
  return runtimeFailure(ctx, code, stage, cleanMessage, {
    installationId: ctx.installationId || undefined,
    details: opts.details,
    logPath: ctx.logPath,
  })
}

function initializeRuntimeInstall(ctx: RuntimeInstallContext): RuntimeInstallFailure | null {
  const stateRead = readRuntimeInstallState(ctx.sharedRoot)
  if (!stateRead.ok) {
    return runtimeFailure(ctx, 'vision_runtime_state_invalid', 'state', stateRead.message)
  }
  ctx.state = stateRead.state
  const idFactory = ctx.options.generateInstallationId ?? generateRuntimeInstallationId
  ctx.installationId = idFactory()
  if (!INSTALLATION_ID_RE.test(ctx.installationId)) {
    return runtimeFailure(
      ctx,
      'vision_runtime_install_failed',
      'staging',
      'generated installation id is invalid',
      { details: { reason: 'installation_id_invalid' } },
    )
  }
  ctx.directory = runtimeInstallDir(ctx.sharedRoot, ctx.plan.target, ctx.installationId)
  const existingEntry = ctx.state.targets[ctx.plan.target]?.installations?.[ctx.installationId]
  if (existingEntry || fs.existsSync(ctx.directory)) {
    return runtimeFailure(
      ctx,
      'vision_runtime_install_failed',
      'staging',
      'installation id already exists',
      {
        installationId: ctx.installationId,
        details: { reason: 'duplicate_installation_id' },
      },
    )
  }
  const startedAt = isoFromNow(ctx.nowFn)
  ctx.record = {
    installationId: ctx.installationId,
    target: ctx.plan.target,
    directory: ctx.directory,
    status: 'staged',
    stage: 'staging',
    startedAt,
    finishedAt: null,
    lockFile: ctx.plan.lock.file,
    lockSha256: ctx.plan.lock.sha256,
    planDigest: ctx.plan.planDigest,
    error: null,
    logPath: ctx.logPath,
  }
  if (!persistRuntimeRecord(ctx, {})) {
    return runtimeFailure(
      ctx,
      'vision_runtime_state_invalid',
      'state',
      'cannot persist staged runtime installation state',
      { installationId: ctx.installationId },
    )
  }
  fs.mkdirSync(ctx.directory, { recursive: true })
  ctx.logger(
    ctx.installationId,
    'staging',
    'staged runtime install for target ' + ctx.plan.target + ' on ' + ctx.plan.platform,
  )
  ctx.safeProgress(
    ctx.installationId,
    'staging',
    'running',
    'staged ' + ctx.plan.target + ' installation ' + ctx.installationId,
  )
  return null
}

async function discoverRuntimeBasePython(
  ctx: RuntimeInstallContext,
): Promise<RuntimeInstallFailure | null> {
  let basePython = ctx.options.basePython?.trim() ?? ''
  if (!basePython) {
    try {
      const detection = await discoverPython({
        run: async (command, args, probeOptions = {}) => {
          const result = await (ctx.options.run ?? createRuntimeInstallCommandRunner())(
            command,
            args,
            {
              env: probeOptions.env ?? ctx.childEnv,
              cwd: probeOptions.cwd ?? ctx.directory,
              timeoutMs: probeOptions.timeoutMs ?? 15_000,
              signal: ctx.options.signal ?? new AbortController().signal,
            },
          )
          return { code: result.code, stdout: result.stdout, stderr: result.stderr }
        },
        values: { python: '', venv: '', backend: 'onnxruntime' },
        env: ctx.childEnv,
        platform: nodePlatformFor(ctx.plan.platform),
        timeoutMs: 15_000,
      })
      basePython = detection.interpreter
    } catch (error) {
      return finishRuntimeInstallFailure(
        ctx,
        'vision_runtime_install_failed',
        'creating_venv',
        'managed Python 3.11-3.13 is unavailable',
        {
          details: {
            reason: 'python_missing',
            message: error instanceof Error ? error.message : String(error),
          },
        },
      )
    }
  }
  if (ctx.options.signal?.aborted) {
    return cancelRuntimeInstall(ctx, 'runtime install cancelled')
  }
  ctx.basePython = basePython
  return null
}

async function createRuntimeVenv(
  ctx: RuntimeInstallContext,
): Promise<RuntimeInstallFailure | null> {
  if (!persistRuntimeRecord(ctx, { stage: 'creating_venv' })) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_state_invalid',
      'state',
      'cannot persist runtime installation stage',
    )
  }
  ctx.logger(
    ctx.installationId,
    'creating_venv',
    'creating isolated runtime venv at ' + ctx.directory,
  )
  ctx.safeProgress(ctx.installationId, 'creating_venv', 'running', 'creating isolated runtime venv')
  const nodePlatform = nodePlatformFor(ctx.plan.platform)
  ctx.python = venvPythonPath(ctx.directory, nodePlatform)
  const run = runtimeRun(ctx)
  const signal = runtimeSignal(ctx)
  let venvResult: RuntimeInstallCommandResult
  try {
    venvResult = await run(ctx.basePython, ['-m', 'venv', ctx.directory], {
      env: ctx.childEnv,
      cwd: ctx.directory,
      timeoutMs: ctx.options.venvTimeoutMs ?? RUNTIME_VENV_TIMEOUT_MS,
      signal,
    })
  } catch (error) {
    if (signal.aborted) {
      return cancelRuntimeInstall(ctx, 'runtime install cancelled while creating venv')
    }
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_install_failed',
      'creating_venv',
      'failed to create runtime venv: ' + (error instanceof Error ? error.message : String(error)),
    )
  }
  if (signal.aborted) {
    return cancelRuntimeInstall(ctx, 'runtime install cancelled while creating venv')
  }
  if (venvResult.code !== 0) {
    const raw = redactRuntimeInstallText(
      venvResult.stdout + '\n' + venvResult.stderr,
      ctx.secrets,
    ).slice(-1500)
    ctx.logger(ctx.installationId, 'creating_venv', 'venv creation failed: ' + raw)
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_install_failed',
      'creating_venv',
      'failed to create managed runtime venv',
      {
        details: { reason: 'venv_failed', exitCode: venvResult.code, logTail: raw },
      },
    )
  }
  if (!fs.existsSync(ctx.python)) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_install_failed',
      'creating_venv',
      'runtime venv did not create the expected Python interpreter',
      {
        details: { reason: 'venv_python_missing', expected: ctx.python },
      },
    )
  }
  return null
}

function pipFailureHint(rawOut: string, rawErr: string): string {
  return /hash mismatch/i.test(rawErr)
    ? 'hash_mismatch'
    : /could not find a version|no matching distribution/i.test(rawErr + rawOut)
      ? 'missing_wheel'
      : 'pip_failed'
}

function handlePipFailure(
  ctx: RuntimeInstallContext,
  pipResult: RuntimeInstallCommandResult,
): RuntimeInstallFailure {
  const rawOut = redactRuntimeInstallText(pipResult.stdout, ctx.secrets)
  const rawErr = redactRuntimeInstallText(pipResult.stderr, ctx.secrets)
  ctx.logger(
    ctx.installationId,
    'installing',
    'pip failed (exit ' + String(pipResult.code) + '):\n' + rawOut + '\n' + rawErr,
  )
  const hint = pipFailureHint(rawOut, rawErr)
  return finishRuntimeInstallFailure(
    ctx,
    'vision_runtime_install_failed',
    'installing',
    'pip install failed: ' + hint,
    {
      details: {
        reason: hint,
        exitCode: pipResult.code,
        logTail: (rawOut + '\n' + rawErr).trim().slice(-1500),
      },
    },
  )
}

async function installRuntimeWheels(
  ctx: RuntimeInstallContext,
): Promise<RuntimeInstallFailure | null> {
  const requirementsFile = path.join(ctx.directory, 'requirements-runtime.txt')
  fs.writeFileSync(requirementsFile, buildRequirementsText(ctx.plan), {
    encoding: 'utf8',
    mode: 0o600,
  })
  if (!persistRuntimeRecord(ctx, { stage: 'installing' })) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_state_invalid',
      'state',
      'cannot persist runtime installation stage',
    )
  }
  ctx.logger(
    ctx.installationId,
    'installing',
    'pip install from fixed index ' + RUNTIME_FIXED_INDEX_URL + ' with hashes',
  )
  ctx.safeProgress(
    ctx.installationId,
    'installing',
    'running',
    'installing locked wheels from fixed official index',
  )
  const pipArgs = [
    ctx.python,
    '-m',
    'pip',
    'install',
    '--isolated',
    '--disable-pip-version-check',
    '--no-input',
    '--index-url',
    RUNTIME_FIXED_INDEX_URL,
    '--only-binary=:all:',
    '--require-hashes',
    '-r',
    requirementsFile,
  ]
  const run = runtimeRun(ctx)
  const signal = runtimeSignal(ctx)
  let pipResult: RuntimeInstallCommandResult
  try {
    pipResult = await run(pipArgs[0], pipArgs.slice(1), {
      env: ctx.childEnv,
      cwd: ctx.directory,
      timeoutMs: ctx.options.pipTimeoutMs ?? RUNTIME_PIP_TIMEOUT_MS,
      signal,
    })
  } catch (error) {
    if (signal.aborted) {
      return cancelRuntimeInstall(ctx, 'runtime install cancelled while installing wheels')
    }
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_install_failed',
      'installing',
      'pip install failed: ' + (error instanceof Error ? error.message : String(error)),
    )
  }
  if (signal.aborted) {
    return cancelRuntimeInstall(ctx, 'runtime install cancelled while installing wheels')
  }
  if (pipResult.code !== 0) return handlePipFailure(ctx, pipResult)
  return null
}

type VerifierOutcome =
  | { failed: true; failure: RuntimeInstallFailure }
  | { failed: false; verification: RuntimeVerifyResult }

async function runRuntimeVerifier(ctx: RuntimeInstallContext): Promise<VerifierOutcome> {
  if (!persistRuntimeRecord(ctx, { stage: 'verifying' })) {
    return {
      failed: true,
      failure: finishRuntimeInstallFailure(
        ctx,
        'vision_runtime_state_invalid',
        'state',
        'cannot persist runtime installation stage',
      ),
    }
  }
  ctx.logger(
    ctx.installationId,
    'verifying',
    'running strict runtime smoke with expected provider ' + ctx.plan.provider,
  )
  ctx.safeProgress(
    ctx.installationId,
    'verifying',
    'running',
    'verifying real execution with ' + ctx.plan.provider,
  )
  const verifyFn = ctx.options.verify ?? defaultRuntimeVerifier()
  const signal = runtimeSignal(ctx)
  let verification: RuntimeVerifyResult
  try {
    verification = await verifyFn({
      target: ctx.plan.target,
      python: ctx.python,
      expectedProvider: ctx.plan.provider,
      directory: ctx.directory,
      lockFile: ctx.plan.lock.file,
      signal,
      timeoutMs: ctx.options.verifyTimeoutMs ?? RUNTIME_VERIFY_TIMEOUT_MS,
    })
  } catch (error) {
    if (signal.aborted) {
      return {
        failed: true,
        failure: cancelRuntimeInstall(ctx, 'runtime install cancelled during verification'),
      }
    }
    const message = redactRuntimeInstallText(
      error instanceof Error ? error.message : String(error),
      ctx.secrets,
    )
    return {
      failed: true,
      failure: finishRuntimeInstallFailure(
        ctx,
        'vision_runtime_verify_failed',
        'verify',
        'runtime verification failed: ' + message,
        { details: { reason: 'verifier_error' } },
      ),
    }
  }
  if (signal.aborted) {
    return {
      failed: true,
      failure: cancelRuntimeInstall(ctx, 'runtime install cancelled during verification'),
    }
  }
  return { failed: false, verification }
}

function rejectInvalidVerification(
  ctx: RuntimeInstallContext,
  rawResult: Record<string, unknown>,
): RuntimeInstallFailure | null {
  const verifyOk = rawResult.ok === true
  const actualProvider =
    verifyOk && typeof rawResult.provider === 'string' ? rawResult.provider : ''
  const actualOutputs = verifyOk && Array.isArray(rawResult.outputs) ? rawResult.outputs : null
  const finiteOutputs =
    verifyOk &&
    rawResult.finite === true &&
    actualOutputs !== null &&
    actualOutputs.length > 0 &&
    actualOutputs.every((value: unknown) => typeof value === 'number' && Number.isFinite(value))
  if (verifyOk && actualProvider === ctx.plan.provider && finiteOutputs) return null
  const reason = !verifyOk
    ? typeof rawResult.code === 'string'
      ? rawResult.code
      : 'verify_failed'
    : actualProvider !== ctx.plan.provider
      ? 'provider_mismatch'
      : 'nonfinite_output'
  const rawMessage =
    typeof rawResult.message === 'string'
      ? rawResult.message
      : 'runtime verification did not prove expected provider and finite outputs'
  const cleanMessage = redactRuntimeInstallText(rawMessage, ctx.secrets)
  ctx.logger(
    ctx.installationId,
    'verify',
    'verification rejected (' + reason + '): ' + cleanMessage,
  )
  const rawDetails = isRecord(rawResult.details) ? rawResult.details : {}
  return finishRuntimeInstallFailure(ctx, 'vision_runtime_verify_failed', 'verify', cleanMessage, {
    details: {
      ...(sanitizeRecordValue(rawDetails) as Record<string, unknown>),
      reason,
      expectedProvider: ctx.plan.provider,
      actualProviders: rawResult.actualProviders,
    },
  })
}

type VerificationVersionKey = 'opencvVersion' | 'numpyVersion' | 'ortVersion'

function validateVerificationVersion(
  ctx: RuntimeInstallContext,
  rawResult: Record<string, unknown>,
  rawVerification: Record<string, unknown>,
  expectedVersions: Record<VerificationVersionKey, string>,
  key: VerificationVersionKey,
): RuntimeInstallFailure | null {
  const actual = rawResult[key]
  const expected = expectedVersions[key]
  if (!expected || typeof actual !== 'string' || !actual.trim()) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_verify_failed',
      'verify',
      'runtime verification result missing ' + key,
      {
        details: {
          reason: 'missing_verification_versions',
          field: key,
          expectedProvider: ctx.plan.provider,
        },
      },
    )
  }
  if (actual.trim() !== expected) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_verify_failed',
      'verify',
      'runtime verification ' + key + ' mismatch: expected ' + expected + ', got ' + actual,
      {
        details: {
          reason: 'version_mismatch',
          field: key,
          expectedVersion: expected,
          actualVersion: redactRuntimeInstallText(actual, ctx.secrets),
          expectedProvider: ctx.plan.provider,
        },
      },
    )
  }
  const verifiedValue = rawVerification[key]
  if (typeof verifiedValue !== 'string' || verifiedValue.trim() !== actual.trim()) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_verify_failed',
      'verify',
      'runtime verification details disagree on ' + key,
      {
        details: {
          reason: 'verification_mismatch',
          field: key,
          expectedVersion: expected,
          expectedProvider: ctx.plan.provider,
        },
      },
    )
  }
  return null
}

function validateVerificationVersions(
  ctx: RuntimeInstallContext,
  rawResult: Record<string, unknown>,
): RuntimeInstallFailure | null {
  const expectedVersions = {
    opencvVersion:
      ctx.plan.packages.find((pkg) => pkg.name === 'opencv-python-headless')?.version ?? '',
    numpyVersion: ctx.plan.packages.find((pkg) => pkg.name === 'numpy')?.version ?? '',
    ortVersion: ctx.plan.package.version,
  }
  const rawVerification = isRecord(rawResult.verification) ? rawResult.verification : null
  if (!rawVerification) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_verify_failed',
      'verify',
      'runtime verification result missing verification details',
      {
        details: { reason: 'missing_verification', expectedProvider: ctx.plan.provider },
      },
    )
  }
  for (const key of ['opencvVersion', 'numpyVersion', 'ortVersion'] as const) {
    const failure = validateVerificationVersion(
      ctx,
      rawResult,
      rawVerification,
      expectedVersions,
      key,
    )
    if (failure) return failure
  }
  return null
}

function buildNormalizedVerification(
  plan: RuntimeInstallPlan,
  provider: string,
  success: RuntimeVerifySuccess,
): Record<string, unknown> {
  return {
    scope: 'runtime-smoke',
    level: 'verified',
    target: plan.target,
    provider,
    expectedProvider: plan.provider,
    actualProviders: Array.isArray(success.actualProviders)
      ? [...success.actualProviders]
      : [provider],
    availableProviders: Array.isArray(success.availableProviders)
      ? [...success.availableProviders]
      : [],
    ortVersion: success.ortVersion,
    opencvVersion: success.opencvVersion,
    ...(typeof success.cv2Version === 'string' && success.cv2Version.trim()
      ? { cv2Version: success.cv2Version }
      : {}),
    numpyVersion: success.numpyVersion,
    modelSha256: success.modelSha256,
    modelBytes: success.modelBytes,
    strictFallbackDisabled: success.strictFallbackDisabled === true,
    limitations: Array.isArray(success.limitations) ? [...success.limitations] : [],
    verified: true,
  }
}

function buildVerifiedPointer(
  ctx: RuntimeInstallContext,
  success: RuntimeVerifySuccess,
  provider: string,
  normalizedVerification: Record<string, unknown>,
  verifiedAt: string,
): RuntimeVerifiedPointer {
  return {
    installationId: ctx.installationId,
    target: ctx.plan.target,
    directory: ctx.directory,
    python: ctx.python,
    provider,
    engine: 'onnxruntime',
    verifiedAt,
    supportLevel: ctx.plan.supportLevel,
    ortVersion: success.ortVersion,
    opencvVersion: success.opencvVersion,
    ...(typeof success.cv2Version === 'string' && success.cv2Version.trim()
      ? { cv2Version: success.cv2Version }
      : {}),
    numpyVersion: success.numpyVersion,
    modelSha256: success.modelSha256,
    modelBytes: success.modelBytes,
    lockFile: ctx.plan.lock.file,
    lockSha256: ctx.plan.lock.sha256,
    packages: Object.fromEntries(ctx.plan.packages.map((pkg) => [pkg.name, pkg.version])),
    verification: normalizedVerification,
  }
}

function publishVerifiedRuntime(
  ctx: RuntimeInstallContext,
  success: RuntimeVerifySuccess,
): RuntimeInstallSuccess | RuntimeInstallFailure {
  const verifiedAt = isoFromNow(ctx.nowFn)
  const provider = success.provider
  const normalizedVerification = buildNormalizedVerification(ctx.plan, provider, success)
  const pointer = buildVerifiedPointer(ctx, success, provider, normalizedVerification, verifiedAt)
  ctx.logger(
    ctx.installationId,
    'publishing',
    'all smoke checks passed; publishing verified pointer for ' + ctx.plan.target,
  )
  ctx.state = publishReadyPointer(ctx.state, pointer)
  const published = writeRuntimeInstallState(ctx.sharedRoot, ctx.state)
  if (!published.ok) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_state_invalid',
      'state',
      'cannot publish verified runtime state: ' + published.message,
    )
  }
  ctx.state = published.state
  ctx.logger(
    ctx.installationId,
    'verified',
    'managed runtime ' + ctx.plan.target + ' verified with ' + provider,
  )
  ctx.safeProgress(
    ctx.installationId,
    'verified',
    'verified',
    'verified ' + ctx.plan.target + ' runtime with ' + provider,
  )
  return {
    ok: true,
    target: ctx.plan.target,
    installationId: ctx.installationId,
    directory: ctx.directory,
    python: ctx.python,
    provider,
    plan: ctx.plan,
    pointer,
    state: ctx.state,
    logPath: ctx.logPath,
    progress: [...ctx.progress],
  }
}

async function verifyRuntimeInstallation(
  ctx: RuntimeInstallContext,
): Promise<RuntimeInstallFailure | RuntimeInstallSuccess> {
  const outcome = await runRuntimeVerifier(ctx)
  if (outcome.failed) return outcome.failure
  const rawResult = outcome.verification as unknown as Record<string, unknown>
  const invalid = rejectInvalidVerification(ctx, rawResult)
  if (invalid) return invalid
  const versionsFailure = validateVerificationVersions(ctx, rawResult)
  if (versionsFailure) return versionsFailure
  return publishVerifiedRuntime(ctx, outcome.verification as RuntimeVerifySuccess)
}

export async function installManagedRuntime(
  options: RuntimeInstallTransactionOptions,
): Promise<RuntimeInstallResult> {
  const nowFn = options.now ?? (() => Date.now())
  const baseEnv = options.env ?? process.env
  const childEnv = runtimeInstallEnv(baseEnv)
  const secrets = sensitiveEnvValues(baseEnv)
  const progress: RuntimeInstallProgressEvent[] = []

  const resolved = resolveInstallPlan(options, progress)
  if ('failure' in resolved) return resolved.failure
  const plan = resolved.plan
  const sharedRoot = path.resolve(options.sharedRoot)
  const acquired = await acquireRuntimeInstallLock(options, progress, sharedRoot)
  if ('failure' in acquired) return acquired.failure
  const lock = acquired.lock
  const ctx = createRuntimeInstallContext(
    options,
    plan,
    nowFn,
    childEnv,
    secrets,
    progress,
    sharedRoot,
  )
  try {
    const initFailure = initializeRuntimeInstall(ctx)
    if (initFailure) return initFailure
    if (ctx.options.signal?.aborted) {
      return cancelRuntimeInstall(ctx, 'runtime install cancelled')
    }
    const baseFailure = await discoverRuntimeBasePython(ctx)
    if (baseFailure) return baseFailure
    const venvFailure = await createRuntimeVenv(ctx)
    if (venvFailure) return venvFailure
    const pipFailure = await installRuntimeWheels(ctx)
    if (pipFailure) return pipFailure
    return await verifyRuntimeInstallation(ctx)
  } catch (error) {
    return finishRuntimeInstallFailure(
      ctx,
      'vision_runtime_install_failed',
      'install',
      'unexpected runtime install failure: ' +
        (error instanceof Error ? error.message : String(error)),
    )
  } finally {
    try {
      lock?.release()
    } catch {
      /* lock release is best effort */
    }
  }
}

// ---------------------------------------------------------------------------
// Lifecycle removal (tasks 5.11/5.12). Only plugin-owned, versioned runtime
// directories for managed targets can be removed; default OpenCV/custom venvs
// and paths outside `<shared>/vision/runtimes/<target>/<id>/` are never touched.
// ---------------------------------------------------------------------------

export interface RuntimeRemoveOptions {
  sharedRoot: string
  target: ManagedRuntimeTarget
  installationId?: string
  /** Targets currently selected/used by active profiles or workers. */
  activeTargets?: readonly ManagedRuntimeTarget[]
  /** Installation ids currently selected/used. */
  activeInstallations?: readonly string[]
  /** Targets with in-flight installs/inference leases. */
  inFlightTargets?: readonly ManagedRuntimeTarget[]
  /** In-flight installation ids; any non-empty value blocks removal conservatively. */
  inFlightInstallations?: readonly string[]
  env?: NodeJS.ProcessEnv
  now?: () => string | number | Date
  lockTimeoutMs?: number
}

export type RuntimeRemoveFailureCode =
  | 'vision_runtime_unsupported'
  | 'vision_runtime_plan_invalid'
  | 'vision_install_busy'
  | 'vision_runtime_state_invalid'
  | 'vision_runtime_active'
  | 'vision_runtime_in_progress'
  | 'vision_runtime_remove_unsafe'
  | 'vision_runtime_remove_not_found'
  | 'vision_runtime_install_failed'

export interface RuntimeRemoveSuccess {
  ok: true
  target: ManagedRuntimeTarget
  removedInstallationIds: string[]
  removedDirectories: string[]
  state: RuntimeInstallState
  logPath: string
}

export interface RuntimeRemoveFailure {
  ok: false
  code: RuntimeRemoveFailureCode
  message: string
  stage: string
  details?: Record<string, unknown>
}

export type RuntimeRemoveResult = RuntimeRemoveSuccess | RuntimeRemoveFailure

const REMOVE_OPTION_KEYS = new Set([
  'sharedRoot',
  'target',
  'installationId',
  'activeTargets',
  'activeInstallations',
  'inFlightTargets',
  'inFlightInstallations',
  'env',
  'now',
  'lockTimeoutMs',
])

function stringArrayField(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function targetArrayField(value: unknown): ManagedRuntimeTarget[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (item): item is ManagedRuntimeTarget =>
      typeof item === 'string' && (MANAGED_RUNTIME_TARGETS as readonly string[]).includes(item),
  )
}

interface RemoveRequestState {
  target: ManagedRuntimeTarget
  sharedRoot: string
  activeInstallations: string[]
}

interface RemovalPlan {
  installations: Record<string, RuntimeInstallRecord>
  ids: Set<string>
  ready?: RuntimeVerifiedPointer
  history: RuntimeVerifiedPointer[]
}

function removeFailure(
  code: RuntimeRemoveFailureCode,
  stage: string,
  message: string,
  details?: Record<string, unknown>,
): RuntimeRemoveFailure {
  return { ok: false, code, stage, message, details }
}

function validateRemoveRequest(
  options: RuntimeRemoveOptions,
): RemoveRequestState | RuntimeRemoveFailure {
  if (!isRecord(options)) {
    return removeFailure(
      'vision_runtime_plan_invalid',
      'config',
      'remove request must be an object',
    )
  }
  const unknownKeys = Object.keys(options as unknown as Record<string, unknown>).filter(
    (key) => !REMOVE_OPTION_KEYS.has(key),
  )
  if (unknownKeys.length > 0) {
    return removeFailure(
      'vision_runtime_plan_invalid',
      'config',
      'remove request has unsupported field: ' + unknownKeys[0],
    )
  }
  if (
    typeof options.target !== 'string' ||
    !(MANAGED_RUNTIME_TARGETS as readonly string[]).includes(options.target)
  ) {
    return removeFailure(
      'vision_runtime_unsupported',
      'config',
      'remove target must be a managed runtime target id',
    )
  }
  const target = options.target as ManagedRuntimeTarget
  if (!options.sharedRoot || typeof options.sharedRoot !== 'string') {
    return removeFailure('vision_runtime_plan_invalid', 'config', 'sharedRoot is required')
  }
  if (options.installationId !== undefined) {
    if (
      typeof options.installationId !== 'string' ||
      !INSTALLATION_ID_RE.test(options.installationId)
    ) {
      return removeFailure('vision_runtime_plan_invalid', 'config', 'installationId is invalid')
    }
  }
  const activeTargets = targetArrayField(options.activeTargets)
  const activeInstallations = stringArrayField(options.activeInstallations)
  const inFlightTargets = targetArrayField(options.inFlightTargets)
  const inFlightInstallations = stringArrayField(options.inFlightInstallations)
  if (activeTargets.includes(target)) {
    return removeFailure(
      'vision_runtime_active',
      'remove',
      'managed runtime target is active; switch away before removing it',
      { target },
    )
  }
  if (inFlightTargets.includes(target) || inFlightInstallations.length > 0) {
    return removeFailure(
      'vision_runtime_in_progress',
      'remove',
      'managed runtime target has an in-flight installation or reference',
      { target },
    )
  }
  return { target, sharedRoot: options.sharedRoot, activeInstallations }
}

async function acquireRemoveLock(
  options: RuntimeRemoveOptions,
  sharedRoot: string,
): Promise<{ lock: SharedVisionLockHandle } | { failure: RuntimeRemoveFailure }> {
  try {
    const lock = await acquireSharedVisionLock(sharedRoot, {
      timeoutMs: options.lockTimeoutMs ?? RUNTIME_LOCK_TIMEOUT_MS,
      env: options.env,
    })
    return { lock }
  } catch (error) {
    if (
      error instanceof SharedLockError ||
      (error as { code?: string }).code === 'vision_install_busy'
    ) {
      return {
        failure: removeFailure(
          'vision_install_busy',
          'lock',
          error instanceof Error ? error.message : String(error),
          {
            ...(error instanceof SharedLockError ? error.details : { reason: 'lock_busy' }),
          },
        ),
      }
    }
    return {
      failure: removeFailure(
        'vision_runtime_install_failed',
        'lock',
        'failed to acquire shared runtime lock for removal',
      ),
    }
  }
}

function resolveRemovalPlan(
  options: RuntimeRemoveOptions,
  target: ManagedRuntimeTarget,
  state: RuntimeInstallState,
  activeInstallations: string[],
): RemovalPlan | RuntimeRemoveFailure {
  const targetState = state.targets[target]
  const installations = targetState?.installations ?? {}
  if (
    Object.values(installations).some(
      (record) => record.target === target && record.status === 'staged',
    )
  ) {
    return removeFailure(
      'vision_runtime_in_progress',
      'remove',
      'managed runtime target has a staged installation in progress',
      { target },
    )
  }
  const requestedId = options.installationId
  const ready = targetState?.ready
  const history = targetState?.history ?? []
  const ids = new Set<string>()
  if (requestedId !== undefined) {
    ids.add(requestedId)
    if (ready?.installationId === requestedId) {
      /* already included */
    }
  } else {
    if (ready?.installationId) ids.add(ready.installationId)
    for (const pointer of history) ids.add(pointer.installationId)
    for (const id of Object.keys(installations)) ids.add(id)
  }
  if (ids.size === 0) {
    return removeFailure(
      'vision_runtime_remove_not_found',
      'remove',
      'no managed runtime installation found to remove',
      { target },
    )
  }
  if (requestedId !== undefined && activeInstallations.includes(requestedId)) {
    return removeFailure(
      'vision_runtime_active',
      'remove',
      'managed runtime installation is active; switch away before removing it',
      { target, installationId: requestedId },
    )
  }
  if (requestedId === undefined && activeInstallations.some((id) => ids.has(id))) {
    return removeFailure(
      'vision_runtime_active',
      'remove',
      'managed runtime target has an active installation',
      { target },
    )
  }
  return { installations, ids, ready, history }
}

function expectedRemovalDir(
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  expectedParent: string,
  id: string,
): string | null {
  if (!INSTALLATION_ID_RE.test(id)) return null
  const expected = path.resolve(runtimeInstallDir(sharedRoot, target, id))
  if (path.dirname(expected) !== expectedParent) return null
  if (path.basename(expected) !== id) return null
  return expected
}

function preflightRemovalPointers(
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  expectedParent: string,
  ids: Set<string>,
  referencedPointers: RuntimeVerifiedPointer[],
): RuntimeRemoveFailure | null {
  for (const pointer of referencedPointers) {
    if (!ids.has(pointer.installationId)) continue
    const expected = expectedRemovalDir(sharedRoot, target, expectedParent, pointer.installationId)
    if (!expected || path.resolve(pointer.directory) !== expected) {
      return removeFailure(
        'vision_runtime_remove_unsafe',
        'remove',
        'ready/history pointer directory is outside the managed target root; refusing to delete',
        {
          target,
          installationId: pointer.installationId,
        },
      )
    }
  }
  return null
}

function preflightRemovalInstallations(
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  expectedParent: string,
  installations: Record<string, RuntimeInstallRecord>,
  ids: Set<string>,
  idList: string[],
  referencedPointers: RuntimeVerifiedPointer[],
): RuntimeRemoveFailure | null {
  for (const id of ids) {
    const expected = expectedRemovalDir(sharedRoot, target, expectedParent, id)
    if (!expected) {
      return removeFailure(
        'vision_runtime_remove_unsafe',
        'remove',
        'installation id is not safe for removal',
        {
          target,
          installationId: id,
        },
      )
    }
    const record = installations[id]
    if (record && path.resolve(record.directory) !== expected) {
      return removeFailure(
        'vision_runtime_remove_unsafe',
        'remove',
        'installation record directory is outside the managed target root; refusing to delete',
        {
          target,
          installationId: id,
        },
      )
    }
  }
  for (const id of idList) {
    const record = installations[id]
    const pointer = referencedPointers.find((item) => item.installationId === id)
    const expected = expectedRemovalDir(sharedRoot, target, expectedParent, id) as string
    if (!record && !pointer && !fs.existsSync(expected)) {
      return removeFailure(
        'vision_runtime_remove_not_found',
        'remove',
        'managed runtime installation was not found',
        {
          target,
          installationId: id,
        },
      )
    }
  }
  return null
}

function preflightRemoval(
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  expectedParent: string,
  ids: Set<string>,
  idList: string[],
  installations: Record<string, RuntimeInstallRecord>,
  referencedPointers: RuntimeVerifiedPointer[],
): RuntimeRemoveFailure | null {
  const pointerFailure = preflightRemovalPointers(
    sharedRoot,
    target,
    expectedParent,
    ids,
    referencedPointers,
  )
  if (pointerFailure) return pointerFailure
  return preflightRemovalInstallations(
    sharedRoot,
    target,
    expectedParent,
    installations,
    ids,
    idList,
    referencedPointers,
  )
}

function removeRuntimeDirectories(
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  expectedParent: string,
  idList: string[],
): { removedDirectories: string[] } | { failure: RuntimeRemoveFailure } {
  const removedDirectories: string[] = []
  for (const id of idList) {
    const expected = expectedRemovalDir(sharedRoot, target, expectedParent, id) as string
    try {
      if (fs.existsSync(expected)) {
        fs.rmSync(expected, { recursive: true, force: true })
        removedDirectories.push(expected)
      }
    } catch (error) {
      return {
        failure: removeFailure(
          'vision_runtime_install_failed',
          'remove',
          'failed to remove managed runtime directory: ' +
            (error instanceof Error ? error.message : String(error)),
          {
            target,
            installationId: id,
          },
        ),
      }
    }
  }
  return { removedDirectories }
}

function markRuntimeRemovedState(
  state: RuntimeInstallState,
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  idList: string[],
  referencedPointers: RuntimeVerifiedPointer[],
  removedAt: string,
): RuntimeInstallState {
  const nowIso = removedAt
  const next: RuntimeInstallState = JSON.parse(JSON.stringify(state)) as RuntimeInstallState
  const nextTarget = next.targets[target] ?? {}
  next.targets[target] = nextTarget
  const nextInstallations = nextTarget.installations ?? {}
  nextTarget.installations = nextInstallations
  const idSet = new Set(idList)
  for (const id of idList) {
    const record = nextInstallations[id]
    const pointer = referencedPointers.find((item) => item.installationId === id)
    nextInstallations[id] = {
      installationId: id,
      target,
      directory: runtimeInstallDir(sharedRoot, target, id),
      status: 'removed',
      stage: 'removed',
      startedAt: record?.startedAt ?? pointer?.verifiedAt ?? nowIso,
      finishedAt: record?.finishedAt ?? pointer?.verifiedAt ?? null,
      lockFile: record?.lockFile ?? pointer?.lockFile ?? '',
      lockSha256: record?.lockSha256 ?? pointer?.lockSha256 ?? '',
      planDigest: record?.planDigest ?? null,
      error: null,
      logPath: record?.logPath ?? null,
      removedAt: nowIso,
    }
  }
  if (nextTarget.ready && idSet.has(nextTarget.ready.installationId)) {
    delete nextTarget.ready
  }
  nextTarget.history = (nextTarget.history ?? []).filter(
    (pointer) => !idSet.has(pointer.installationId),
  )
  next.updatedAt = nowIso
  return next
}

function finalizeRemoval(
  options: RuntimeRemoveOptions,
  nowFn: () => string | number | Date,
  sharedRoot: string,
  target: ManagedRuntimeTarget,
  idList: string[],
  removedDirectories: string[],
  state: RuntimeInstallState,
  referencedPointers: RuntimeVerifiedPointer[],
  removedAt: string,
): RuntimeRemoveResult {
  const next = markRuntimeRemovedState(
    state,
    sharedRoot,
    target,
    idList,
    referencedPointers,
    removedAt,
  )
  const written = writeRuntimeInstallState(sharedRoot, next)
  if (!written.ok) {
    return removeFailure(
      'vision_runtime_state_invalid',
      'state',
      'cannot write runtime state after removal: ' + written.message,
    )
  }
  const secrets = sensitiveEnvValues(options.env ?? process.env)
  appendRuntimeLog(
    sharedRoot,
    secrets,
    nowFn,
    idList.join(','),
    'removed',
    'removed managed runtime installation(s) for ' + target + ': ' + idList.join(', '),
  )
  return {
    ok: true,
    target,
    removedInstallationIds: idList,
    removedDirectories,
    state: written.state,
    logPath: runtimeInstallLogPath(sharedRoot),
  }
}

export async function removeManagedRuntime(
  options: RuntimeRemoveOptions,
): Promise<RuntimeRemoveResult> {
  const nowFn = options.now ?? (() => Date.now())
  const validated = validateRemoveRequest(options)
  if ('ok' in validated) return validated
  const { target, activeInstallations } = validated
  const sharedRoot = path.resolve(validated.sharedRoot)
  const acquired = await acquireRemoveLock(options, sharedRoot)
  if ('failure' in acquired) return acquired.failure
  const lock = acquired.lock
  try {
    const read = readRuntimeInstallState(sharedRoot)
    if (!read.ok) return removeFailure('vision_runtime_state_invalid', 'state', read.message)
    const plan = resolveRemovalPlan(options, target, read.state, activeInstallations)
    if ('ok' in plan) return plan
    const expectedParent = path.resolve(path.join(sharedRoot, 'vision', 'runtimes', target))
    const referencedPointers = [plan.ready, ...plan.history].filter(
      (pointer): pointer is RuntimeVerifiedPointer => Boolean(pointer),
    )
    const idList = [...plan.ids].sort()
    const preflightFailure = preflightRemoval(
      sharedRoot,
      target,
      expectedParent,
      plan.ids,
      idList,
      plan.installations,
      referencedPointers,
    )
    if (preflightFailure) return preflightFailure
    const removedAt = isoFromNow(nowFn)
    const removed = removeRuntimeDirectories(sharedRoot, target, expectedParent, idList)
    if ('failure' in removed) return removed.failure
    return finalizeRemoval(
      options,
      nowFn,
      sharedRoot,
      target,
      idList,
      removed.removedDirectories,
      read.state,
      referencedPointers,
      removedAt,
    )
  } finally {
    try {
      lock?.release()
    } catch {
      /* best effort */
    }
  }
}
