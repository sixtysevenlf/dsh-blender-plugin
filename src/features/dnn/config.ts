/**
 * Owner-only `/dsh-blender` `dnn` endpoint (DNN config).
 *
 * Operations: apply / status / cancel-pending / rollback / download / probe.
 * The host is the ONLY writer of <home>/vision/runtime.json; the Gateway reads
 * it and reconciles on /doctor and on every vision_* boundary. After an apply
 * the host calls the existing GET /doctor (no new HTTP route) to force that
 * reconcile and reports whether the new revision is actually active — a
 * deferred switch must never be presented as applied.
 *
 * No secrets are read or written: the snapshot contains only the feature flag
 * and the DNN/vision fields. runtime-state.json is written by the Gateway; the
 * host only reads it for fallback status.
 */
import fs from 'node:fs'
import path from 'node:path'
import { asRecord, isRecord, text } from '../../contracts/dynamic.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import {
  dnnDownloadStatus,
  downloadDnnPins,
  type DownloadOutcome,
  type DownloadStatus,
} from './download.js'
import { DNN_DOCS_URL, dnnPaths, getDnnHome } from './home.js'
import { dnnPinReport, type DnnPinReportRow } from './pins.js'
import {
  normalizeDnnCandidate,
  probeDnn,
  type DnnProbeCandidate,
  type DnnProbeResult,
} from './probe.js'

export const DNN_RUNTIME_SNAPSHOT_VERSION = 1
const DOCTOR_TIMEOUT_MS = 5000

export type DnnBackend = 'opencv' | 'onnxruntime'
export type DnnDevice = 'cpu' | 'auto' | 'gpu'

export type DnnRuntime = '' | 'cpu' | 'cuda' | 'directml'
export type DnnExecutionProfile =
  | {
      schemaVersion: 1
      kind: 'ort-builtin'
      provider: string
      options?: Record<string, string | number | boolean>
    }
  | {
      schemaVersion: 1
      kind: 'ort-plugin'
      libraryPath: string
      registrationName: string
      epName: string
      deviceSelector?: { epVendor?: string; deviceType?: string; ordinal?: number }
      options?: Record<string, string | number | boolean>
    }
  | { schemaVersion: 1; kind: 'opencv'; engine: string; backend: string; target: string }

const DNN_RUNTIMES: readonly DnnRuntime[] = ['', 'cpu', 'cuda', 'directml']
function hasProfileControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
const PROFILE_OPTION_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/

function profileText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= max &&
    !hasProfileControl(value)
  )
}

function validProfileOptions(
  raw: unknown,
): { ok: true; value: Record<string, string | number | boolean> } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isRecord(raw) || Array.isArray(raw))
    return { ok: false, message: 'options must be a flat JSON object' }
  const entries = Object.entries(raw)
  if (entries.length > 32) return { ok: false, message: 'options must have at most 32 keys' }
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of entries) {
    if (!PROFILE_OPTION_KEY.test(key))
      return { ok: false, message: 'options has invalid key: ' + key }
    if (typeof value === 'boolean') out[key] = value
    else if (typeof value === 'number') {
      if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        return { ok: false, message: 'options.' + key + ' must be finite and bounded' }
      }
      out[key] = value
    } else if (typeof value === 'string') {
      if (value.length > 256 || value.includes('\u0000')) {
        return {
          ok: false,
          message: 'options.' + key + ' must be a string without NUL and <=256 chars',
        }
      }
      out[key] = value
    } else {
      return { ok: false, message: 'options.' + key + ' must be bool, finite number or string' }
    }
  }
  return { ok: true, value: out }
}

function validLibraryPath(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw || raw.length > 1024) return false
  if (hasProfileControl(raw) || raw.includes('://') || !path.isAbsolute(raw)) return false
  if (raw.split(/[\\/]+/).includes('..')) return false
  try {
    const resolved = fs.realpathSync(raw)
    return fs.statSync(resolved).isFile()
  } catch {
    return false
  }
}

type ProfileValidation<T> = { ok: true; value: T } | { ok: false; message: string }

function validateOrtBuiltinProfile(
  raw: Record<string, unknown>,
): ProfileValidation<DnnExecutionProfile> {
  for (const key of Object.keys(raw)) {
    if (!['schemaVersion', 'kind', 'provider', 'options'].includes(key)) {
      return { ok: false, message: 'executionProfile has unknown field: ' + key }
    }
  }
  if (!profileText(raw.provider, 128))
    return { ok: false, message: 'ort-builtin.provider must be non-empty <=128' }
  const options = validProfileOptions(raw.options)
  if (!options.ok) return options
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      kind: 'ort-builtin',
      provider: raw.provider,
      ...(raw.options !== undefined ? { options: options.value } : {}),
    },
  }
}

