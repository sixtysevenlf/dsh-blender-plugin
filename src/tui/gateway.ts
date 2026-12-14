/** TUI view of the shared Gateway client: UI polling swallows failures as null. */
import type { GatewayClient } from '../gateway-client/index.js'

export type Json = Record<string, unknown>

const UI_TIMEOUT_MS = 1500

export async function uiGetJson(
  client: GatewayClient,
  path: string,
  signal?: AbortSignal,
  timeoutMs = UI_TIMEOUT_MS,
): Promise<Json | null> {
  try {
    const result = await client.requestJson<Json>(
      { method: 'GET', path, timeoutMs },
      signal,
    )
    return result.ok ? result.value : null
  } catch {
    return null
  }
}

export async function uiPostJson(
  client: GatewayClient,
  path: string,
  body: unknown,
): Promise<Json | null> {
  try {
    const result = await client.requestJson<Json>({
      method: 'POST',
      path,
      body,
      timeoutMs: UI_TIMEOUT_MS,
    })
    return result.ok ? result.value : null
  } catch {
    return null
  }
}
