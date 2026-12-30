// Handshake + settings orchestration for the addon control channel.
//
// Kept out of `addon-ws.ts` (which owns framing, heartbeats and request routing)
// because this is a second state machine: identity validation, the rebind and
// duplicate guards, the settings payload, the `settings_ack` wait and the
// main-thread `settings_update_ack` merge. The gateway passes itself through
// `HandshakeHost`, so every side effect (send/register/destroy) stays in one place.
import { ADDON_PROTOCOL_VERSION, SETTINGS_ACK_TIMEOUT_MS } from './gateway-schema.generated.js'
import { validateHandshake } from './addon-handshake.js'
import {
  buildSettings,
  validateSettings,
  validateSettingsAck,
  validateSettingsUpdateAck,
} from './settings.js'

import type {
  AddonHandshake,
  AddonHandshakeError,
  AddonInstanceView,
  AddonSettingsView,
  HandshakeResult,
} from './addon-handshake.js'
import type { RuntimeEnv } from '../app-context.js'
import type { SettingsAck, SettingsUpdateAck } from './settings.js'

/** The connection fields this module reads; the gateway's Connection satisfies it. */
export interface HandshakeConnection {
  epoch: number
  instance: AddonHandshake | null
  lastSeen: number
  /** Last `settings_update` revision sent on this connection (resets with the epoch). */
  settingsRev?: number
}

export interface HandshakeHost<C extends HandshakeConnection> {
  readonly gatewayId: string
  sendFrame(conn: C, msg: Record<string, unknown>): void
  destroy(conn: C, code: number, reason: string): void
  failPending(instanceId: string, message: string): void
  /** The live connection holding `instanceId`, if any. */
  holder(instanceId: string): C | null
  /** The registered instance view, if the instance is ready. */
  view(instanceId: string): AddonInstanceView | null
  /** Register a ready instance and retire the connection it replaced. */
  register(view: AddonInstanceView, superseded: C | null, conn: C): void
  /** Record (or clear) the last rejected handshake for /doctor. */
  error(error: AddonHandshakeError | null): void
  event(event: Record<string, unknown>): void
}

export interface HandshakeHostOptions {
  heartbeatMs: number
  /** Test override; production uses the value generated from contracts/source/protocol.json. */
  settingsAckTimeoutMs?: number
  runtime: RuntimeEnv
}

interface InFlight<C> {
  handshake: AddonHandshake
  timer: NodeJS.Timeout
  superseded: C | null
}

export class AddonHandshakeHost<C extends HandshakeConnection> {
  private readonly host: HandshakeHost<C>
  private readonly heartbeatMs: number
  private readonly ackTimeoutMs: number
  private readonly runtime: RuntimeEnv
  private readonly inFlight = new Map<C, InFlight<C>>()

  constructor(host: HandshakeHost<C>, options: HandshakeHostOptions) {
    this.host = host
    this.heartbeatMs = options.heartbeatMs
    // Measured: cold UNC hashing of the 43 manifest entries takes a few seconds.
    // The schema value stays independent of the 3 s handshake budget.
    this.ackTimeoutMs = options.settingsAckTimeoutMs || SETTINGS_ACK_TIMEOUT_MS
    this.runtime = options.runtime
  }

  /** True when the message type belongs to this module. */
  static handles(type: unknown): boolean {
    return type === 'handshake' || type === 'settings_ack' || type === 'settings_update_ack'
  }

  onMessage(conn: C, msg: Record<string, unknown>): void {
    if (msg.type === 'handshake') this.onHandshake(conn, msg)
    else if (msg.type === 'settings_ack') this.onSettingsAck(conn, msg)
    else this.onSettingsUpdateAck(conn, msg)
  }

  /** Drop timers and any pending exchange for a closed connection. */
  forget(conn: C): void {
    const flight = this.inFlight.get(conn)
    if (flight) clearTimeout(flight.timer)
    this.inFlight.delete(conn)
  }

