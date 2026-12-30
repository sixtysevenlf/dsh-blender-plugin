// Addon handshake contract (protocol 13) shared by the Gateway endpoint and callers.
// The addon dials the Gateway; Gateway validates and registers the instance.
import type { IncomingMessage } from 'node:http'
import {
  ADDON_KINDS,
  ADDON_MINIMUM_VERSION,
  ADDON_PROTOCOL_VERSION,
  ADDON_WS_PATH,
  HANDSHAKE_REQUIRED_FIELDS,
} from './gateway-schema.generated.js'
import type { AddonKind } from './gateway-schema.generated.js'
import { compareAddonVersion } from './addon-version.js'

export interface AddonHandshake {
  instanceId: string
  kind: AddonKind
  version: string
  protocol: number
  project: string
  capabilities: string[]
}

export type HandshakeResult =
  | { ok: true; handshake: AddonHandshake }
  | {
      ok: false
      stage: 'handshake'
      code:
        | 'missing_field'
        | 'unsupported_protocol'
        | 'unsupported_addon_version'
        | 'unknown_kind'
        | 'invalid_field'
      message: string
      fix: string
      upgrade_required?: boolean
    }

const REQUIRED = HANDSHAKE_REQUIRED_FIELDS
const UPGRADE_FIX =
  '升级 Blender 中的 DSH Blender Bridge 扩展到 2.2.0（protocol 13），然后重启 Blender；3.1 不支持旧 addon。'

function fail(
  code: Extract<HandshakeResult, { ok: false }>['code'],
  message: string,
  fix: string,
  upgradeRequired = false,
): HandshakeResult {
  return {
    ok: false,
    stage: 'handshake',
    code,
    message,
    fix,
    ...(upgradeRequired ? { upgrade_required: true } : {}),
  }
}

function validateVersion(raw: Record<string, unknown>): HandshakeResult | null {
  // Version is a compatibility gate, not a generic required field: missing,
  // non-string, empty and blank values are all malformed versions and must name
  // the supported addon version (2.2.0) so the user knows what to install.
  if (typeof raw.version !== 'string' || raw.version.trim() === '') {
    return fail(
      'unsupported_addon_version',
      'addon 版本缺失或格式不合法（需要 ' +
        ADDON_MINIMUM_VERSION +
        '，protocol ' +
        String(ADDON_PROTOCOL_VERSION) +
        '）。',
      UPGRADE_FIX,
      true,
    )
  }
  return null
}

/** Validate and normalise one addon handshake; never throws on hostile input. */
export function validateHandshake(value: unknown): HandshakeResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail(
      'invalid_field',
      '握手必须是 JSON 对象。',
      '升级 addon 到 2.2.0 后重连 Gateway。',
      true,
    )
  }
  const raw = value as Record<string, unknown>
  const version = raw.version
  if (typeof version !== 'string' || version.trim() === '') {
    const versionFailure = validateVersion(raw)
    if (versionFailure) return versionFailure
  }
  if (typeof version !== 'string')
    return fail('invalid_field', 'addon 版本缺失。', UPGRADE_FIX, true)
  for (const field of REQUIRED) {
    if (raw[field] === undefined || raw[field] === null) {
      return fail('missing_field', '握手缺少字段 ' + field + '。', UPGRADE_FIX, true)
    }
  }
  if (typeof raw.protocol !== 'number' || !Number.isInteger(raw.protocol)) {
    return fail('invalid_field', '握手字段 protocol 必须是整数。', UPGRADE_FIX, true)
  }
  if (raw.protocol !== ADDON_PROTOCOL_VERSION) {
    return fail(
      'unsupported_protocol',
      'addon 协议版本 ' +
        String(raw.protocol) +
        ' 不受支持（需要 ' +
        String(ADDON_PROTOCOL_VERSION) +
        '）。',
      UPGRADE_FIX,
      true,
    )
  }
  if (typeof raw.instanceId !== 'string' || raw.instanceId.trim() === '') {
    return fail('invalid_field', '握手字段 instanceId 必须是非空字符串。', UPGRADE_FIX, true)
  }
  if (typeof raw.kind !== 'string' || !(ADDON_KINDS as readonly string[]).includes(raw.kind)) {
    return fail(
      'unknown_kind',
      '未知的 addon kind：' + String(raw.kind) + '（允许 ' + ADDON_KINDS.join(' / ') + '）。',
      'Blender 侧 addon 需要升级到 2.2.0 并重新连接 Gateway。',
      true,
    )
  }
  if (compareAddonVersion(version, ADDON_MINIMUM_VERSION) < 0) {
    return fail(
      'unsupported_addon_version',
      'addon 版本 ' +
        version +
        ' 低于最低支持版本 ' +
        ADDON_MINIMUM_VERSION +
        '；请升级 addon 到 ' +
        ADDON_MINIMUM_VERSION +
        ' 后重连 Gateway。',
      UPGRADE_FIX,
      true,
    )
  }
  if (typeof raw.project !== 'string') {
    return fail('invalid_field', '握手字段 project 必须是字符串（未保存场景用空串）。', UPGRADE_FIX)
  }
  if (!Array.isArray(raw.capabilities) || raw.capabilities.some((c) => typeof c !== 'string')) {
    return fail('invalid_field', '握手字段 capabilities 必须是字符串数组。', UPGRADE_FIX)
  }
  return {
    ok: true,
    handshake: {
      instanceId: raw.instanceId,
      kind: raw.kind as AddonKind,
      version,
      protocol: raw.protocol,
      project: raw.project,
      capabilities: raw.capabilities.slice() as string[],
    },
  }
}