function validateDeviceSelector(
  raw: unknown,
): ProfileValidation<{ epVendor?: string; deviceType?: string; ordinal?: number } | undefined> {
  if (raw === undefined) return { ok: true, value: undefined }
  const ds = raw
  if (!isRecord(ds) || Array.isArray(ds))
    return { ok: false, message: 'ort-plugin.deviceSelector must be an object' }
  for (const key of Object.keys(ds)) {
    if (!['epVendor', 'deviceType', 'ordinal'].includes(key)) {
      return { ok: false, message: 'deviceSelector has unknown field: ' + key }
    }
  }
  if (ds.epVendor !== undefined && !profileText(ds.epVendor, 128))
    return { ok: false, message: 'deviceSelector.epVendor invalid' }
  if (ds.deviceType !== undefined && !profileText(ds.deviceType, 64))
    return { ok: false, message: 'deviceSelector.deviceType invalid' }
  if (
    ds.ordinal !== undefined &&
    (typeof ds.ordinal !== 'number' ||
      !Number.isInteger(ds.ordinal) ||
      ds.ordinal < 0 ||
      ds.ordinal > 255)
  ) {
    return { ok: false, message: 'deviceSelector.ordinal must be integer 0..255' }
  }
  return {
    ok: true,
    value: {
      ...(ds.epVendor !== undefined ? { epVendor: ds.epVendor as string } : {}),
      ...(ds.deviceType !== undefined ? { deviceType: ds.deviceType as string } : {}),
      ...(ds.ordinal !== undefined ? { ordinal: ds.ordinal as number } : {}),
    },
  }
}

function validateOrtPluginProfile(
  raw: Record<string, unknown>,
): ProfileValidation<DnnExecutionProfile> {
  for (const key of Object.keys(raw)) {
    if (
      ![
        'schemaVersion',
        'kind',
        'libraryPath',
        'registrationName',
        'epName',
        'deviceSelector',
        'options',
      ].includes(key)
    ) {
      return { ok: false, message: 'executionProfile has unknown field: ' + key }
    }
  }
  if (!validLibraryPath(raw.libraryPath)) {
    return {
      ok: false,
      message: 'ort-plugin.libraryPath must be an absolute existing regular file',
    }
  }
  if (!profileText(raw.registrationName, 128))
    return { ok: false, message: 'ort-plugin.registrationName must be non-empty <=128' }
  if (!profileText(raw.epName, 128))
    return { ok: false, message: 'ort-plugin.epName must be non-empty <=128' }
  const selector = validateDeviceSelector(raw.deviceSelector)
  if (!selector.ok) return selector
  const options = validProfileOptions(raw.options)
  if (!options.ok) return options
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      kind: 'ort-plugin',
      libraryPath: raw.libraryPath as string,
      registrationName: raw.registrationName as string,
      epName: raw.epName as string,
      ...(selector.value !== undefined ? { deviceSelector: selector.value } : {}),
      ...(raw.options !== undefined ? { options: options.value } : {}),
    },
  }
}

function validateOpencvProfile(
  raw: Record<string, unknown>,
): ProfileValidation<DnnExecutionProfile> {
  for (const key of Object.keys(raw)) {
    if (!['schemaVersion', 'kind', 'engine', 'backend', 'target'].includes(key)) {
      return { ok: false, message: 'executionProfile has unknown field: ' + key }
    }
  }
  if (
    !profileText(raw.engine, 128) ||
    !profileText(raw.backend, 128) ||
    !profileText(raw.target, 128)
  ) {
    return { ok: false, message: 'opencv profile requires engine/backend/target strings <=128' }
  }
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      kind: 'opencv',
      engine: raw.engine as string,
      backend: raw.backend as string,
      target: raw.target as string,
    },
  }
}