  private onHandshake(conn: C, msg: Record<string, unknown>): void {
    const value = (
      msg.handshake && typeof msg.handshake === 'object' ? msg.handshake : msg
    ) as unknown
    const candidateId =
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof (value as Record<string, unknown>).instanceId === 'string' &&
      String((value as Record<string, unknown>).instanceId).trim()
        ? String((value as Record<string, unknown>).instanceId)
        : undefined
    const result = validateHandshake(value)
    if (!result.ok) {
      this.rejectHandshake(conn, result, candidateId)
      return
    }
    const hs = result.handshake
    // One socket owns one instance: switching instanceId would orphan the first.
    if (conn.instance && conn.instance.instanceId !== hs.instanceId) {
      this.rejectRebind(conn, hs)
      return
    }
    const previous = this.host.holder(hs.instanceId)
    // A connection still answering heartbeats is not replaced — otherwise any
    // local process (or a page that guessed the instanceId) could take over a
    // running Blender. A silent one may be superseded (an addon restart).
    if (previous && previous !== conn && Date.now() - previous.lastSeen <= this.heartbeatMs) {
      this.rejectLiveDuplicate(conn, hs)
      return
    }
    // The host owns the payload: only it can map PY_ROOT into the Blender path
    // form. `handshake_ok` ships it; the add-on applies it and answers
    // `settings_ack`. The instance is not registered until that ack lands.
    const built = buildSettings(this.runtime)
    const check = validateSettings(built.settings)
    if (!check.ok) {
      this.fail(conn, check.code, check.message, check.fix, hs.instanceId)
      return
    }
    conn.instance = hs
    if (previous && previous !== conn) this.host.failPending(hs.instanceId, 'instance reconnected')
    this.inFlight.set(conn, {
      handshake: hs,
      timer: setTimeout(() => {
        this.fail(
          conn,
          'ack_timeout',
          'addon 在 ' + String(this.ackTimeoutMs) + ' ms 内没有确认握手设置。',
          '检查 Blender 控制台是否卡在导入 dsh_blender_runtime；确认 addon 与宿主版本一致后重连。',
        )
      }, this.ackTimeoutMs),
      superseded: previous && previous !== conn ? previous : null,
    })
    this.host.sendFrame(conn, {
      type: 'handshake_ok',
      gatewayId: this.host.gatewayId,
      protocol: ADDON_PROTOCOL_VERSION,
      instanceId: hs.instanceId,
      epoch: conn.epoch,
      settings: check.settings,
    })
    this.host.event({
      type: 'settings_sent',
      instanceId: hs.instanceId,
      epoch: conn.epoch,
      keys: Object.keys(check.settings),
    })
  }

  private onSettingsAck(conn: C, msg: Record<string, unknown>): void {
    if (!conn.instance) {
      this.host.sendFrame(conn, {
        type: 'protocol_error',
        message: 'settings_ack 只能出现在握手之后。',
      })
      return
    }
    const flight = this.inFlight.get(conn)
    // A duplicate ack after readiness is a no-op: the instance already speaks
    // for the tree it verified, and re-registering would reset connectedAt.
    if (!flight) return
    if (typeof msg.error === 'string' && msg.error) {
      this.fail(
        conn,
        'settings_failed',
        'addon 拒绝应用握手设置：' + msg.error,
        '按上面的原因修正（根路径/权限/导入失败）后重连。',
      )
      return
    }
    const parsed = validateSettingsAck(msg.settings)
    if (!parsed.ok) {
      this.fail(
        conn,
        'invalid_field',
        'settings_ack 格式错误：' + parsed.message,
        '升级 addon 到 2.2.0 后重连。',
      )
      return
    }
    const ack = parsed.ack
    const runtimeFailure = ack.failed.find((item) => item.key === 'runtime')
    if (runtimeFailure) {
      this.fail(
        conn,
        'settings_failed',
        'addon 无法应用 runtime 设置：' + runtimeFailure.error,
        '确认 Blender 能读取 ' + ack.runtime.root + '（权限、盘符映射），然后重连。',
      )
      return
    }
    if (ack.runtime.manifest_mismatch.length) {
      this.fail(
        conn,
        'manifest_mismatch',
        'addon 读到的文件与宿主清单不一致：' + ack.runtime.manifest_mismatch.slice(0, 3).join(', '),
        '确认 addon 与宿主指向同一份 blender/python/dsh_blender_runtime（重装插件或重启 Blender 后重连）。',
      )
      return
    }
    clearTimeout(flight.timer)
    this.inFlight.delete(conn)
    const hs = flight.handshake
    const view: AddonInstanceView = {
      instanceId: hs.instanceId,
      kind: hs.kind,
      version: hs.version,
      protocol: hs.protocol,
      project: hs.project,
      capabilities: hs.capabilities.slice(),
      ready: true,
      connectedAt: Date.now(),
      lastSeen: Date.now(),
      epoch: conn.epoch,
      settings: settingsViewOf(ack, conn.epoch),
    }
    // No second `handshake_ok`: the add-on already has the payload and starts
    // serving right after its ack. This call emits the readiness event.
    this.host.register(view, flight.superseded, conn)
  }

