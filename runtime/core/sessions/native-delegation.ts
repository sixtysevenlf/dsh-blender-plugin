import type { CallerIdentity } from './types.js'

export interface NativeRelation {
  readonly parentId: string
  readonly childId: string
  readonly runId: string
  live: boolean
}
// Binding is attached only to the request object verified by this App, not to HTTP fields.
const proof = Symbol('active native delegation')
export function bindNativeRelation(caller: CallerIdentity, relation: NativeRelation) {
  Object.defineProperty(caller, proof, { value: relation, enumerable: false })
}
export function nativeRelation(caller: CallerIdentity): NativeRelation | undefined {
  const relation = (caller as CallerIdentity & { [proof]?: NativeRelation })[proof]
  return relation?.live ? relation : undefined
}
