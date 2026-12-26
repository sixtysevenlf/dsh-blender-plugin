/**
 * Advanced self-provided runtime / executionProfile diagnostics and editor
 * (tasks 6.7/6.8). Browser-safe: never imports Node libraries, never executes
 * user-provided scripts, never imports/registers native plugins, and never
 * talks to ORT/OpenCV directly. All values are submitted to the owner RPC only
 * after structural validation mirroring runtime-config task 4.4.
 */
import { asArray, asRecord } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import { dnnCandidateFromStatus } from '../../../features/dnn/client.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindDnnAdvanced(React: ReactLike): void {
  react = React
}

export const MAX_EXECUTION_PROFILE_BYTES = 16 * 1024
export const MAX_PROFILE_OPTIONS = 32
const PROFILE_OPTION_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/
function hasProfileControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
const KNOWN_PROVIDERS = new Set([
  'CPUExecutionProvider',
  'CUDAExecutionProvider',
  'DmlExecutionProvider',
])

export type ExecutionProfileDraft =
  | { schemaVersion: 1; kind: 'ort-builtin'; provider: string; options?: Record<string, unknown> }
  | {
      schemaVersion: 1
      kind: 'ort-plugin'
      libraryPath: string
      registrationName: string
      epName: string
      deviceSelector?: { epVendor?: string; deviceType?: string; ordinal?: number }
      options?: Record<string, unknown>
    }
  | { schemaVersion: 1; kind: 'opencv'; engine: string; backend: string; target: string }

export type ProfileValidation =
  { ok: true; value: ExecutionProfileDraft | null } | { ok: false; message: string }

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function profileText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= max &&
    !hasProfileControl(value)
  )
}

function validateOptions(
  raw: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isRecordValue(raw)) return { ok: false, message: 'options must be a flat JSON object' }
  const entries = Object.entries(raw)
  if (entries.length > MAX_PROFILE_OPTIONS) {
    return {
      ok: false,
      message: 'options must have at most ' + String(MAX_PROFILE_OPTIONS) + ' keys',
    }
  }
  const out: Record<string, unknown> = {}
  for (const [key, value] of entries) {
    if (!PROFILE_OPTION_KEY.test(key)) {
      return { ok: false, message: 'options has invalid key: ' + key }
    }
    if (typeof value === 'boolean') {
      out[key] = value
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        return { ok: false, message: 'options.' + key + ' must be finite and bounded' }
      }
      out[key] = value
    } else if (typeof value === 'string') {
      if (value.length > 256 || value.includes('\u0000')) {
        return { ok: false, message: 'options.' + key + ' must be <=256 chars without NUL' }
      }
      out[key] = value
    } else {
      return { ok: false, message: 'options.' + key + ' must be bool, finite number or string' }
    }
  }
  return { ok: true, value: out }
}

function isValidLibraryPathShape(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw || raw.length > 1024) return false
  if (hasProfileControl(raw) || raw.includes('://')) return false
  const segments = raw.split(/[\\/]+/)
  if (segments.includes('..')) return false
  // Absolute Windows drive/UNC or POSIX path. Existence/regular-file checks
  // stay on the owner (task 4.4) because the browser cannot stat files.
  return /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('/') || raw.startsWith('\\\\')
}

function firstUnknownProfileField(
  raw: Record<string, unknown>,
  allowed: readonly string[],
): string | null {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) return key
  }
  return null
}

type ProfileDeviceSelector = { epVendor?: string; deviceType?: string; ordinal?: number }