export function validateDnnExecutionProfile(
  raw: unknown,
): { ok: true; value: DnnExecutionProfile | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null }
  if (!isRecord(raw) || Array.isArray(raw)) {
    return { ok: false, message: 'executionProfile must be a JSON object or null' }
  }
  let bytes: number
  try {
    bytes = Buffer.byteLength(JSON.stringify(raw), 'utf8')
  } catch {
    return { ok: false, message: 'executionProfile must be JSON serializable' }
  }
  if (bytes > 16 * 1024) return { ok: false, message: 'executionProfile must be <=16 KiB UTF-8' }
  if (raw.schemaVersion !== 1)
    return { ok: false, message: 'executionProfile.schemaVersion must be integer 1' }
  if (raw.kind === 'ort-builtin') return validateOrtBuiltinProfile(raw)
  if (raw.kind === 'ort-plugin') return validateOrtPluginProfile(raw)
  if (raw.kind === 'opencv') return validateOpencvProfile(raw)
  return { ok: false, message: 'executionProfile.kind must be ort-builtin | ort-plugin | opencv' }
}

export interface DnnSnapshotValues {
  dnn: boolean
  python: string
  venv: string
  model: string
  backend: DnnBackend
  device: DnnDevice
  runtime?: DnnRuntime
  executionProfile?: DnnExecutionProfile | null
}

interface RuntimeSnapshot {
  version: number
  revision: number
  updatedAt: string
  features: { dnn: boolean }
  vision: {
    python: string
    venv: string
    model: string
    dnn: {
      backend: DnnBackend
      device: DnnDevice
      runtime: DnnRuntime
      executionProfile: DnnExecutionProfile | null
    }
  }
}

type SnapshotRead =
  { ok: true; snapshot: RuntimeSnapshot } | { ok: false; code: string; message: string }

interface RpcFailure {
  ok: false
  error: { code: string; message: string; details: Record<string, unknown> }
}

interface RpcSuccess<T = unknown> {
  ok: true
  value: T
}

export interface DnnRpcDeps {
  home?: string
  /** Shared visual root override; defaults to the resolved host shared root. */
  sharedRoot?: string
  env?: NodeJS.ProcessEnv
  now?: () => number
  /** Test seam: fetch /doctor (may throw when the Gateway is unreachable). */
  fetchDoctor?: (binding: GatewayBinding) => Promise<Record<string, unknown> | null>
  /** Test seam: replace the pinned downloader. */
  download?: (
    ids: readonly string[],
    options: { home: string; sharedRoot?: string; env?: NodeJS.ProcessEnv },
  ) => Promise<DownloadOutcome>
  /** Test seam: replace the one-shot probe process. */
  probe?: typeof probeDnn
}

function failure(code: string, message: string, details: Record<string, unknown> = {}): RpcFailure {
  return {
    ok: false,
    error: { code, message, details: isRecord(details) ? { ...details } : {} },
  }
}

function ownerPeer(peer: unknown): boolean {
  const principal = isRecord(peer) ? peer.principal : undefined
  return isRecord(principal) && principal.kind === 'owner'
}

function validBackend(value: unknown): value is DnnBackend {
  return value === 'opencv' || value === 'onnxruntime'
}

function validDevice(value: unknown): value is DnnDevice {
  return value === 'cpu' || value === 'auto' || value === 'gpu'
}

function candidateValues(candidate: DnnProbeCandidate): DnnSnapshotValues {
  return {
    dnn: candidate.features.dnn,
    python: candidate.vision.python,
    venv: candidate.vision.venv,
    model: candidate.vision.model,
    backend: candidate.dnn.backend,
    device: candidate.dnn.device,
    runtime: '',
    executionProfile: null,
  }
}

function valuesFrom(raw: unknown): DnnSnapshotValues | null {
  const root = asRecord(raw)
  // /doctor and runtime-state.json wrap active/previous as {revision, values}.
  const wrapped = asRecord(root.values)
  const body = Object.keys(wrapped).length > 0 ? wrapped : root
  if (typeof body.dnn !== 'boolean') return null
  if (!validBackend(body.backend) || !validDevice(body.device)) return null
  const runtime = body.runtime === undefined ? '' : body.runtime
  if (typeof runtime !== 'string' || !(DNN_RUNTIMES as readonly string[]).includes(runtime))
    return null
  const profile = validateDnnExecutionProfile(body.executionProfile)
  if (!profile.ok) return null
  return {
    dnn: body.dnn,
    python: text(body.python),
    venv: text(body.venv),
    model: text(body.model),
    backend: body.backend,
    device: body.device,
    runtime: runtime as DnnRuntime,
    executionProfile: profile.value,
  }
}

