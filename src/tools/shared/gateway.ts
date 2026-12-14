/** Model-tool view of the host supervisor: one readiness rule for all six tools. */
import { BACKEND_HINT } from '../../constants.js'
import { supervisorFor } from '../../host/supervisor-wiring.js'
import { toolError } from '../errors.js'
import type { ToolFailure } from '../errors.js'

/**
 * Ask the host supervisor for a ready Gateway. Returns null when ready, or the
 * canonical tool failure (structured GATEWAY_IN_USE, otherwise the tool's own
 * unreachable code) when it is not.
 */
export async function ensureGateway(
  port: number,
  code: 'backend_unreachable' | 'gateway_unreachable' = 'backend_unreachable',
  hint: string = BACKEND_HINT,
): Promise<ToolFailure | null> {
  const ready = await supervisorFor(port).ensureReady()
  if (ready.ok) return null
  const failure = ready.failure
  return toolError(failure ? failure.code : code, {
    message: failure ? failure.root_cause : '后端不可用（127.0.0.1:' + String(port) + '）',
    next_action: failure ? failure.fix : hint,
  })
}
