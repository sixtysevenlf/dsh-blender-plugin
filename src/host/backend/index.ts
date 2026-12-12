/** host/backend 公共入口：端口解析、健康探测、超时包装与暂停开关。 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ABORT_HINT, HERE, HOSTNAME } from '../../constants.js'
import { asRecord } from '../../contracts/dynamic.js'
import { callerHeaders, execSignal } from '../exec-context.js'

export { childAlive, getChild, killChildHandle, spawnChild } from './spawn.js'
export { killBackendByCmd } from './process-scan.js'

/**
 * 端口解析（与 runtime/config.ts 同一套来源，避免两处配置漂移）：
 *   插件配置 port → DSH_BLENDER_GATEWAY_PORT / DSH_BLENDER_HTTP_PORT → $DSH_BLENDER_CONFIG
 *   → <包根>/dsh-blender.config.json → ~/.dsh/dsh-blender.config.json → 39877
 */
export function resolveHttpPort(): number {
  const env = Number(process.env.DSH_BLENDER_GATEWAY_PORT || process.env.DSH_BLENDER_HTTP_PORT)
  if (Number.isFinite(env) && env > 0) return env
  const cands = [
    process.env.DSH_BLENDER_CONFIG,
    path.join(HERE, '..', 'dsh-blender.config.json'),
    path.join(os.homedir(), '.dsh', 'dsh-blender.config.json'),
  ].filter((p): p is string => Boolean(p))
  for (const p of cands) {
    try {
      const j = asRecord(JSON.parse(readFileSync(p, 'utf8')))
      const n = Number(j.gatewayPort ?? j.httpPort)
      if (Number.isFinite(n) && n > 0) return n
    } catch {
      /* 没这个文件或不是 JSON：跳过 */
    }
  }
  return 39877
}

/** 用户用 op=stop 显式停过 → 看护不再自动拉起（op=start 解除） */
let paused = false

/** Fetch /health and parse it; null when the port is down or the body is not JSON. */
export async function probeHealth(
  port: number,
  timeoutMs = 1500,
): Promise<Record<string, unknown> | null> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(base(port) + '/health', { signal: ac.signal })
    if (!r.ok) return null
    return asRecord(await r.json())
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function base(port: number): string {
  return 'http://' + HOSTNAME + ':' + String(port)
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function probe(port: number, timeoutMs = 1500): Promise<boolean> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(base(port) + '/health', { signal: ac.signal })
    return r.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * v0.9.2：合并「本插件内部超时」与「宿主 exec.signal」。
 * 两条都只影响**等待**：服务端已开始的 Blender 侧任务照旧跑完（headless/job 既有语义
 * = 客户端断连 ≠ 任务失败，按 runId 回收）。
 */
export async function withTimeout(
  path: string,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const ac = new AbortController()
  const ext = execSignal()
  let fired = false
  const timer = setTimeout(() => {
    fired = true
    ac.abort()
  }, timeoutMs)
  const signal = ext ? AbortSignal.any([ext, ac.signal]) : ac.signal
  try {
    const headers = new Headers((init && init.headers) || undefined)
    for (const [name, value] of Object.entries(callerHeaders())) headers.set(name, value)
    return await fetch(path, { ...(init || {}), headers, signal })
  } catch (e: unknown) {
    if (!fired && ext && ext.aborted) throw new Error(ABORT_HINT, { cause: e })
    throw e
  } finally {
    clearTimeout(timer)
  }
}

/** 用户用 op=stop 显式停过 → 看护不再自动拉起（op=start 解除）。跨模块经访问器读写，保持 live 状态只有一份。 */
export function isPaused(): boolean {
  return paused
}
export function setPaused(v: boolean): void {
  paused = v
}