function validateDeviceSelector(
  raw: unknown,
): { ok: true; value: ProfileDeviceSelector | undefined } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (!isRecordValue(raw)) {
    return { ok: false, message: 'ort-plugin.deviceSelector must be an object' }
  }
  for (const key of Object.keys(raw)) {
    if (!['epVendor', 'deviceType', 'ordinal'].includes(key)) {
      return { ok: false, message: 'ort-plugin.deviceSelector has unknown field: ' + key }
    }
  }
  if (raw.epVendor !== undefined && !profileText(raw.epVendor, 128)) {
    return { ok: false, message: 'deviceSelector.epVendor must be a non-empty string <=128' }
  }
  if (raw.deviceType !== undefined && !profileText(raw.deviceType, 64)) {
    return { ok: false, message: 'deviceSelector.deviceType must be a non-empty string <=64' }
  }
  if (
    raw.ordinal !== undefined &&
    (typeof raw.ordinal !== 'number' ||
      !Number.isInteger(raw.ordinal) ||
      raw.ordinal < 0 ||
      raw.ordinal > 255)
  ) {
    return { ok: false, message: 'deviceSelector.ordinal must be integer 0..255' }
  }
  const value: ProfileDeviceSelector = {
    ...(raw.epVendor !== undefined ? { epVendor: raw.epVendor as string } : {}),
    ...(raw.deviceType !== undefined ? { deviceType: raw.deviceType as string } : {}),
    ...(raw.ordinal !== undefined ? { ordinal: raw.ordinal as number } : {}),
  }
  return { ok: true, value }
}

function validateOrtBuiltinProfile(raw: Record<string, unknown>): ProfileValidation {
  const unknown = firstUnknownProfileField(raw, ['schemaVersion', 'kind', 'provider', 'options'])
  if (unknown !== null) {
    return { ok: false, message: 'executionProfile has unknown field: ' + unknown }
  }
  if (!profileText(raw.provider, 128)) {
    return { ok: false, message: 'ort-builtin.provider must be a non-empty string <=128' }
  }
  const options = validateOptions(raw.options)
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

function validateOrtPluginProfile(raw: Record<string, unknown>): ProfileValidation {
  const unknown = firstUnknownProfileField(raw, [
    'schemaVersion',
    'kind',
    'libraryPath',
    'registrationName',
    'epName',
    'deviceSelector',
    'options',
  ])
  if (unknown !== null) {
    return { ok: false, message: 'executionProfile has unknown field: ' + unknown }
  }
  if (!isValidLibraryPathShape(raw.libraryPath)) {
    return {
      ok: false,
      message:
        'ort-plugin.libraryPath must be an absolute path without URL/.. (regular existing file is verified by the owner RPC)',
    }
  }
  if (!profileText(raw.registrationName, 128)) {
    return { ok: false, message: 'ort-plugin.registrationName must be a non-empty string <=128' }
  }
  if (!profileText(raw.epName, 128)) {
    return { ok: false, message: 'ort-plugin.epName must be a non-empty string <=128' }
  }
  const selectorResult = validateDeviceSelector(raw.deviceSelector)
  if (!selectorResult.ok) return selectorResult
  const selector = selectorResult.value
  const options = validateOptions(raw.options)
  if (!options.ok) return options
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      kind: 'ort-plugin',
      libraryPath: raw.libraryPath as string,
      registrationName: raw.registrationName as string,
      epName: raw.epName as string,
      ...(selector !== undefined ? { deviceSelector: selector } : {}),
      ...(raw.options !== undefined ? { options: options.value } : {}),
    },
  }
}

