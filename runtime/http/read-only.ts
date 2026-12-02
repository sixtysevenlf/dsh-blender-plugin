// Route/op read-only projection from the generated policy. Pure: no lease or
// session state, so tests and the router can share it.
import { isReadOnlyRouteOp } from '#shared/protocol/op-policy.generated.js'

export function isReadOnly(path: string, op: unknown): boolean {
  return isReadOnlyRouteOp(String(path).replace(/^\//, ''), String(op))
}