export function readRuntimeSnapshot(home: string = getDnnHome()): SnapshotRead {
  const file = dnnPaths(home).runtimeJson
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT')
      return { ok: false, code: 'dnn_config_missing', message: '尚未保存运行时配置' }
    return {
      ok: false,
      code: 'dnn_config_invalid',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      code: 'dnn_config_invalid',
      message:
        'runtime.json 不是有效 JSON: ' + (error instanceof Error ? error.message : String(error)),
    }
  }
  const body = asRecord(parsed)
  const vision = asRecord(body.vision)
  const dnn = asRecord(vision.dnn)
  const features = asRecord(body.features)
  const revision = Number(body.revision)
  const snapshot: RuntimeSnapshot = {
    version: Number(body.version),
    revision,
    updatedAt: text(body.updatedAt),
    features: { dnn: features.dnn === true },
    vision: {
      python: text(vision.python),
      venv: text(vision.venv),
      model: text(vision.model),
      dnn: { backend: 'opencv', device: 'cpu', runtime: '', executionProfile: null },
    },
  }
  const runtime = dnn.runtime === undefined || dnn.runtime === null ? '' : dnn.runtime
  const profile = validateDnnExecutionProfile(dnn.executionProfile)
  if (
    snapshot.version !== DNN_RUNTIME_SNAPSHOT_VERSION ||
    !Number.isSafeInteger(revision) ||
    revision <= 0 ||
    !snapshot.updatedAt ||
    (features.dnn !== undefined && typeof features.dnn !== 'boolean') ||
    !validBackend(dnn.backend) ||
    !validDevice(dnn.device) ||
    typeof vision.python !== 'string' ||
    typeof vision.venv !== 'string' ||
    typeof vision.model !== 'string' ||
    typeof runtime !== 'string' ||
    !(DNN_RUNTIMES as readonly string[]).includes(runtime) ||
    !profile.ok
  ) {
    return { ok: false, code: 'dnn_config_invalid', message: 'runtime.json 字段不完整或非法' }
  }
  snapshot.vision.dnn = {
    backend: dnn.backend,
    device: dnn.device,
    runtime: runtime as DnnRuntime,
    executionProfile: profile.value,
  }
  return { ok: true, snapshot }
}

export interface SnapshotWriteResult {
  revision: number
  previousRevision: number | null
  path: string
  snapshot: RuntimeSnapshot
}

/**
 * Per-snapshot-file revision high-water mark. readRuntimeSnapshot(+1) already
 * handles sequential writes; this guards the racing case where two applies
 * read the same previous revision within one millisecond (and a clock that
 * steps backwards). Keyed by home so independent homes/tests do not interfere.
 */
const LAST_REVISION = new Map<string, number>()

/**
 * Atomic host write: temp file in the same directory + rename. The revision is
 * strictly monotonic (max(now, previous + 1, high-water + 1)) so a Gateway
 * comparing revisions can never see a rollback or a collision.
 */
export function writeRuntimeSnapshot(
  home: string = getDnnHome(),
  values: DnnSnapshotValues,
  deps: { now?: () => number } = {},
): SnapshotWriteResult {
  const paths = dnnPaths(home)
  fs.mkdirSync(paths.visionDir, { recursive: true })
  const previous = readRuntimeSnapshot(home)
  const previousRevision = previous.ok ? previous.snapshot.revision : null
  const now = deps.now ? deps.now() : Date.now()
  const highWater = LAST_REVISION.get(paths.runtimeJson) ?? 0
  const revision = Math.max(now, (previousRevision ?? 0) + 1, highWater + 1)
  LAST_REVISION.set(paths.runtimeJson, revision)
  const snapshot: RuntimeSnapshot = {
    version: DNN_RUNTIME_SNAPSHOT_VERSION,
    revision,
    updatedAt: new Date(now).toISOString(),
    features: { dnn: values.dnn },
    vision: {
      python: values.python,
      venv: values.venv,
      model: values.model,
      dnn: {
        backend: values.backend,
        device: values.device,
        runtime: values.runtime ?? '',
        executionProfile: values.executionProfile ?? null,
      },
    },
  }
  const tmp = paths.runtimeJson + '.tmp-' + String(process.pid) + '-' + String(now)
  try {
    fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    })
    fs.renameSync(tmp, paths.runtimeJson)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* temp already gone */
    }
    throw error
  }
  return { revision, previousRevision, path: paths.runtimeJson, snapshot }
}

/** Canonical DSH_BLENDER_DNN parsing shared with runtime/config.ts. */
export interface DnnEnvLock {
  lock: 'on' | 'off' | null
  /** true/false when lock is set, null otherwise. */
  value: boolean | null
  /** Raw value when it is not on|true|1 / off|false|0; null otherwise. */
  invalid: string | null
}

