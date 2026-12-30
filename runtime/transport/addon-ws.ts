// Addon control channel: handshake contract + the Gateway-side WebSocket endpoint.
// The addon dials the Gateway; the Gateway never dials the addon. Every request
// carries a requestId and every response must echo it.
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, Server } from 'node:http'
import type { Socket } from 'node:net'
import {
  acceptKey,
  closePayload,
  encodeClose,
  encodeFrame,
  encodeText,
  OP_BINARY,
  OP_CLOSE,
  OP_CONTINUATION,
  OP_PING,
  OP_PONG,
  OP_TEXT,
  parseFrames,
} from './ws.js'
import type { WsFrame } from './ws.js'
import {
  ADDON_PROTOCOL_VERSION,
  HEARTBEAT_DEAD_MS,
  HEARTBEAT_MS,
  MAX_MESSAGE_BYTES,
} from './gateway-schema.generated.js'
import { checkUpgrade } from './addon-handshake.js'
import { AddonHandshakeHost } from './addon-handshake-host.js'
import type { RuntimeEnv } from '../app-context.js'
import type { HandshakeHost } from './addon-handshake-host.js'
import { AddonRequestBroker } from './addon-requests.js'
import { GatewayChannelError } from './addon-errors.js'
import type { EventLogger, ObservationContext } from '#shared/observability/types.js'

import type { AddonHandshake, AddonHandshakeError, AddonInstanceView } from './addon-handshake.js'

export { validateHandshake, gatewayInstances, gatewayHandshakeError } from './addon-handshake.js'
export type {
  AddonHandshake,
  AddonHandshakeError,
  AddonInstanceView,
  HandshakeResult,
} from './addon-handshake.js'

export {
  ADDON_KINDS,
  ADDON_PROTOCOL_VERSION,
  ADDON_VERSION,
  ADDON_WS_PATH,
  HEARTBEAT_DEAD_MS,
  HEARTBEAT_MS,
  GATEWAY_DEFAULT_PORT,
} from './gateway-schema.generated.js'

export { GatewayChannelError, classifyAddonFailure } from './addon-errors.js'
export type { GatewayChannelErrorDetails, AddonFailureClassification } from './addon-errors.js'

interface Connection {
  socket: Socket
  epoch: number
  instance: AddonHandshake | null
  buffer: Buffer
  fragments: Buffer[]
  fragmentOpcode: number | null
  fragmentBytes: number
  lastSeen: number
  closed: boolean
  /** Last `settings_update` revision sent on this connection (0 before one). */
  settingsRev?: number
  /** Canonical log_state received after handshake but before settings_ack registration. */
  pendingLogState?: NonNullable<AddonInstanceView['logState']>
}

export interface AddonGatewayOptions {
  gatewayId?: string
  heartbeatMs?: number
  deadAfterMs?: number
  maxMessageBytes?: number
  /** How long to wait for `settings_ack`; tests shorten it, production uses the schema value. */
  settingsAckTimeoutMs?: number
  onEvent?: (event: Record<string, unknown>) => void
  runtime?: RuntimeEnv
  events?: EventLogger
  logger?: EventLogger
  clock?: () => number
  bpyEvidence?: BpyEvidenceClearer
}

/**
 * Gateway-side addon endpoint. Attach to the single HTTP server with attach();
 * the /addon upgrade path shares that server's port (no second listener).
 */
function normalizeAddonLogState(
  raw: Record<string, unknown>,
  fallbackInstanceId: string | null,
): NonNullable<AddonInstanceView['logState']> {
  const str = (v: unknown, fallback = ''): string =>
    typeof v === 'string' ? v.slice(0, 512) : fallback
  const num = (v: unknown, fallback = 0): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return {
    logDir: str(raw.logDir),
    logPath: str(raw.logPath),
    pid: num(raw.pid),
    level: str(raw.level, 'info'),
    maxBytes: num(raw.maxBytes),
    keep: num(raw.keep),
    degraded: raw.degraded === true,
    lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 500) : null,
    instanceId: str(raw.instanceId, fallbackInstanceId || ''),
  }
}

