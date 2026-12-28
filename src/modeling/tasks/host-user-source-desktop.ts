/** Desktop 薄适配：1.3 实测仅有 owner/approval 审计，不能证明专项人工决定，明确 unavailable。 */
import type { HostUserDecisionCapability, TrustedUserEventSource } from './human-decisions.js'

const CAPABILITY: HostUserDecisionCapability = Object.freeze({
  status: 'unavailable',
  target: 'desktop',
  reason: 'no_dedicated_trusted_user_event',
  highRiskExemption: 'blocked',
})

export function createDesktopHostUserSource(): TrustedUserEventSource {
  return Object.freeze({
    target: 'desktop' as const,
    capability: () => CAPABILITY,
    install: (_handler: (event: unknown) => void) => () => {},
  })
}