function validateOpencvProfile(raw: Record<string, unknown>): ProfileValidation {
  const unknown = firstUnknownProfileField(raw, [
    'schemaVersion',
    'kind',
    'engine',
    'backend',
    'target',
  ])
  if (unknown !== null) {
    return { ok: false, message: 'executionProfile has unknown field: ' + unknown }
  }
  for (const key of ['engine', 'backend', 'target'] as const) {
    if (!profileText(raw[key], 128)) {
      return { ok: false, message: 'opencv.' + key + ' must be a non-empty string <=128' }
    }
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

export function validateExecutionProfileDraft(raw: unknown): ProfileValidation {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null }
  if (!isRecordValue(raw))
    return { ok: false, message: 'executionProfile must be a JSON object or null' }
  let json: string
  try {
    json = JSON.stringify(raw)
  } catch {
    return { ok: false, message: 'executionProfile must be JSON serializable' }
  }
  const bytes =
    typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).length : json.length
  if (bytes > MAX_EXECUTION_PROFILE_BYTES) {
    return { ok: false, message: 'executionProfile must be <=16 KiB UTF-8' }
  }
  if (raw.schemaVersion !== 1) {
    return { ok: false, message: 'executionProfile.schemaVersion must be integer 1' }
  }
  const kind = raw.kind
  if (kind === 'ort-builtin') return validateOrtBuiltinProfile(raw)
  if (kind === 'ort-plugin') return validateOrtPluginProfile(raw)
  if (kind === 'opencv') return validateOpencvProfile(raw)
  return { ok: false, message: 'executionProfile.kind must be ort-builtin | ort-plugin | opencv' }
}

export function executionProfileFromJson(text: string): ProfileValidation {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return { ok: true, value: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { ok: false, message: 'executionProfile JSON 解析失败' }
  }
  return validateExecutionProfileDraft(parsed)
}

export function buildExecutionProfileDraft(
  kind: string,
  fields: Record<string, unknown>,
): ExecutionProfileDraft | null {
  if (kind === '' || kind === 'none' || kind === 'null') return null
  if (kind === 'ort-builtin') {
    return {
      schemaVersion: 1,
      kind: 'ort-builtin',
      provider: String(fields.provider ?? ''),
      ...(fields.options !== undefined ? { options: asRecord(fields.options) } : {}),
    }
  }
  if (kind === 'ort-plugin') {
    const selector: Record<string, unknown> = {}
    if (fields.epVendor !== undefined && String(fields.epVendor) !== '')
      selector.epVendor = String(fields.epVendor)
    if (fields.deviceType !== undefined && String(fields.deviceType) !== '')
      selector.deviceType = String(fields.deviceType)
    if (
      fields.ordinal !== undefined &&
      String(fields.ordinal) !== '' &&
      Number.isFinite(Number(fields.ordinal))
    ) {
      selector.ordinal = Math.trunc(Number(fields.ordinal))
    }
    return {
      schemaVersion: 1,
      kind: 'ort-plugin',
      libraryPath: String(fields.libraryPath ?? ''),
      registrationName: String(fields.registrationName ?? ''),
      epName: String(fields.epName ?? ''),
      ...(Object.keys(selector).length > 0 ? { deviceSelector: selector as never } : {}),
      ...(fields.options !== undefined ? { options: asRecord(fields.options) } : {}),
    }
  }
  if (kind === 'opencv') {
    return {
      schemaVersion: 1,
      kind: 'opencv',
      engine: String(fields.engine ?? ''),
      backend: String(fields.backend ?? ''),
      target: String(fields.target ?? ''),
    }
  }
  return { schemaVersion: 1, kind: kind as 'opencv', engine: '', backend: '', target: '' }
}

export function profileOptionDiagnostics(raw: unknown): Array<{ key: string; type: string }> {
  if (!isRecordValue(raw)) return []
  return Object.keys(raw).map((key) => {
    const value = raw[key]
    const type =
      value === null
        ? 'null'
        : Array.isArray(value)
          ? 'array'
          : typeof value === 'boolean'
            ? 'boolean'
            : typeof value === 'number'
              ? 'number'
              : typeof value === 'string'
                ? 'string'
                : typeof value
    return { key, type }
  })
}

function readProfileFromStatus(status: unknown): unknown {
  const candidate = dnnCandidateFromStatus(status)
  return candidate.vision.dnn.executionProfile ?? null
}

