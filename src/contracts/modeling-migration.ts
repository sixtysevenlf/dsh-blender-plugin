/**
 * Pure classification helpers for the migrated modeling action families.
 *
 * Contracts stay free of modeling rollout policy: callers pass the generated
 * descriptor/schema tables they already own. H host-local and registered C
 * pure-compute reads are SDK-legal without evidence; P blender-session actions
 * are only frozen kernel declarations and require trusted evidence issuance.
 */
export type ModelingOwner = 'H' | 'P' | 'C'
export type ModelingTier = 'host-local' | 'blender-session' | 'pure-compute'
export type ModelingEffect = 'read' | 'write'

export interface ModelingActionDescriptor {
  readonly op: string
  readonly owner: string
  readonly tier: string
  readonly effect: string
  readonly roles: readonly string[]
  readonly summary: string
}

export function isHostLocalDescriptor(descriptor: ModelingActionDescriptor): boolean {
  return descriptor.owner === 'H' && descriptor.tier === 'host-local'
}

export function isPureComputeReadDescriptor(descriptor: ModelingActionDescriptor): boolean {
  return (
    descriptor.owner === 'C' && descriptor.tier === 'pure-compute' && descriptor.effect === 'read'
  )
}

export function isBlenderSessionDescriptor(descriptor: ModelingActionDescriptor): boolean {
  return descriptor.owner === 'P' && descriptor.tier === 'blender-session'
}

export function registeredModelingDescriptor(
  op: string,
  descriptors: ReadonlyMap<string, ModelingActionDescriptor>,
  schemas: Readonly<Record<string, unknown>>,
  actionOrder: readonly string[],
): ModelingActionDescriptor | undefined {
  if (!actionOrder.includes(op)) return undefined
  const descriptor = descriptors.get(op)
  if (!descriptor || descriptor.op !== op) return undefined
  if (!Object.hasOwn(schemas, op)) return undefined
  return descriptor
}

export function isLegalHostOrPureReadOp(
  op: string,
  descriptors: ReadonlyMap<string, ModelingActionDescriptor>,
  schemas: Readonly<Record<string, unknown>>,
  actionOrder: readonly string[],
): boolean {
  const descriptor = registeredModelingDescriptor(op, descriptors, schemas, actionOrder)
  if (!descriptor) return false
  return isHostLocalDescriptor(descriptor) || isPureComputeReadDescriptor(descriptor)
}

export function isFrozenKernelAction(
  op: string,
  descriptors: ReadonlyMap<string, ModelingActionDescriptor>,
  schemas: Readonly<Record<string, unknown>>,
  actionOrder: readonly string[],
): boolean {
  const descriptor = registeredModelingDescriptor(op, descriptors, schemas, actionOrder)
  return descriptor !== undefined && isBlenderSessionDescriptor(descriptor)
}

export function orderModelingOps(ops: readonly string[], actionOrder: readonly string[]): string[] {
  const index = new Map(actionOrder.map((op, position) => [op, position]))
  const seen = new Set<string>()
  const unique: Array<{ op: string; position: number }> = []
  for (const op of ops) {
    if (typeof op !== 'string' || seen.has(op)) continue
    seen.add(op)
    unique.push({ op, position: unique.length })
  }
  return unique
    .map((entry) => ({ ...entry, at: index.get(entry.op) }))
    .sort((left, right) => {
      if (left.at === undefined && right.at === undefined) return left.position - right.position
      if (left.at === undefined) return 1
      if (right.at === undefined) return -1
      return left.at - right.at
    })
    .map((entry) => entry.op)
}