/** The most recent rejected handshake, kept so /doctor can attribute a version mismatch. */
export interface AddonHandshakeError {
  stage: 'handshake'
  code: string
  message: string
  fix: string
  upgrade_required?: boolean
  at: number
  instanceId?: string
  instanceIds?: string[]
  reason?: string
  epoch?: number
}

/** What the add-on applied from the handshake (slice 1: only `runtime` is produced). */
export interface AddonSettingsView {
  /** Package root (`<plugin>/py`) as the add-on installed it (its own path form). */
  root: string
  form: 'posix' | 'drive' | 'unc'
  /** Keys whose bytes differed from the host manifest; non-empty rejects readiness. */
  manifest_mismatch: string[]
  stale_tree: { key: string; disk: string; loaded: string }[]
  manifest_ms: number
  import_ms: number
  applied: string[]
  pending: string[]
  ignored: { key: string; reason: string }[]
  failed: { key: string; error: string }[]
  blocked: { key: string; by: string }[]
  /** Module name → `__version__` of the objects actually imported by the add-on. */
  loaded_versions: Record<string, string>
  /** When the last main-thread `settings_update_ack` landed (0 before one arrives). */
  updated_at: number
  /** Last applied revision; scoped to `epoch` (决策 9 第 5 条) */
  settings_rev: number
  /** Connection epoch the revision belongs to. */
  epoch: number
}

export interface AddonInstanceView {
  instanceId: string
  kind: AddonKind
  version: string
  protocol: number
  project: string
  capabilities: string[]
  ready: boolean
  connectedAt: number
  lastSeen: number
  epoch: number
  /** Present once the add-on acknowledged the handshake settings. */
  settings?: AddonSettingsView | null
  /** True while the current epoch owns a live connection. */
  connected?: boolean
  /** Last handshake failure for this instance (history is kept across reconnects). */
  lastHandshakeFailure?: {
    stage: string
    code: string
    message: string
    reason?: string
    fix?: string
    upgrade_required?: boolean
    at: number
  } | null
  /** Last disconnect observed for this instance. */
  lastDisconnect?: {
    code: string
    message?: string
    reason?: string
    at: number
  } | null
  /** Canonical addon log_state reported over the existing event frame. */
  logState?: {
    logDir: string
    logPath: string
    pid: number
    level: string
    maxBytes: number
    keep: number
    degraded: boolean
    lastError: string | null
    instanceId: string
  } | null
}

/** Return the instance registry when `addon` is a Gateway client (3.1), null for the legacy TCP client. */
export function gatewayInstances(addon: unknown): AddonInstanceView[] | null {
  const value = (addon as { instances?: unknown } | null | undefined)?.instances
  return Array.isArray(value) ? (value as AddonInstanceView[]) : null
}

/** Return the last rejected handshake on a Gateway client, null for the legacy client. */
export function gatewayHandshakeError(addon: unknown): AddonHandshakeError | null {
  const value = (addon as { lastHandshakeError?: unknown } | null | undefined)?.lastHandshakeError
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as AddonHandshakeError
}

/** Origins allowed to open the addon channel; an absent Origin (native client) is allowed. */
const ORIGIN_RE = /^(http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?|dsh-app:\/\/app)$/

export interface UpgradeCheck {
  /** null means the upgrade is acceptable. */
  reject: { status: number; text: string; reason: string } | null
  key: string
}

/**
 * Validate an /addon WebSocket upgrade before the 101 is written. Browsers always
 * send Origin, native clients (the addon, DSH) do not, so a page origin is refused
 * to keep a random website from taking over the control channel.
 */
export function checkUpgrade(req: IncomingMessage): UpgradeCheck {
  const key = String(req.headers['sec-websocket-key'] || '')
  const path = String(req.url || '').split('?')[0]
  if (path !== ADDON_WS_PATH)
    return { reject: { status: 404, text: 'Not Found', reason: 'not the addon path' }, key }
  const origin = String(req.headers.origin || '')
  if (origin && !ORIGIN_RE.test(origin))
    return { reject: { status: 403, text: 'Forbidden', reason: 'origin not allowed' }, key }
  const upgrade = String(req.headers.upgrade || '').toLowerCase()
  if (
    upgrade !== 'websocket' ||
    !key ||
    String(req.headers['sec-websocket-version'] || '') !== '13'
  )
    return { reject: { status: 400, text: 'Bad Request', reason: 'not a websocket upgrade' }, key }
  return { reject: null, key }
}