export function dnnEnvLock(env: NodeJS.ProcessEnv): DnnEnvLock {
  const raw = text(env.DSH_BLENDER_DNN).trim()
  const lower = raw.toLowerCase()
  if (!lower) return { lock: null, value: null, invalid: null }
  if (lower === 'on' || lower === 'true' || lower === '1') {
    return { lock: 'on', value: true, invalid: null }
  }
  if (lower === 'off' || lower === 'false' || lower === '0') {
    return { lock: 'off', value: false, invalid: null }
  }
  // Not a lock: the underlying config wins and status carries dnn_env_invalid.
  return { lock: null, value: null, invalid: raw }
}

async function defaultFetchDoctor(
  binding: GatewayBinding,
): Promise<Record<string, unknown> | null> {
  const result = await binding.client.requestJson<Record<string, unknown>>({
    method: 'GET',
    path: '/doctor',
    timeoutMs: DOCTOR_TIMEOUT_MS,
  })
  if (!result.ok) {
    // Unreachable must stay distinguishable from "reachable but /doctor is unhappy":
    // the apply path reports gateway_unreachable instead of claiming it applied.
    if (result.failure.transport === true) throw new Error(String(result.failure.root_cause))
    return null
  }
  return isRecord(result.value) ? result.value : null
}

export interface DoctorView {
  reachable: boolean
  dnn: Record<string, unknown> | null
  /** /doctor.vision.features.source (e.g. 'home:/path', 'plugin:...'); null if absent. */
  featureSource: string | null
}

async function fetchDoctorView(binding: GatewayBinding, deps: DnnRpcDeps): Promise<DoctorView> {
  const fetchDoctor = deps.fetchDoctor ?? defaultFetchDoctor
  try {
    const doctor = await fetchDoctor(binding)
    if (!doctor) return { reachable: true, dnn: null, featureSource: null }
    // The Gateway serves visionDoctorView() as /doctor.vision, so the DNN block is
    // normally nested at vision.dnn. Accept a future top-level dnn too, preferring
    // whichever block is actually populated.
    const top = asRecord(doctor.dnn)
    const vision = asRecord(doctor.vision)
    const nested = asRecord(vision.dnn)
    const features = asRecord(vision.features)
    const featureSource = text(features.source) || null
    const dnn = Object.keys(top).length > 0 ? top : Object.keys(nested).length > 0 ? nested : null
    return { reachable: true, dnn, featureSource }
  } catch {
    return { reachable: false, dnn: null, featureSource: null }
  }
}

/** /doctor may expose dnn.features as a boolean or as the raw {dnn, source} block. */
function effectiveFeatureFromDoctor(view: DoctorView): boolean | null {
  const features = view.dnn ? view.dnn.features : undefined
  if (typeof features === 'boolean') return features
  const record = asRecord(features)
  return typeof record.dnn === 'boolean' ? record.dnn : null
}

function doctorReportsEnvLock(view: DoctorView): boolean {
  return view.dnn !== null && view.dnn.envLocked === true
}

/**
 * DSH_BLENDER_DNN (host or Gateway) locks only features.dnn. Other DNN fields
 * may still be applied; the snapshot must keep the feature flag that the lock
 * controls instead of writing the env-effective value over it.
 */
function preserveLockedFeature(
  home: string,
  values: DnnSnapshotValues,
  env: NodeJS.ProcessEnv,
  view: DoctorView,
): DnnSnapshotValues {
  const local = dnnEnvLock(env).lock
  if (local === null && !doctorReportsEnvLock(view)) return values
  const current = readRuntimeSnapshot(home)
  const feature = current.ok
    ? current.snapshot.features.dnn
    : local !== null
      ? local === 'on'
      : (effectiveFeatureFromDoctor(view) ?? values.dnn)
  return { ...values, dnn: feature }
}

function readRuntimeState(home: string): Record<string, unknown> | null {
  const file = dnnPaths(home).runtimeState
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function doctorConfig(view: DoctorView): Record<string, unknown> | null {
  if (!view.dnn) return null
  const config = asRecord(view.dnn.config)
  return Object.keys(config).length > 0 ? config : null
}

function scanOnnxCount(dir: string): number {
  let count = 0
  const walk = (current: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) walk(path.join(current, entry.name))
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.onnx')) count += 1
    }
  }
  walk(dir)
  return count
}

