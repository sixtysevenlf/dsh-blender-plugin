/** Browser transport: never-throw host RPC calls and small helpers. */
import { asRecord, isRecord, text } from '../../../contracts/dynamic.js'
import type { FetchResult, WebCtx } from '../context.js'

export type Rpc = (channel: string, endpoint: string, payload: unknown) => Promise<unknown>

export type WebRpcOp =
  | 'host-state'
  | 'scene-items'
  | 'selection-latest'
  | 'selection-consume'
  | 'gateway-port-get'
  | 'gateway-port-set'

export interface TransportApi {
  getPresenceRpc(): Rpc | null
  setPresenceRpc(rpc: Rpc | null): void
  webRpc(op: WebRpcOp, payload?: Record<string, unknown>): Promise<FetchResult>
  errText(value: unknown): string
  serviceOf(ctx: WebCtx | null | undefined, name: string): unknown
  notifyError(deps: unknown, message: string): void
  readDraftInfo(sessionInput: unknown): { readable: boolean; draft: string }
}

/** Trim trailing slashes without a regex literal. */
export function stripTrailingSlashes(value: unknown): string {
  let out = text(value)
  while (out.length > 0 && out.charAt(out.length - 1) === '/') out = out.slice(0, -1)
  return out
}

export function errText(value: unknown): string {
  if (value === null || value === undefined) return '未知错误'
  if (typeof value === 'string') return value
  const record = asRecord(value)
  if (record.message) return String(record.message)
  return String(value)
}

export function serviceOf(ctx: WebCtx | null | undefined, name: string): unknown {
  try {
    if (ctx && typeof ctx.get === 'function') return ctx.get(name)
    if (ctx) return ctx[name]
  } catch {
    /* ignore */
  }
  return undefined
}

export function notifyError(deps: unknown, message: string): void {
  try {
    const fallback = asRecord(deps).fallbackInput
    const input = asRecord(fallback)
    if (typeof input.notify === 'function')
      (input.notify as (level: string, text: string) => void)('error', message)
  } catch {
    /* silent */
  }
}

export function readDraftInfo(sessionInput: unknown): { readable: boolean; draft: string } {
  try {
    const state = asRecord(sessionInput).state
    const store = asRecord(state)
    if (typeof store.getSnapshot === 'function') {
      const snapshot = asRecord((store.getSnapshot as () => unknown)())
      if (typeof snapshot.draft === 'string') return { readable: true, draft: snapshot.draft }
    }
  } catch {
    /* ignore */
  }
  return { readable: false, draft: '' }
}

/** Stateful facade: the bound host RPC slot and the restricted web endpoint. */
export function createTransport(): TransportApi {
  let presenceRpc: Rpc | null = null

  async function webRpc(op: WebRpcOp, payload: Record<string, unknown> = {}): Promise<FetchResult> {
    if (!presenceRpc) {
      return {
        ok: false,
        status: 0,
        body: null,
        error: 'DSH 连接服务不可用',
        errorCode: 'rpc_unavailable',
        details: {},
      }
    }
    try {
      const response = asRecord(await presenceRpc('/dsh-blender', 'web', { ...payload, op }))
      if (response.ok === true) {
        return {
          ok: true,
          status: 200,
          body: response.value === undefined ? null : response.value,
          error: null,
        }
      }
      const error = asRecord(response.error)
      const code = text(error.code) || 'rpc_failed'
      const details = isRecord(error.details) ? { ...error.details } : {}
      return {
        ok: false,
        status: 0,
        body: null,
        error: text(error.message) || text(response.error) || 'RPC 调用失败',
        errorCode: code,
        details,
      }
    } catch (error) {
      return { ok: false, status: 0, body: null, error: errText(error) }
    }
  }

  return {
    getPresenceRpc: () => presenceRpc,
    setPresenceRpc: (rpc) => {
      presenceRpc = rpc
    },
    webRpc,
    errText,
    serviceOf,
    notifyError,
    readDraftInfo,
  }
}
