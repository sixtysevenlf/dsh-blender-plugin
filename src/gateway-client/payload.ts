/** Gateway payload helpers: NDJSON decoding and request/response shaping (no fetch). */
import { asRecord, isRecord, text } from '../contracts/dynamic.js'

/**
 * 解析 Gateway 响应：普通路由是整段 JSON；流式路由（/headless /worker /txn /preset）
 * 是 NDJSON，每 15 s 先写一行 {"heartbeat":true,...}，最后一行才是结果。
 * 解析失败时按行往前找最后一条非心跳 JSON，并记录心跳行数。
 */
export function parseBackendBody(body: unknown): Record<string, unknown> {
  const t = String(body == null ? '' : body)
  try {
    const parsed: unknown = JSON.parse(t)
    if (isRecord(parsed)) return parsed
  } catch {
    /* 流式响应，往下走 */
  }
  const lines = t
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  let last: Record<string, unknown> | null = null
  let beats = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    let parsed: unknown
    try {
      parsed = JSON.parse(lines[i]) as unknown
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    if (parsed.heartbeat === true) continue
    last = parsed
    break
  }
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed: unknown = JSON.parse(lines[i]) as unknown
      if (isRecord(parsed) && parsed.heartbeat === true) beats++
    } catch {
      /* 非 JSON 行 */
    }
  }
  if (last) {
    last.__heartbeats = beats
    last.__streamLines = lines.length
    return last
  }
  return {
    ok: false,
    raw: t.slice(-500),
    streamLines: lines.length,
    parseError: 'no JSON line found',
  }
}

/** v0.9.1：工具入参容错 —— harness 的 type:"json" 有时把对象给成**字符串**。 */
export function jsonPayload(v: unknown): Record<string, unknown> {
  if (v === undefined || v === null || v === '') return {}
  if (typeof v === 'string') {
    try {
      const parsed: unknown = JSON.parse(v)
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  if (typeof v === 'object' && !Array.isArray(v)) return { ...asRecord(v) }
  return {}
}

/** 409 leased → 给模型一句能照着做的话（而不是丢一段 JSON）。 */
export function leasedText(r: unknown): string | undefined {
  const body = asRecord(r)
  if (body.error !== 'leased') return undefined
  return (
    '写通道被别的会话占用（holder=' +
    text(body.holder) +
    '，剩余 ' +
    String(Math.round(Number(body.expiresInMs || 0) / 1000)) +
    's）。' +
    text(body.hint) +
    '；写 scope 由 blender_session action=grant 管理' +
    '\ncode: lease_conflict' +
    '\nnext_action: 等当前写操作结束或 release 后重试；写 scope 由 blender_session action=grant 管理'
  )
}