export function advancedRuntimeDiagnostics(
  status: unknown,
  runtimeStatus?: unknown,
): Record<string, unknown> {
  const s = asRecord(status)
  const rs = asRecord(runtimeStatus)
  const dnn = asRecord(s.dnn)
  const runtime = Object.keys(asRecord(dnn.runtime)).length
    ? asRecord(dnn.runtime)
    : asRecord(s.runtime)
  const candidate = dnnCandidateFromStatus(status)
  const profile = candidate.vision.dnn.executionProfile ?? readProfileFromStatus(status)
  const profileRecord = asRecord(profile)
  const requestedProviders = asArray(runtime.requestedProviders).map((item) => String(item))
  const availableProviders = asArray(runtime.availableProviders).map((item) => String(item))
  const allProviders = [...new Set([...requestedProviders, ...availableProviders])]
  const unknownProviders = allProviders.filter((item) => !KNOWN_PROVIDERS.has(item))
  const device = asRecord(runtime.device)
  const system = asRecord(s.system)
  const platform = String(system.platform || rs.platform || s.platform || '').toLowerCase()
  const vendor = String(system.gpuVendor || system.vendor || rs.gpuVendor || '').toLowerCase()
  const linuxAmdHint =
    platform.includes('linux') ||
    vendor.includes('amd') ||
    allProviders.some((p) => /ROCM|MIGraphX/i.test(p))
      ? 'Linux AMD / ROCm/MIGraphX 等自备 provider 会按实际原样显示，不隐藏；它们不属于托管目标，需自备 vision.venv，不声称托管验证。'
      : ''
  const version =
    String(
      runtime.version ??
        s.runtimeVersion ??
        rs.version ??
        rs.ortVersion ??
        rs.runtimeVersion ??
        '未报告',
    ) || '未报告'
  const cv2Version = String(runtime.cv2Version ?? s.cv2Version ?? rs.cv2Version ?? '未报告')
  const evidenceStage = String(runtime.evidenceStage || rs.validation || rs.stage || 'configured')
  const verified = runtime.verified === true && evidenceStage === 'verified'
  let verificationLabel: string
  if (verified) verificationLabel = '已验证（实际执行证据）'
  else if (evidenceStage === 'advertised') verificationLabel = '未验证（仅报告/广告）'
  else verificationLabel = '未验证（仅配置/未执行）'
  const provider = runtime.provider ?? null
  return {
    source: String(
      runtime.source ||
        (candidate.vision.venv
          ? 'custom'
          : candidate.vision.dnn.backend === 'opencv'
            ? 'default-opencv'
            : 'managed-runtime'),
    ),
    backend: String(runtime.backend || candidate.vision.dnn.backend || '未知'),
    engine: String(
      runtime.engine || (candidate.vision.dnn.backend === 'opencv' ? 'opencv.dnn' : 'onnxruntime'),
    ),
    target: runtime.target ?? null,
    profileKind: String(runtime.profileKind ?? profileRecord.kind ?? 'none'),
    deviceRequested: String(device.requested || candidate.vision.dnn.device || 'unknown'),
    deviceUsed: device.used ?? null,
    provider,
    requestedProviders,
    availableProviders,
    unknownProviders,
    evidenceStage,
    verified,
    verificationLabel,
    verificationStage: evidenceStage,
    ready: runtime.ready !== false,
    reason: runtime.reason ?? null,
    version,
    cv2Version,
    python: String(candidate.vision.python || ''),
    venv: String(candidate.vision.venv || ''),
    linuxAmdHint,
    options: profileOptionDiagnostics(profileRecord.options),
    profileNotes: profileDiagnostics(profile),
  }
}

