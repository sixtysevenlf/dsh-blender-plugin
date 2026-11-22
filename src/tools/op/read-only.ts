/**
 * Host-side read-only op view.
 *
 * The lists live once in contracts/source/op-policy.json and are projected to
 * shared/protocol/op-policy.generated.ts. The Gateway /plan route skips the
 * lease gate for PLAN_READ_ONLY_OPS and the host-local vision ops, so blender_op
 * makes the same decision before it asks for a session.
 */
import { PLAN_HOST_LOCAL_OPS, PLAN_READ_ONLY_OPS } from '#shared/protocol/op-policy.generated.js'

/**
 * host-local 视觉 op：Gateway 进程内执行，不需要 GUI 会话、不需要 lease，
 * 因此调用时也不该声明 write_scope。
 */
export const HOST_LOCAL_OPS: string[] = [...PLAN_HOST_LOCAL_OPS]

export const READ_ONLY_OPS: string[] = [...PLAN_READ_ONLY_OPS, ...PLAN_HOST_LOCAL_OPS]

export const READ_ONLY = new Set<string>(READ_ONLY_OPS)
export const HOST_LOCAL = new Set<string>(HOST_LOCAL_OPS)

/** true = host-local op（Gateway 不让它碰会话，也不需要写作用域）。 */
export function isHostLocalOp(op: unknown): boolean {
  return HOST_LOCAL.has(String(op))
}
