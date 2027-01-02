/** Binary Gateway helpers: one still frame or one custom-view render. */
import { createHash } from 'node:crypto'
import { asRecord } from '../contracts/dynamic.js'
import type { GatewayClient } from './index.js'

export interface FrameResult {
  png: Uint8Array
  ms: number
  hash: string
}

export interface ViewResult extends FrameResult {
  meta: Record<string, unknown> | null
}

function hashOf(bytes: Uint8Array): string {
  return createHash('md5').update(bytes).digest('hex').slice(0, 8)
}

async function bytesOrThrow(
  client: GatewayClient,
  path: string,
  timeoutMs: number,
  body?: unknown,
) {
  const result = await client.requestBytes({
    method: body === undefined ? 'GET' : 'POST',
    path,
    body,
    timeoutMs,
  })
  if (!result.ok) {
    throw new Error(
      'Gateway 二进制请求失败（HTTP ' +
        String(result.failure.http) +
        '）· ' +
        String(result.failure.root_cause),
    )
  }
  return result.value
}

/** 拉一帧 PNG 字节（含耗时）；full=true 走整窗 screenshot，给了 area 才抓单个编辑器。 */
export async function fetchFrame(
  client: GatewayClient,
  size: number,
  full = false,
  area: number | null = 0,
  instanceId = '',
  sessionId = '',
): Promise<FrameResult> {
  const t0 = Date.now()
  const suffix =
    (instanceId ? '&instanceId=' + encodeURIComponent(instanceId) : '') +
    (sessionId ? '&sessionId=' + encodeURIComponent(sessionId) : '')
  const path =
    '/frame.png?' +
    (full
      ? 'full=1' + (area === null ? '' : '&area=' + String(area)) + '&size=' + String(size)
      : 'size=' + String(size)) +
    suffix
  const response = await bytesOrThrow(client, path, 60000)
  return {
    png: response.bytes,
    ms: Date.now() - t0,
    hash: hashOf(response.bytes),
  }
}

/** 自定义视角出图：POST /view（view.py）——不动物体、不动用户视口。 */
export async function fetchView(
  client: GatewayClient,
  spec: unknown,
  timeoutMs = 180000,
  instanceId = '',
  sessionId = '',
  captureId?: string,
): Promise<ViewResult> {
  const t0 = Date.now()
  const body = {
    ...asRecord(spec),
    ...(instanceId ? { instanceId } : {}),
    ...(sessionId ? { sessionId } : {}),
  }
  const path = captureId ? '/view?capture_id=' + encodeURIComponent(captureId) : '/view'
  const response = await bytesOrThrow(client, path, timeoutMs, body)
  let meta: Record<string, unknown> | null
  try {
    const rawHdr = String(response.headers['x-dsh-view'] || 'null')
    // 头值 URL 编码（非 ASCII 不能进头）—— 老后端是裸 JSON，两种都兼容
    const txt = rawHdr.indexOf('%7B') === 0 ? decodeURIComponent(rawHdr) : rawHdr
    const candidate: unknown = JSON.parse(txt)
    meta = candidate !== null && typeof candidate === 'object' ? asRecord(candidate) : null
  } catch {
    meta = null
  }
  return {
    png: response.bytes,
    ms: Date.now() - t0,
    meta,
    hash: hashOf(response.bytes),
  }
}
