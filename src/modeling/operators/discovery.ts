import type { ModelingOpBinding } from '../../tools/op/index.js'
import {
  buildKernelModelingOpParameters,
  buildKernelModelingOpOutputSchema,
  type KernelModelingSurface,
} from '../../contracts/modeling-op.js'
import { isPlainRecord } from './registry.js'
import { rejectedReceipt } from './receipt.js'
import type { OperatorSelectors } from '../rollout.js'

/** Keep separate route authority for tasks, scene operators and fixed compute handlers. */
export function composeOperatorSurface(
  base: ModelingOpBinding | undefined,
  pure: ModelingOpBinding | undefined,
  selectors: OperatorSelectors,
  recipe?: ModelingOpBinding['recipe'],
): ModelingOpBinding | undefined {
  // Reserve configured recipes even if the scene kernel is absent at startup.
  if (!base && !pure && !recipe) return undefined
  const computed = new Set(pure?.ops ?? [])
  const scene = base?.kernel
  const compute = pure?.kernel
  const surface: KernelModelingSurface = {
    ...(compute?.inputEncodings ? { inputEncodings: compute.inputEncodings } : {}),
    ...(scene?.objectBatch ? { objectBatch: scene.objectBatch } : {}),
    legalOps: () => [...new Set([...(scene?.legalOps() ?? []), ...(compute?.legalOps() ?? [])])],
    parameters: (host = []) => buildKernelModelingOpParameters(host, surface),
    outputSchema: (host = []) => buildKernelModelingOpOutputSchema(host, surface),
  }
  const plain = base?.ops.filter((name) => name.startsWith('modeling_task_')) ?? []
  return {
    ops: [...new Set([...(base?.ops ?? []), ...computed])],
    ...(scene || compute ? { kernel: surface } : {}),
    ...(recipe ? { recipe } : {}),
    availableOps: () => [
      ...selectors.taskInvocation(
        () => [],
        () => plain,
      ),
      ...surface.legalOps(),
    ],
    invoke(args, exec) {
      const target = typeof args.op === 'string' && computed.has(args.op) ? pure : base
      if (target) return target.invoke(args, exec)
      return Promise.resolve(
        rejectedReceipt(typeof args.op === 'string' ? args.op : '', 'unsupported'),
      )
    },
    render(value) {
      const target =
        isPlainRecord(value) && typeof value.op === 'string' && computed.has(value.op) ? pure : base
      return (target ?? pure)?.render(value) ?? []
    },
  }
}