export function profileDiagnostics(profile: unknown): string[] {
  const p = asRecord(profile)
  const kind = String(p.kind || '')
  if (!kind) return ['未配置 executionProfile：沿用 backend/device 默认或托管 runtime 路径。']
  if (kind === 'ort-builtin') {
    const provider = String(p.provider || '')
    const known = KNOWN_PROVIDERS.has(provider)
    return [
      '自备 ORT 内置 provider：' +
        provider +
        '（' +
        (known ? '已知 provider' : '未知 provider，原样提交不隐藏') +
        '；不声称托管验证）',
    ]
  }
  if (kind === 'ort-plugin') {
    return [
      '自备 ORT plugin EP（libraryPath=' +
        String(p.libraryPath || '') +
        '，registrationName=' +
        String(p.registrationName || '') +
        '，epName=' +
        String(p.epName || '') +
        '）：不自动 import/注册外部库，不声称托管验证。',
    ]
  }
  if (kind === 'opencv') {
    return [
      '自备 OpenCV profile（engine=' +
        String(p.engine || '') +
        '，backend=' +
        String(p.backend || '') +
        '，target=' +
        String(p.target || '') +
        '，cv2 构建由用户提供；不声称托管验证）。',
    ]
  }
  return ['未知 executionProfile.kind=' + kind + '：将拒绝，不执行。']
}

export function advancedApplyBlockReason(candidate: unknown): string | null {
  const vision = asRecord(asRecord(candidate).vision)
  const dnn = asRecord(vision.dnn)
  const validation = validateExecutionProfileDraft(dnn.executionProfile)
  return validation.ok ? null : validation.message
}

export interface DnnAdvancedPanelProps {
  status?: unknown
  runtimeStatus?: unknown
  profile?: unknown
  validationError?: string | null
  disabled?: boolean
  onChange?(profile: ExecutionProfileDraft | null): void
  onValidationError?(message: string | null): void
}

function advancedValidationMessage(props: DnnAdvancedPanelProps, profile: unknown): string {
  if (props.validationError !== undefined && props.validationError !== null) {
    return props.validationError
  }
  const checked = validateExecutionProfileDraft(profile)
  return checked.ok ? '' : checked.message
}

function advancedFieldInput(
  props: DnnAdvancedPanelProps,
  name: string,
  label: string,
  value: string,
  build: (next: string) => unknown,
): Element {
  return react.createElement(
    'label',
    {
      key: 'field-' + name,
      style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, marginTop: 4 },
    },
    react.createElement('span', null, label),
    react.createElement('input', {
      type: 'text',
      value,
      disabled: !!props.disabled,
      'data-profile-field': name,
      onChange: (e: unknown) => {
        const target = asRecord(asRecord(e).target)
        const next = String(target.value ?? '')
        const built = build(next)
        const checked = validateExecutionProfileDraft(built)
        if (!checked.ok) {
          props.onValidationError?.(checked.message)
          return
        }
        props.onValidationError?.(null)
        props.onChange?.(checked.value)
      },
      style: { padding: '4px 6px', fontSize: 11 },
    }),
  )
}

function advancedOptionsEditor(
  props: DnnAdvancedPanelProps,
  base: Record<string, unknown>,
  optionsText: string,
): Element {
  return react.createElement(
    'label',
    {
      key: 'field-options',
      style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, marginTop: 4 },
    },
    react.createElement(
      'span',
      null,
      'options（扁平 JSON 对象；只接受 bool/有限 number/≤256 string，最多 32 键）',
    ),
    react.createElement('input', {
      type: 'text',
      value: optionsText,
      disabled: !!props.disabled,
      'data-profile-field': 'options',
      onChange: (e: unknown) => {
        const target = asRecord(asRecord(e).target)
        const rawText = String(target.value ?? '')
        let parsed: unknown
        try {
          parsed = rawText.trim() ? JSON.parse(rawText) : {}
        } catch {
          props.onValidationError?.('options JSON 解析失败')
          return
        }
        const built = { ...base, options: parsed }
        const checked = validateExecutionProfileDraft(built)
        if (!checked.ok) {
          props.onValidationError?.(checked.message)
          return
        }
        props.onValidationError?.(null)
        props.onChange?.(checked.value)
      },
      style: { padding: '4px 6px', fontSize: 11 },
    }),
  )
}

