/** Model-tool view of the host supervisor: one readiness rule for all six tools. */
import { BACKEND_HINT } from '../../constants.js'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import { toolError } from '../errors.js'
import type { ToolFailure } from '../errors.js'

/**
 * Ask the host supervisor for a ready Gateway. Returns null when ready, or the
 * canonical tool failure (structured GATEWAY_IN_USE, otherwise the tool's own
 * unreachable code) when it is not.
 */
export async function ensureGateway(
  binding: GatewayBinding,
  code: 'backend_unreachable' | 'gateway_unreachable' = 'backend_unreachable',
  hint: string = BACKEND_HINT,
): Promise<ToolFailure | null> {
  const ready = await binding.ensureReady()
  if (ready.ok) return null
  const failure = ready.failure
  if (failure) {
    return toolError(
      failure.code,
      {
        message: failure.root_cause,
        root_cause: failure.root_cause,
        fix: failure.fix,
        next_action: failure.fix,
        fallback: failure.fallback,
        evidence: failure.evidence,
      },
      failure.stage,
    )
  }
  return toolError(code, {
    message: '后端不可用（127.0.0.1:' + String(binding.endpoint().port) + '）',
    next_action: hint,
  })
}