interface BpyEvidenceClearer {
  clear(instanceId?: string): void
}

export class AddonGateway {
  readonly gatewayId: string
  readonly instances = new Map<string, AddonInstanceView>()
  /** Most recent rejected handshake, so /doctor can report a version mismatch. */
  lastHandshakeError: AddonHandshakeError | null = null
  /** Bounded handshake rejection history (most recent last). */
  readonly handshakeHistory: AddonHandshakeError[] = []
  private readonly bpyEvidence?: BpyEvidenceClearer
  private readonly sockets = new Set<Connection>()
  private readonly broker: AddonRequestBroker<Connection>
  private readonly heartbeatMs: number
  private readonly deadAfterMs: number
  private readonly maxMessageBytes: number
  private readonly onEvent?: (event: Record<string, unknown>) => void
  private readonly logger?: EventLogger
  private readonly clock: () => number
  private readonly handshakeHost: AddonHandshakeHost<Connection>
  private heartbeat: NodeJS.Timeout | null = null
  private nextEpoch = 1
  private closed = false

  constructor(opts: AddonGatewayOptions = {}) {
    this.bpyEvidence = opts.bpyEvidence
    this.gatewayId = opts.gatewayId || 'gw-' + randomUUID()
    this.heartbeatMs = opts.heartbeatMs || HEARTBEAT_MS
    this.deadAfterMs = opts.deadAfterMs || HEARTBEAT_DEAD_MS
    this.maxMessageBytes = opts.maxMessageBytes || MAX_MESSAGE_BYTES
    this.onEvent = opts.onEvent
    this.logger = opts.events ?? opts.logger
    this.clock = opts.clock ?? (() => Date.now())
    // Identity validation, the duplicate guards and the settings exchange live in
    // their own module; every side effect comes back through this host interface.
    // A literal of closures (not `this`) keeps the API object acyclic: the
    // engine's trajectory wrapper walks it recursively and would loop on a
    // gateway → host → gateway cycle.
    const host: HandshakeHost<Connection> = {
      gatewayId: this.gatewayId,
      sendFrame: (conn, msg) => this.sendJson(conn, msg),
      destroy: (conn, code, reason) => this.destroyConnection(conn, code, reason),
      failPending: (instanceId, message) => this.failPending(instanceId, message),
      holder: (instanceId) => this.connectionFor(instanceId),
      view: (instanceId) => this.instances.get(instanceId) || null,
      register: (view, superseded, conn) => this.registerInstance(view, superseded, conn),
      error: (error) => this.recordHandshakeRejection(error),
      event: (event) => this.onEvent?.(event),
    }
    if (!opts.runtime) throw new Error('AddonGateway requires the Gateway runtime')
    this.handshakeHost = new AddonHandshakeHost(host, {
      heartbeatMs: this.heartbeatMs,
      settingsAckTimeoutMs: opts.settingsAckTimeoutMs,
      runtime: opts.runtime,
    })
    this.broker = new AddonRequestBroker<Connection>({
      resolve: (sendOpts) => {
        const resolved = this.resolveInstance(sendOpts?.instanceId)
        return { instance: resolved.instance, connection: resolved.connection }
      },
      write: (connection, body) => {
        connection.socket.write(encodeText(body))
      },
      logger: this.logger,
      onEvent: this.onEvent,
      clock: this.clock,
    })
  }

  private now(): number {
    try {
      return this.clock()
    } catch {
      return Date.now()
    }
  }