function advancedBuiltinFields(
  props: DnnAdvancedPanelProps,
  profileRecord: Record<string, unknown>,
  optionsText: string,
): Element[] {
  return [
    advancedFieldInput(
      props,
      'provider',
      'provider（原样提交；未知名称不隐藏）',
      String(profileRecord.provider || ''),
      (next) => buildExecutionProfileDraft('ort-builtin', { ...profileRecord, provider: next }),
    ),
    advancedOptionsEditor(props, profileRecord, optionsText),
  ]
}

function advancedPluginIdentityFields(
  props: DnnAdvancedPanelProps,
  profileRecord: Record<string, unknown>,
  selector: Record<string, unknown>,
): Element[] {
  return [
    advancedFieldInput(
      props,
      'libraryPath',
      'libraryPath（绝对路径；由 owner RPC 校验存在普通文件）',
      String(profileRecord.libraryPath || ''),
      (next) =>
        buildExecutionProfileDraft('ort-plugin', {
          ...profileRecord,
          ...selector,
          libraryPath: next,
        }),
    ),
    advancedFieldInput(
      props,
      'registrationName',
      'registrationName',
      String(profileRecord.registrationName || ''),
      (next) =>
        buildExecutionProfileDraft('ort-plugin', {
          ...profileRecord,
          ...selector,
          registrationName: next,
        }),
    ),
    advancedFieldInput(props, 'epName', 'epName', String(profileRecord.epName || ''), (next) =>
      buildExecutionProfileDraft('ort-plugin', { ...profileRecord, ...selector, epName: next }),
    ),
  ]
}

function advancedPluginSelectorFields(
  props: DnnAdvancedPanelProps,
  profileRecord: Record<string, unknown>,
  selector: Record<string, unknown>,
): Element[] {
  return [
    advancedFieldInput(
      props,
      'epVendor',
      'deviceSelector.epVendor（可选）',
      String(selector.epVendor || ''),
      (next) =>
        buildExecutionProfileDraft('ort-plugin', {
          ...profileRecord,
          ...selector,
          epVendor: next,
          deviceSelector: undefined,
        }),
    ),
    advancedFieldInput(
      props,
      'deviceType',
      'deviceSelector.deviceType（可选）',
      String(selector.deviceType || ''),
      (next) =>
        buildExecutionProfileDraft('ort-plugin', {
          ...profileRecord,
          ...selector,
          deviceType: next,
          deviceSelector: undefined,
        }),
    ),
    advancedFieldInput(
      props,
      'ordinal',
      'deviceSelector.ordinal（0..255，可选）',
      selector.ordinal !== undefined ? String(selector.ordinal) : '',
      (next) =>
        buildExecutionProfileDraft('ort-plugin', {
          ...profileRecord,
          ...selector,
          ordinal: next === '' ? undefined : next,
          deviceSelector: undefined,
        }),
    ),
  ]
}

function advancedPluginFields(
  props: DnnAdvancedPanelProps,
  profileRecord: Record<string, unknown>,
  optionsText: string,
): Element[] {
  const selector = asRecord(profileRecord.deviceSelector)
  return [
    ...advancedPluginIdentityFields(props, profileRecord, selector),
    ...advancedPluginSelectorFields(props, profileRecord, selector),
    advancedOptionsEditor(props, profileRecord, optionsText),
  ]
}

function advancedOpencvFields(
  props: DnnAdvancedPanelProps,
  profileRecord: Record<string, unknown>,
): Element[] {
  return [
    advancedFieldInput(props, 'engine', 'engine', String(profileRecord.engine || ''), (next) =>
      buildExecutionProfileDraft('opencv', { ...profileRecord, engine: next }),
    ),
    advancedFieldInput(props, 'backend', 'backend', String(profileRecord.backend || ''), (next) =>
      buildExecutionProfileDraft('opencv', { ...profileRecord, backend: next }),
    ),
    advancedFieldInput(props, 'target', 'target', String(profileRecord.target || ''), (next) =>
      buildExecutionProfileDraft('opencv', { ...profileRecord, target: next }),
    ),
  ]
}