function configView(
  view: DoctorView,
  state: Record<string, unknown> | null,
): Record<string, unknown> {
  const fromDoctor = doctorConfig(view)
  if (fromDoctor) return fromDoctor
  const root = asRecord(state)
  const wrapped = asRecord(root.config)
  if (Object.keys(wrapped).length > 0) return wrapped
  // runtime-state.json stores the switch fields at the top level.
  if ('activeRevision' in root || 'phase' in root) {
    return {
      activeRevision: root.activeRevision,
      pendingRevision: root.pendingRevision,
      phase: root.phase,
      waitingFor: root.waitingFor,
      lastSwitchError: root.lastSwitchError,
      previous: root.previous,
      active: root.active,
      pending: root.pending,
    }
  }
  return {}
}

interface ApplyResult {
  applied: boolean
  revision: number
  phase: string | null
  waitingFor: unknown
  activeRevision: number | null
  pendingRevision: number | null
  savedForNextStart: boolean
  gatewayReachable: boolean
}

async function reconcileAndReport(
  revision: number,
  binding: GatewayBinding,
  deps: DnnRpcDeps,
): Promise<RpcSuccess<ApplyResult> | RpcFailure> {
  const view = await fetchDoctorView(binding, deps)
  if (!view.reachable) {
    return failure('gateway_unreachable', 'Gateway 未运行；配置已保存，下次启动生效', {
      applied: false,
      savedForNextStart: true,
      revision,
    })
  }
  const config = doctorConfig(view) ?? {}
  const activeRevision = Number.isSafeInteger(Number(config.activeRevision))
    ? Number(config.activeRevision)
    : null
  const phase = text(config.phase) || null
  const applied = activeRevision === revision && phase === 'idle'
  return {
    ok: true,
    value: {
      applied,
      revision,
      phase,
      waitingFor: config.waitingFor ?? null,
      activeRevision,
      pendingRevision: Number.isSafeInteger(Number(config.pendingRevision))
        ? Number(config.pendingRevision)
        : null,
      savedForNextStart: false,
      gatewayReachable: true,
    },
  }
}

function normalizeApplyCandidate(
  raw: unknown,
): { ok: true; values: DnnSnapshotValues } | { ok: false; message: string } {
  const normalized = normalizeDnnCandidate(raw)
  if (!normalized.ok) return { ok: false, message: normalized.message }
  const candidate = normalized.candidate
  if (candidate.vision.venv && !path.isAbsolute(candidate.vision.venv)) {
    return { ok: false, message: 'vision.venv 必须是绝对路径（或留空使用托管 venv）' }
  }
  if (candidate.vision.model && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(candidate.vision.model)) {
    return { ok: false, message: 'vision.model 只能是模型 id（字母/数字/._-，不允许路径或 URL）' }
  }
  if (candidate.dnn.backend === 'opencv' && candidate.dnn.device !== 'cpu') {
    return {
      ok: false,
      message: 'backend=opencv 只支持 device=cpu；GPU 需要自备 vision.venv + backend=onnxruntime',
    }
  }
  const values = candidateValues(candidate)
  const rawBody = asRecord(raw)
  const rawVision = asRecord(rawBody.vision)
  const nestedDnn = asRecord(rawVision.dnn)
  const topDnn = asRecord(rawBody.dnn)
  const dnnBlock = Object.keys(nestedDnn).length > 0 ? nestedDnn : topDnn
  if (dnnBlock.runtime !== undefined && dnnBlock.runtime !== null) {
    if (
      typeof dnnBlock.runtime !== 'string' ||
      !(DNN_RUNTIMES as readonly string[]).includes(dnnBlock.runtime)
    ) {
      return { ok: false, message: 'vision.dnn.runtime 只能是空、cpu、cuda 或 directml' }
    }
    values.runtime = dnnBlock.runtime as DnnRuntime
  }
  if (dnnBlock.executionProfile !== undefined) {
    const profile = validateDnnExecutionProfile(dnnBlock.executionProfile)
    if (!profile.ok) return { ok: false, message: profile.message }
    values.executionProfile = profile.value
  }
  return { ok: true, values }
}

