import { isRecord } from '../../contracts/dynamic.js'
import { renderStructured } from '../../surfaces/core/render.js'
import type { ModelingOpBinding } from './execute.js'

export const render = renderStructured

function isModelingReceipt(value: unknown, legal: readonly string[]): boolean {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.op === 'string' &&
    legal.includes(value.op)
  )
}

/** 新建模回执用安全渲染；旧 envelope/PlanReceipt 保持原呈现。 */
export function renderOpValue(
  args: unknown,
  value: unknown,
  modeling: ModelingOpBinding,
  legal: readonly string[],
): unknown {
  if (isModelingReceipt(value, legal)) return modeling.render(value)
  return renderStructured(args, value)
}