function advancedFormFields(
  props: DnnAdvancedPanelProps,
  profileRecord: Record<string, unknown>,
  optionsText: string,
): Element[] {
  const kind = String(profileRecord.kind || '')
  if (kind === 'ort-builtin') return advancedBuiltinFields(props, profileRecord, optionsText)
  if (kind === 'ort-plugin') return advancedPluginFields(props, profileRecord, optionsText)
  if (kind === 'opencv') return advancedOpencvFields(props, profileRecord)
  return []
}

function advancedRawJsonEditor(props: DnnAdvancedPanelProps, profile: unknown): Element {
  return react.createElement(
    'label',
    {
      key: 'field-raw-json',
      style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, marginTop: 6 },
    },
    react.createElement(
      'span',
      null,
      'executionProfile JSON（编辑后先经 4.4 结构校验，再交给 owner RPC）',
    ),
    react.createElement('textarea', {
      rows: 3,
      value: profile ? JSON.stringify(profile, null, 2) : '',
      disabled: !!props.disabled,
      'data-profile-json': 'true',
      onChange: (e: unknown) => {
        const target = asRecord(asRecord(e).target)
        const parsed = executionProfileFromJson(String(target.value ?? ''))
        if (!parsed.ok) {
          props.onValidationError?.(parsed.message)
          return
        }
        props.onValidationError?.(null)
        props.onChange?.(parsed.value)
      },
      style: { padding: '4px 6px', fontSize: 11, fontFamily: 'monospace' },
    }),
  )
}

function advancedOptionRows(optionSummary: unknown): Element[] {
  return asArray(optionSummary).map((raw) => {
    const item = asRecord(raw)
    return react.createElement(
      'div',
      { key: 'opt-' + String(item.key), style: { fontSize: 11 } },
      'options.' + String(item.key) + ' : ' + String(item.type) + '（只显示键名/类型，不显示值）',
    )
  })
}

function providerList(items: unknown): string {
  return (
    asArray(items)
      .map((item) => String(item))
      .join(', ') || '无'
  )
}

function advancedNoteElements(profileNotes: unknown): Element[] {
  return asArray(profileNotes).map((item, index) =>
    react.createElement(
      'div',
      { key: 'note-' + String(index), style: { fontSize: 11 } },
      String(item),
    ),
  )
}

function advancedTemplateButton(
  props: DnnAdvancedPanelProps,
  label: string,
  kind: string,
  fields: Record<string, unknown>,
): Element {
  return react.createElement(
    'button',
    {
      type: 'button',
      disabled: !!props.disabled,
      onClick: () => props.onChange?.(buildExecutionProfileDraft(kind, fields)),
      style: { marginRight: 6, marginTop: 6, fontSize: 11 },
    },
    label,
  )
}

function advancedTemplateElements(props: DnnAdvancedPanelProps): Element[] {
  return [
    react.createElement(
      'div',
      { style: { marginTop: 6, fontSize: 11, fontWeight: 600 } },
      'executionProfile 编辑种类：无（null） / ort-builtin / ort-plugin / opencv',
    ),
    react.createElement(
      'div',
      { style: { display: 'flex', flexWrap: 'wrap' } },
      advancedTemplateButton(props, 'ort-builtin 模板', 'ort-builtin', {
        provider: 'CPUExecutionProvider',
      }),
      advancedTemplateButton(props, 'ort-plugin 模板（自备 plugin EP）', 'ort-plugin', {
        libraryPath: '/absolute/path/to/vendor-ep.dll',
        registrationName: '',
        epName: '',
      }),
      advancedTemplateButton(props, 'opencv 模板（自备 cv2）', 'opencv', {
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CPU',
      }),
      advancedTemplateButton(props, '清除 executionProfile', 'none', {}),
    ),
  ]
}

