/** Browser transport: never-throw fetch, backend address and small helpers. */
import { asRecord, text } from '../../../contracts/dynamic.js'
import type { FetchResult, WebCtx, WebWindow } from '../context.js'
import { DEFAULT_BACKEND, LS_BACKEND_KEY } from './constants.js'

export type Rpc = (channel: string, endpoint: string, payload: unknown) => Promise<unknown>

export interface TransportApi {
  backend(): string
  setConfiguredBackend(value: string): void
  resolveConfiguredBackend(ctx: WebCtx | null | undefined): string
  getPresenceRpc(): Rpc | null
  setPresenceRpc(rpc: Rpc | null): void
  fetchJSON(url: string, init?: RequestInit): Promise<FetchResult>
  postJSON(url: string, payload: unknown): Promise<FetchResult>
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

export function webWindow(): WebWindow | null {
  try {
    return window as WebWindow
  } catch {
    return null
  }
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

/** Never-throw JSON fetch: failures become `{ok:false, status, body:null, error}`. */
export async function fetchJSON(url: string, init?: RequestInit): Promise<FetchResult> {
  let response: Response | null
  try {
    const win = webWindow()
    if (!win || typeof win.fetch !== 'function')
      return { ok: false, status: 0, body: null, error: 'fetch unavailable' }
    response = await win.fetch(url, init)
  } catch (error) {
    return { ok: false, status: 0, body: null, error: errText(error) }
  }
  const status = response && typeof response.status === 'number' ? response.status : 0
  const httpOk = !!(response && response.ok)
  let body: unknown
  try {
    body = response ? await response.json() : null
  } catch {
    body = null
  }
  return { ok: httpOk, status, body, error: null }
}

export function postJSON(url: string, payload: unknown): Promise<FetchResult> {
  return fetchJSON(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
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

/** Stateful facade: the backend override and the host RPC slot. */
export function createTransport(): TransportApi {
  let configuredBackend = DEFAULT_BACKEND
  let presenceRpc: Rpc | null = null

  /** Re-read localStorage on every call so console overrides apply immediately. */
  function backend(): string {
    try {
      const value = webWindow()?.localStorage.getItem(LS_BACKEND_KEY)
      if (value) return stripTrailingSlashes(value)
    } catch {
      /* private mode / no localStorage */
    }
    return configuredBackend
  }

  function setConfiguredBackend(value: string): void {
    configuredBackend = stripTrailingSlashes(value)
  }

  /** Priority: window override > ctx.config.{backend,host,blenderBackend} > default. */
  function resolveConfiguredBackend(ctx: WebCtx | null | undefined): string {
    try {
      const globalValue = webWindow()?.__DSH_BLENDER_BACKEND__
      if (typeof globalValue === 'string' && globalValue) return stripTrailingSlashes(globalValue)
    } catch {
      /* ignore */
    }
    try {
      const config = ctx?.config
      if (config) {
        for (const key of ['backend', 'host', 'blenderBackend']) {
          const value = config[key]
          if (typeof value === 'string' && value) return stripTrailingSlashes(value)
        }
      }
    } catch {
      /* ignore */
    }
    return DEFAULT_BACKEND
  }

  return {
    backend,
    setConfiguredBackend,
    resolveConfiguredBackend,
    getPresenceRpc: () => presenceRpc,
    setPresenceRpc: (rpc) => {
      presenceRpc = rpc
    },
    fetchJSON,
    postJSON,
    errText,
    serviceOf,
    notifyError,
    readDraftInfo,
  }
}