  private recordHandshakeRejection(error: AddonHandshakeError | null): void {
    if (!error) {
      this.lastHandshakeError = null
      return
    }
    const at = error.at || this.now()
    const normalized: AddonHandshakeError = {
      ...error,
      at,
      reason: error.reason ?? error.message,
    }
    this.lastHandshakeError = normalized
    this.handshakeHistory.push(normalized)
    if (this.handshakeHistory.length > 20)
      this.handshakeHistory.splice(0, this.handshakeHistory.length - 20)
    const ids =
      normalized.instanceIds && normalized.instanceIds.length
        ? normalized.instanceIds.slice()
        : normalized.instanceId
          ? [normalized.instanceId]
          : []
    for (const id of ids) {
      const view = this.instances.get(id)
      if (!view) continue
      view.lastHandshakeFailure = {
        stage: normalized.stage,
        code: normalized.code,
        message: normalized.message,
        reason: normalized.reason,
        ...(normalized.fix ? { fix: normalized.fix } : {}),
        ...(normalized.upgrade_required ? { upgrade_required: true } : {}),
        at,
      }
    }
    const fields = {
      stage: normalized.stage,
      code: normalized.code,
      reason: normalized.reason ?? normalized.message,
      message: normalized.message,
      instanceIds: ids,
      instanceId: ids[0],
      ...(normalized.fix ? { fix: normalized.fix } : {}),
      ...(normalized.upgrade_required ? { upgradeRequired: true } : {}),
      at,
    }
    try {
      this.logger?.warn('addon_handshake_rejected', fields)
    } catch {
      /* logging must not break handshake handling */
    }
    this.onEvent?.({ type: 'addon_handshake_rejected', ...fields })
  }

  /**
   * Push a settings diff to a connected instance (`settings_update`). The
   * revision is scoped to the connection epoch, so a host restart cannot be
   * mistaken for a duplicate revision. Returns the revision sent, or 0.
   */
  updateSettings(instanceId: string, settings: Record<string, unknown>): number {
    return this.handshakeHost.updateSettings(this.connectionFor(instanceId), settings)
  }