  private onSettingsUpdateAck(conn: C, msg: Record<string, unknown>): void {
    const instanceId = conn.instance?.instanceId
    if (!instanceId) return
    const parsed = validateSettingsUpdateAck(msg)
    if (!parsed.ok) {
      this.host.event({ type: 'settings_update_invalid', instanceId, error: parsed.message })
      return
    }
    const view = this.host.view(instanceId)
    if (!view || !view.settings) return
    // A stale ack (older revision, or a previous connection's epoch) must not
    // move the view backwards; a duplicate revision is a no-op, not an error.
    if (parsed.ack.epoch && parsed.ack.epoch !== view.settings.epoch) return
    // Revision 0 means "no ordering information" (an older add-on); apply it,
    // otherwise the first update after a host restart would be silently lost.
    if (parsed.ack.settings_rev > 0) {
      if (parsed.ack.settings_rev < view.settings.settings_rev) return
      if (parsed.ack.settings_rev === view.settings.settings_rev) return
    }
    mergeSettings(view.settings, parsed.ack)
    view.settings.settings_rev = Math.max(view.settings.settings_rev, parsed.ack.settings_rev)
    view.lastSeen = Date.now()
    this.host.event({
      type: 'settings_updated',
      instanceId,
      applied: parsed.ack.applied,
      failed: parsed.ack.failed,
      settings_rev: parsed.ack.settings_rev,
    })
  }

  /**
   * Send a diff as `settings_update`; returns the revision it was sent under or
   * 0 when the instance cannot take one (not registered, no in-flight settings).
   */
  updateSettings(conn: C | null, settings: Record<string, unknown>): number {
    if (!conn || !conn.instance) return 0
    const view = this.host.view(conn.instance.instanceId)
    if (!view || !view.settings) return 0
    const rev = (conn.settingsRev || 0) + 1
    conn.settingsRev = rev
    this.host.sendFrame(conn, {
      type: 'settings_update',
      settings,
      settings_rev: rev,
      epoch: conn.epoch,
    })
    this.host.event({
      type: 'settings_update_sent',
      instanceId: conn.instance.instanceId,
      settings_rev: rev,
    })
    return rev
  }

  // -- rejections --------------------------------------------------------
  private rejectHandshake(
    conn: C,
    result: Extract<HandshakeResult, { ok: false }>,
    candidateId?: string,
  ): void {
    // Keep `upgrade_required`: doctor turns it into the "upgrade the add-on"
    // branch instead of "the add-on is not running".
    const ids = candidateId ? [candidateId] : []
    this.host.error({
      ...result,
      at: Date.now(),
      reason: result.message,
      ...(candidateId ? { instanceId: candidateId, instanceIds: ids } : {}),
      epoch: conn.epoch,
    })
    this.host.sendFrame(conn, {
      type: 'handshake_error',
      stage: 'handshake',
      code: result.code,
      message: result.message,
      fix: result.fix,
      ...(result.upgrade_required ? { upgrade_required: true } : {}),
    })
    this.host.event({
      type: 'handshake_rejected',
      code: result.code,
      epoch: conn.epoch,
      reason: result.message,
      instanceIds: ids,
    })
    this.laterDestroy(conn, result.message)
  }