async function opApply(
  body: Record<string, unknown>,
  binding: GatewayBinding,
  deps: DnnRpcDeps,
): Promise<unknown> {
  const home = deps.home ?? getDnnHome()
  const normalized = normalizeApplyCandidate(body.candidate)
  if (!normalized.ok) return failure('invalid_params', normalized.message)
  const values = normalized.values
  const env = deps.env ?? process.env
  const localLock = dnnEnvLock(env).lock
  const beforeView = await fetchDoctorView(binding, deps)
  const locked = localLock !== null || doctorReportsEnvLock(beforeView)
  if (locked) {
    const effective =
      localLock !== null ? localLock === 'on' : effectiveFeatureFromDoctor(beforeView)
    if (effective !== null && values.dnn !== effective) {
      return failure(
        'dnn_env_locked',
        'features.dnn 由 DSH_BLENDER_DNN 锁定为 ' + String(effective) + '，不能写入运行时快照',
        {
          envLocked: true,
          source: 'DSH_BLENDER_DNN',
          effective,
        },
      )
    }
  }
  const writeValues = locked ? preserveLockedFeature(home, values, env, beforeView) : values
  let written: SnapshotWriteResult
  try {
    written = writeRuntimeSnapshot(home, writeValues, { now: deps.now })
  } catch (error) {
    return failure(
      'dnn_config_write_failed',
      error instanceof Error ? error.message : String(error),
    )
  }
  return await reconcileAndReport(written.revision, binding, deps)
}

async function opStatus(
  body: Record<string, unknown>,
  binding: GatewayBinding,
  deps: DnnRpcDeps,
): Promise<unknown> {
  const home = deps.home ?? getDnnHome()
  const env = deps.env ?? process.env
  const view = await fetchDoctorView(binding, deps)
  const state = readRuntimeState(home)
  const snapshot = readRuntimeSnapshot(home)
  const config = configView(view, state)
  const localEnv = dnnEnvLock(env)
  const localLock = localEnv.lock
  const lockedByGateway = doctorReportsEnvLock(view)
  const envLocked = localLock !== null || lockedByGateway || asRecord(state).envLocked === true
  const doctorFeatureRecord = asRecord(view.dnn ? view.dnn.features : undefined)
  const doctorFeature = effectiveFeatureFromDoctor(view)
  const snapshotFeature = snapshot.ok ? snapshot.snapshot.features.dnn : null
  const effectiveDnn =
    localLock !== null
      ? localLock === 'on'
      : doctorFeature !== null
        ? doctorFeature
        : snapshotFeature
  const paths = dnnPaths(home, deps.sharedRoot, env)
  const modelsDir = paths.modelsDir
  const modelsExists = fs.existsSync(modelsDir)
  const downloadable: Array<DnnPinReportRow & { installed: boolean }> = dnnPinReport().map(
    (row) => ({
      ...row,
      installed: fs.existsSync(path.join(modelsDir, row.filename)),
    }),
  )
  const download: DownloadStatus = dnnDownloadStatus()
  return {
    ok: true,
    value: {
      experimental: true,
      envLocked,
      docs: { url: DNN_DOCS_URL, localPath: paths.assetPath },
      models: {
        modelsDir,
        exists: modelsExists,
        onnxCount: modelsExists ? scanOnnxCount(modelsDir) : 0,
      },
      configuredModels: Array.isArray(view.dnn?.configuredModels)
        ? view.dnn?.configuredModels
        : null,
      saved: snapshot.ok ? snapshot.snapshot : null,
      savedError: snapshot.ok ? null : { code: snapshot.code, message: snapshot.message },
      config,
      gateway: { reachable: view.reachable },
      downloadable,
      download,
      features: {
        dnn: effectiveDnn,
        source:
          localLock !== null || lockedByGateway
            ? 'env'
            : // Pass the Gateway's own source through unchanged (home:/path,
              // plugin:DSH_BLENDER_PLUGIN_CONFIG, ...) so a home-sourced value is
              // never mislabelled as plugin/runtime.
              view.featureSource ||
              text(doctorFeatureRecord.source) ||
              (snapshot.ok ? 'runtime' : doctorFeature !== null ? 'plugin' : 'default'),
        locked: envLocked,
        /** Raw DSH_BLENDER_DNN value when it is not a valid lock (else null). */
        invalidEnv: localEnv.invalid,
      },
    },
  }
}

async function opCancelPending(binding: GatewayBinding, deps: DnnRpcDeps): Promise<unknown> {
  const home = deps.home ?? getDnnHome()
  const view = await fetchDoctorView(binding, deps)
  if (!view.reachable) {
    return failure('gateway_unreachable', 'Gateway 未运行，无法读取当前生效配置', {
      savedForNextStart: false,
    })
  }
  const state = readRuntimeState(home)
  const active = valuesFrom(doctorConfig(view)?.active) ?? valuesFrom(asRecord(state).active)
  if (!active)
    return failure(
      'dnn_status_unavailable',
      '无法从 /doctor 或 runtime-state.json 读取当前生效配置',
    )
  const writeValues = preserveLockedFeature(home, active, deps.env ?? process.env, view)
  let written: SnapshotWriteResult
  try {
    written = writeRuntimeSnapshot(home, writeValues, { now: deps.now })
  } catch (error) {
    return failure(
      'dnn_config_write_failed',
      error instanceof Error ? error.message : String(error),
    )
  }
  return await reconcileAndReport(written.revision, binding, deps)
}