  /** Attach the /addon WebSocket upgrade path to the Gateway HTTP server. */
  attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket as Socket, head))
    this.heartbeat = setInterval(() => this.sweepHeartbeat(), this.heartbeatMs)
    this.heartbeat.unref?.()
  }

  list(): AddonInstanceView[] {
    return Array.from(this.instances.values()).map((x) => ({
      ...x,
      capabilities: x.capabilities.slice(),
    }))
  }

  /** Wait until the first addon is ready; used by engine.start without spawning anything. */
  async ensure(): Promise<void> {
    return
  }

  async send(
    type: string,
    params: Record<string, unknown> = {},
    timeoutMs = 120000,
    opts: { instanceId?: string; context?: ObservationContext } = {},
  ): Promise<unknown> {
    return this.broker.send(type, params, timeoutMs, { instanceId: opts.instanceId }, opts.context)
  }

  /**
   * Write one fire-and-forget frame: no requestId, no pending entry and no
   * timeout. Used by presence, which must never look like a request/response.
   */
  notify(
    type: string,
    params: Record<string, unknown> = {},
    opts: { instanceId?: string } = {},
  ): boolean {
    const { connection } = this.resolveInstance(opts.instanceId)
    const body = JSON.stringify({ type, params: params || {} })
    try {
      connection.socket.write(encodeText(body))
      return true
    } catch {
      return false
    }
  }

  close(): void {
    this.closed = true
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    for (const conn of this.sockets) this.destroyConnection(conn, 1001, 'gateway stopped')
    this.sockets.clear()
    this.instances.clear()
    this.broker.close('Gateway 已停止')
  }

  private resolveInstance(instanceId?: string): {
    instance: AddonInstanceView
    connection: Connection
  } {
    if (instanceId) {
      const view = this.instances.get(instanceId)
      const conn = view ? this.connectionFor(instanceId) : null
      if (!view || !conn || !view.ready) {
        throw new GatewayChannelError(
          'transport',
          'instance_not_found',
          '没有可路由的 Blender 实例：' + instanceId,
          this.list().map((x) => x.instanceId),
        )
      }
      return { instance: view, connection: conn }
    }
    const ready = this.list().filter((x) => x.ready)
    if (ready.length === 0) {
      throw new GatewayChannelError(
        'transport',
        'no_addon',
        '没有 Blender addon 连接到 Gateway（应为 ' +
          ADDON_PROTOCOL_VERSION +
          ' 协议）；先启动 Blender 并确认扩展已连接。',
      )
    }
    if (ready.length > 1) {
      throw new GatewayChannelError(
        'transport',
        'ambiguous_instance',
        '有多个 Blender 实例连接，调用必须显式给 instanceId：' +
          ready.map((x) => x.instanceId).join(' / '),
        ready.map((x) => x.instanceId),
      )
    }
    const only = ready[0]
    const conn = this.connectionFor(only.instanceId)
    if (!conn) {
      throw new GatewayChannelError(
        'transport',
        'instance_not_found',
        '没有可路由的 Blender 实例：' + only.instanceId,
        this.list().map((x) => x.instanceId),
      )
    }
    return { instance: only, connection: conn }
  }

  private connectionFor(instanceId: string): Connection | null {
    for (const conn of this.sockets) {
      if (conn.instance && conn.instance.instanceId === instanceId && !conn.closed) return conn
    }
    return null
  }

  private handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): void {
    if (this.closed) {
      socket.destroy()
      return
    }
    const { reject, key } = checkUpgrade(req)
    if (reject) {
      // Built from parts: a literal newline in the source would send LF-only.
      const head = 'HTTP/1.1 ' + String(reject.status) + ' ' + reject.text
      const crlf = String.fromCharCode(13, 10)
      socket.write(head + crlf + 'Content-Length: 0' + crlf + crlf)
      socket.destroy()
      return
    }
    const accept = acceptKey(key)
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n',
    )
    socket.setNoDelay(true)
    const conn: Connection = {
      socket,
      epoch: this.nextEpoch++,
      instance: null,
      buffer: head && head.length ? Buffer.from(head) : Buffer.alloc(0),
      fragments: [],
      fragmentOpcode: null,
      fragmentBytes: 0,
      lastSeen: Date.now(),
      closed: false,
    }
    this.sockets.add(conn)
    socket.on('data', (chunk: Buffer) => this.onData(conn, chunk))
    socket.on('error', () => this.dropConnection(conn))
    socket.on('end', () => this.dropConnection(conn))
    socket.on('close', () => this.dropConnection(conn))
    this.onEvent?.({ type: 'connection_open', epoch: conn.epoch })
    if (conn.buffer.length) this.onData(conn, Buffer.alloc(0))
  }

  private onData(conn: Connection, chunk: Buffer): void {
    if (conn.closed) return
    conn.buffer = Buffer.concat([conn.buffer, chunk])
    const parsed = parseFrames(conn.buffer, {
      requireMask: true,
      maxMessageBytes: this.maxMessageBytes,
    })
    conn.buffer = parsed.rest
    if (parsed.error) {
      this.destroyConnection(conn, 1002, parsed.error)
      return
    }
    for (const frame of parsed.frames) this.onFrame(conn, frame)
  }

  private onFrame(conn: Connection, frame: WsFrame): void {
    conn.lastSeen = Date.now()
    if (frame.opcode === OP_PING) {
      conn.socket.write(encodeFrame(OP_PONG, frame.payload))
      return
    }
    if (frame.opcode === OP_PONG) return
    if (frame.opcode === OP_CLOSE) {
      const p = closePayload(frame.payload)
      this.destroyConnection(conn, p.code === null ? 1000 : p.code, p.reason)
      return
    }
    if (frame.opcode === OP_BINARY || frame.opcode === OP_TEXT) {
      if (frame.fin) {
        this.onMessage(conn, frame.payload)
        return
      }
      conn.fragmentOpcode = frame.opcode
      conn.fragments = [frame.payload]
      conn.fragmentBytes = frame.payload.length
      return
    }
    if (frame.opcode === OP_CONTINUATION) {
      if (conn.fragmentOpcode === null) {
        this.destroyConnection(conn, 1002, 'unexpected continuation frame')
        return
      }
      conn.fragments.push(frame.payload)
      conn.fragmentBytes += frame.payload.length
      if (conn.fragmentBytes > this.maxMessageBytes) {
        this.destroyConnection(conn, 1009, 'message too large')
        return
      }
      if (frame.fin) {
        const payload = Buffer.concat(conn.fragments)
        conn.fragments = []
        conn.fragmentBytes = 0
        const op = conn.fragmentOpcode
        conn.fragmentOpcode = null
        if (op === OP_TEXT || op === OP_BINARY) this.onMessage(conn, payload)
      }
    }
  }

  private onMessage(conn: Connection, payload: Buffer): void {
    let msg: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(payload.toString('utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('not an object')
      msg = parsed as Record<string, unknown>
    } catch (e) {
      this.sendJson(conn, {
        type: 'protocol_error',
        message: '消息不是 JSON 对象：' + (e as Error).message,
      })
      return
    }
    if (AddonHandshakeHost.handles(msg.type)) {
      this.handshakeHost.onMessage(conn, msg)
      return
    }
    if (msg.type === 'heartbeat' || msg.type === 'pong') {
      conn.lastSeen = Date.now()
      return
    }
    if (msg.type === 'event') {
      const eventName =
        typeof msg.name === 'string' ? msg.name : typeof msg.event === 'string' ? msg.event : ''
      const instanceId = conn.instance?.instanceId || null
      if (eventName === 'log_state') {
        const payload =
          msg.payload && typeof msg.payload === 'object' && !Array.isArray(msg.payload)
            ? (msg.payload as Record<string, unknown>)
            : msg
        const logState = normalizeAddonLogState(payload, instanceId)
        if (instanceId) {
          const view = this.instances.get(instanceId)
          if (view && view.connected === true && view.epoch === conn.epoch) view.logState = logState
          else if (conn.instance?.instanceId === instanceId) conn.pendingLogState = logState
        }
        if (logState.degraded) {
          try {
            this.logger?.error('addon_log_degraded', {
              instanceId: logState.instanceId,
              logDir: logState.logDir,
              logPath: logState.logPath,
              pid: logState.pid,
              degraded: true,
              lastError: logState.lastError,
            })
          } catch {
            /* ignore */
          }
          this.onEvent?.({
            ...logState,
            type: 'addon_log_degraded',
          })
        }
      }
      this.onEvent?.({
        ...msg,
        type: 'event',
        instanceId: conn.instance?.instanceId || null,
      })
      return
    }
    if (
      typeof msg.requestId === 'string' ||
      (msg.requestId === undefined && msg.type === undefined)
    ) {
      if (this.broker.handleResponse(conn, msg)) return
      if (typeof msg.requestId === 'string') return
    }
    this.sendJson(conn, { type: 'protocol_error', message: '未知消息类型：' + String(msg.type) })
  }

  /** Register a ready instance and retire the connection it replaced. */
  registerInstance(
    view: AddonInstanceView,
    superseded: Connection | null,
    conn?: Connection,
  ): void {
    this.bpyEvidence?.clear(view.instanceId)
    view.connected = true
    view.lastHandshakeFailure = null
    if (conn?.pendingLogState && conn.pendingLogState.instanceId === view.instanceId) {
      view.logState = conn.pendingLogState
      conn.pendingLogState = undefined
    }
    this.instances.set(view.instanceId, view)
    this.lastHandshakeError = null
    try {
      this.logger?.info('addon_connected', {
        instanceId: view.instanceId,
        kind: view.kind,
        version: view.version,
        protocol: view.protocol,
        epoch: view.epoch,
        at: this.now(),
      })
    } catch {
      /* logging must not break registration */
    }
    this.onEvent?.({ type: 'addon_connected', instanceId: view.instanceId, epoch: view.epoch })
    // No second `handshake_ok` frame: the add-on already has the payload and
    // starts serving right after its ack. This event is the readiness signal the
    // session registry listens to.
    this.onEvent?.({ type: 'handshake_ok', instanceId: view.instanceId, epoch: view.epoch })
    // Close the silent connection only now: closing it before registration would
    // emit connection_closed and reap the session the new connection keeps.
    if (superseded) this.destroyConnection(superseded, 4001, 'instance reconnected')
  }

  private sendJson(conn: Connection, msg: Record<string, unknown>): void {
    if (conn.closed) return
    try {
      conn.socket.write(encodeText(JSON.stringify(msg)))
    } catch (e) {
      this.destroyConnection(conn, 1011, 'write failed')
    }
  }

  private sweepHeartbeat(): void {
    const now = Date.now()
    for (const conn of this.sockets) {
      if (conn.closed) continue
      if (now - conn.lastSeen > this.deadAfterMs) {
        this.destroyConnection(conn, 1001, 'heartbeat timeout')
        continue
      }
      try {
        conn.socket.write(encodeFrame(OP_PING, Buffer.alloc(0)))
      } catch (e) {
        this.destroyConnection(conn, 1011, 'heartbeat write failed')
      }
    }
  }

  private dropConnection(conn: Connection): void {
    if (conn.closed) return
    conn.closed = true
    this.handshakeHost.forget(conn)
    this.sockets.delete(conn)
    try {
      conn.socket.destroy()
    } catch (e) {
      /* already gone */
    }
    if (conn.instance) {
      const current = this.instances.get(conn.instance.instanceId)
      // Only the epoch that currently owns the instance speaks for it. A
      // superseded connection (instanceId reconnected) and a Gateway shutdown
      // must not emit connection_closed: that event reaps the live session.
      if (!this.closed && current && current.epoch === conn.epoch) {
        const at = this.now()
        const reason = 'addon 连接已断开：' + conn.instance.instanceId
        current.ready = false
        current.connected = false
        current.lastSeen = Date.now()
        current.lastDisconnect = { code: 'connection_closed', message: reason, reason, at }
        this.bpyEvidence?.clear(conn.instance.instanceId)
        this.failPending(conn.instance.instanceId, reason)
        try {
          this.logger?.error('addon_disconnected', {
            instanceId: conn.instance.instanceId,
            epoch: conn.epoch,
            code: 'connection_closed',
            reason,
            at,
          })
        } catch {
          /* logging must not break disconnect handling */
        }
        this.onEvent?.({
          type: 'addon_disconnected',
          instanceId: conn.instance.instanceId,
          epoch: conn.epoch,
          code: 'connection_closed',
          reason,
          at,
        })
        this.onEvent?.({
          type: 'connection_closed',
          instanceId: conn.instance.instanceId,
          epoch: conn.epoch,
        })
      }
    }
  }

  private destroyConnection(conn: Connection, code: number, reason: string): void {
    if (conn.closed) return
    try {
      conn.socket.write(encodeClose(code, reason))
    } catch (e) {
      /* ignore */
    }
    try {
      conn.socket.end()
    } catch (e) {
      /* ignore */
    }
    this.dropConnection(conn)
    setTimeout(() => {
      try {
        conn.socket.destroy()
      } catch (e) {
        /* ignore */
      }
    }, 50)
  }

  /** Exposed for AddonHandshakeHost: a reconnect invalidates in-flight requests. */
  failPending(instanceId: string, message: string): void {
    this.broker.failForInstance(instanceId, message, 'instance_disconnected')
  }
}

export { GatewayAddonClient } from './gateway-addon-client.js'