  private rejectRebind(conn: C, hs: { instanceId: string }): void {
    const message =
      '该连接已绑定实例 ' +
      String(conn.instance?.instanceId) +
      '，不能在同一连接上切换 instanceId。'
    const fix = '为新的 instanceId 建立新的 WebSocket 连接。'
    const ids = [conn.instance?.instanceId, hs.instanceId].filter(
      (x): x is string => typeof x === 'string' && x.length > 0,
    )
    this.host.error({
      stage: 'handshake',
      code: 'invalid_field',
      message,
      fix,
      at: Date.now(),
      reason: message,
      instanceId: hs.instanceId,
      instanceIds: ids,
      epoch: conn.epoch,
    })
    this.host.sendFrame(conn, {
      type: 'handshake_error',
      stage: 'handshake',
      code: 'invalid_field',
      message,
      fix,
    })
    this.host.event({
      type: 'handshake_rejected',
      code: 'invalid_field',
      epoch: conn.epoch,
      reason: message,
      instanceIds: ids,
    })
  }

  private rejectLiveDuplicate(conn: C, hs: { instanceId: string }): void {
    const message = '实例 ' + hs.instanceId + ' 已有活动连接；旧连接会先被心跳回收，之后才能重连。'
    const fix = '等待旧连接断开（或心跳回收）后再重连该实例。'
    this.host.error({
      stage: 'handshake',
      code: 'instance_in_use',
      message,
      fix,
      at: Date.now(),
      reason: message,
      instanceId: hs.instanceId,
      instanceIds: [hs.instanceId],
      epoch: conn.epoch,
    })
    this.host.sendFrame(conn, {
      type: 'error',
      code: 'instance_in_use',
      message,
    })
    this.host.event({
      type: 'handshake_rejected',
      code: 'instance_in_use',
      epoch: conn.epoch,
      reason: message,
      instanceIds: [hs.instanceId],
    })
    conn.instance = null
    this.host.destroy(conn, 4009, 'instance in use')
  }

  /** Fail the in-flight exchange: remember why and drop the socket. */
  private fail(conn: C, code: string, message: string, fix: string, candidateId?: string): void {
    const flight = this.inFlight.get(conn)
    if (flight) clearTimeout(flight.timer)
    this.inFlight.delete(conn)
    const instanceId = conn.instance?.instanceId ?? candidateId
    const ids = instanceId ? [instanceId] : []
    this.host.error({
      stage: 'handshake',
      code,
      message,
      fix,
      at: Date.now(),
      reason: message,
      ...(instanceId ? { instanceId, instanceIds: ids } : {}),
      epoch: conn.epoch,
    })
    this.host.sendFrame(conn, { type: 'handshake_error', stage: 'handshake', code, message, fix })
    this.host.event({
      type: 'handshake_rejected',
      code,
      epoch: conn.epoch,
      reason: message,
      instanceIds: ids,
    })
    this.laterDestroy(conn, message)
  }

  private laterDestroy(conn: C, message: string): void {
    // Give the error frame a chance to leave before the close frame.
    setTimeout(() => this.host.destroy(conn, 1008, message), 20)
  }
}

/** Copy an ack into the view so later update-acks can merge into it. */
export function settingsViewOf(ack: SettingsAck, epoch = 0): AddonSettingsView {
  return {
    settings_rev: 0,
    epoch,
    root: ack.runtime.root,
    form: ack.runtime.form,
    manifest_mismatch: ack.runtime.manifest_mismatch,
    stale_tree: (ack.runtime.stale_tree || []).slice(),
    manifest_ms: ack.runtime.manifest_ms,
    import_ms: ack.runtime.import_ms,
    applied: ack.applied.slice(),
    pending: ack.pending.slice(),
    ignored: ack.ignored.slice(),
    failed: ack.failed.slice(),
    blocked: ack.blocked.slice(),
    loaded_versions: { ...ack.loaded_versions },
    updated_at: 0,
  }
}

/** Merge a main-thread ack into a live view (idempotent). */
export function mergeSettings(view: AddonSettingsView, update: SettingsUpdateAck): void {
  for (const key of update.applied) {
    if (!view.applied.includes(key)) view.applied.push(key)
  }
  view.pending = view.pending.filter((key) => !update.applied.includes(key))
  for (const failure of update.failed) {
    if (!view.failed.some((item) => item.key === failure.key)) view.failed.push(failure)
  }
  if (update.loaded_versions) view.loaded_versions = { ...update.loaded_versions }
  view.updated_at = Date.now()
}