function advancedHeadingElements(): Element[] {
  return [
    react.createElement(
      'div',
      { style: { fontWeight: 600 } },
      '高级自备 runtime / executionProfile（只读诊断 + 可选编辑）',
    ),
    react.createElement(
      'div',
      {
        style: {
          fontSize: 11,
          marginTop: 4,
          lineHeight: 1.6,
          color: 'var(--dsh-text-secondary, #888)',
        },
      },
      '自备 runtime 使用 vision.venv；支持自备 ORT provider、自备 ORT plugin EP 与自备 OpenCV (cv2) 构建入口（可选编辑）。不自动 import/注册外部库、不执行用户输入脚本、不下载/安装、不声称托管验证。',
    ),
  ]
}

function advancedEngineElements(diag: Record<string, unknown>): Element[] {
  return [
    react.createElement(
      'div',
      { style: { fontSize: 11, marginTop: 4, lineHeight: 1.6 } },
      'source=' +
        String(diag.source) +
        ' · backend=' +
        String(diag.backend) +
        ' · engine=' +
        String(diag.engine) +
        ' · target=' +
        String(diag.target ?? 'null（未执行）') +
        ' · profileKind=' +
        String(diag.profileKind),
    ),
    react.createElement(
      'div',
      { style: { fontSize: 11, lineHeight: 1.6 } },
      '实际版本：onnxruntime=' +
        String(diag.version) +
        ' · cv2=' +
        String(diag.cv2Version) +
        ' · device.requested=' +
        String(diag.deviceRequested) +
        ' · device.used=' +
        String(diag.deviceUsed ?? 'null（未执行，不虚报 GPU）'),
    ),
  ]
}

function advancedProviderElements(diag: Record<string, unknown>): Element[] {
  return [
    react.createElement(
      'div',
      { style: { fontSize: 11, lineHeight: 1.6 } },
      'provider=' +
        String(diag.provider === null ? 'null（OpenCV/未执行不虚报）' : diag.provider) +
        ' · requested=[' +
        providerList(diag.requestedProviders) +
        '] · available=[' +
        providerList(diag.availableProviders) +
        '] · unknown=[' +
        providerList(diag.unknownProviders) +
        ']',
    ),
    react.createElement(
      'div',
      { style: { fontSize: 11, lineHeight: 1.6 } },
      '验证阶段=' +
        String(diag.verificationStage) +
        ' · 三态=' +
        String(diag.verificationLabel) +
        ' · ready=' +
        (diag.ready ? 'true' : 'false（' + String(diag.reason || '未就绪') + '）'),
    ),
  ]
}

function advancedHintElement(diag: Record<string, unknown>): Element | null {
  return diag.linuxAmdHint
    ? react.createElement(
        'div',
        { style: { fontSize: 11, color: '#9a6700', marginTop: 4 } },
        String(diag.linuxAmdHint),
      )
    : null
}

export function DnnAdvancedPanel(props: DnnAdvancedPanelProps): Element {
  const profile = props.profile !== undefined ? props.profile : readProfileFromStatus(props.status)
  const diag = advancedRuntimeDiagnostics(props.status, props.runtimeStatus)
  const optionSummary = profileOptionDiagnostics(asRecord(profile).options)
  const profileNotes = profileDiagnostics(profile)
  const validation = advancedValidationMessage(props, profile)
  const profileRecord = asRecord(profile)
  const optionsText =
    profileRecord.options !== undefined ? JSON.stringify(profileRecord.options) : '{}'
  const formFields = advancedFormFields(props, profileRecord, optionsText)
  return react.createElement(
    'section',
    { 'data-dnn-advanced': 'true', style: { marginTop: 10, fontSize: 12 } },
    ...advancedHeadingElements(),
    ...advancedEngineElements(diag),
    ...advancedProviderElements(diag),
    advancedHintElement(diag),
    ...advancedTemplateElements(props),
    ...formFields,
    advancedRawJsonEditor(props, profile),
    ...advancedNoteElements(profileNotes),
    ...advancedOptionRows(optionSummary),
    validation
      ? react.createElement(
          'div',
          { style: { color: '#d33', fontSize: 11, marginTop: 4 } },
          validation,
        )
      : null,
  )
}
