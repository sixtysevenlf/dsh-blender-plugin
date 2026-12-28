/**
 * 3.9 只读传输基础守卫：记录判定与标识校验，供状态与可见性模块共用。
 */
const PLACEHOLDER_IDS = new Set(['unknown-agent', 'unknown-session'])

export interface MainAgent {
  id: string
  session: { id: string; header: Record<string, unknown> }
  options?: unknown
}
export interface AgentServices {
  agents: { get(id: string): unknown }
  subagents: { rootOf(agent: unknown): unknown }
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
export function validId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 256 || value.trim() !== value) return false
  if (PLACEHOLDER_IDS.has(value) || hasControl(value)) return false
  if (value === '.' || value === '..' || value.includes('/') || value.includes('\\')) return false
  return true
}