async function opRollback(binding: GatewayBinding, deps: DnnRpcDeps): Promise<unknown> {
  const home = deps.home ?? getDnnHome()
  const view = await fetchDoctorView(binding, deps)
  if (!view.reachable) {
    return failure('gateway_unreachable', 'Gateway 未运行，无法读取上一版配置', {
      savedForNextStart: false,
    })
  }
  const state = readRuntimeState(home)
  const doctorConfigBody = doctorConfig(view) ?? {}
  const previousRaw = doctorConfigBody.previous ?? asRecord(state).previous
  const previous = isRecord(previousRaw) ? valuesFrom(previousRaw.values ?? previousRaw) : null
  if (!previous) return failure('dnn_rollback_unavailable', '没有可回滚的上一版配置')
  const writeValues = preserveLockedFeature(home, previous, deps.env ?? process.env, view)
  let written: SnapshotWriteResult
  try {
    written = writeRuntimeSnapshot(home, writeValues, { now: deps.now })
  } catch (error) {
    return failure(
      'dnn_config_write_failed',
      error instanceof Error ? error.message : String(error),
    )
  }
  return await reconcileAndReport(written.revision, binding, deps)
}

async function opDownload(body: Record<string, unknown>, deps: DnnRpcDeps): Promise<unknown> {
  const home = deps.home ?? getDnnHome()
  const env = deps.env ?? process.env
  const rawIds = Array.isArray(body.ids) ? body.ids : []
  const ids = rawIds.filter((id): id is string => typeof id === 'string')
  if (ids.length !== rawIds.length) return failure('invalid_params', 'ids 必须是字符串数组')
  // Dedupe (the same id twice is one download) and cap one confirmed batch so a
  // single RPC cannot kick off an unbounded multi-hundred-MB download.
  const unique = Array.from(new Set(ids))
  if (unique.length > 5) {
    return failure(
      'invalid_params',
      '一次最多下载 5 个模型（收到 ' + String(unique.length) + ' 个）',
    )
  }
  const download =
    deps.download ??
    ((
      selected: readonly string[],
      options: { home: string; sharedRoot?: string; env?: NodeJS.ProcessEnv },
    ) => downloadDnnPins(selected, options))
  const outcome = await download(unique, { home, sharedRoot: deps.sharedRoot, env })
  return { ok: true, value: { ...outcome, status: dnnDownloadStatus() } }
}

async function opProbe(
  binding: GatewayBinding,
  body: Record<string, unknown>,
  deps: DnnRpcDeps,
): Promise<unknown> {
  const home = deps.home ?? getDnnHome()
  const env = deps.env ?? process.env
  const view = await fetchDoctorView(binding, deps)
  const localEnv = dnnEnvLock(env)
  const envLocked = localEnv.lock !== null || (view.dnn !== null && view.dnn.envLocked === true)
  const runProbe = deps.probe ?? probeDnn
  const result: DnnProbeResult = await runProbe({
    candidate: body.candidate,
    home,
    sharedRoot: deps.sharedRoot,
    env,
    envLocked,
    // Local lock value (null when the env value is invalid or absent) so the
    // probe can warn when the candidate contradicts the lock.
    envDnnValue: localEnv.lock !== null && localEnv.value !== null ? localEnv.value : null,
  })
  return { ok: true, value: result }
}

/** RPC handler for the owner-only `dnn` endpoint (exported for unit tests). */
export async function handleDnnRpc(
  payload: unknown,
  peer: unknown,
  binding: GatewayBinding,
  deps: DnnRpcDeps = {},
): Promise<unknown> {
  if (!ownerPeer(peer))
    return failure('forbidden', 'DNN configuration is controlled by the human owner')
  const body = asRecord(payload)
  const op = text(body.op) || 'status'
  if (op === 'status') return await opStatus(body, binding, deps)
  if (op === 'apply') return await opApply(body, binding, deps)
  if (op === 'cancel-pending' || op === 'cancel_pending')
    return await opCancelPending(binding, deps)
  if (op === 'rollback') return await opRollback(binding, deps)
  if (op === 'download') return await opDownload(body, deps)
  if (op === 'probe') return await opProbe(binding, body, deps)
  return failure('not_found', 'unknown dnn op: ' + op)
}
