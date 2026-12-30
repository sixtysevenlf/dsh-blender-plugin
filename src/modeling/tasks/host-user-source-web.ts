/** Web 薄适配：1.3 实测未取得专项可信用户事件，明确 unavailable，真实路径持续阻断高风险豁免。 */
import type { HostUserDecisionCapability, TrustedUserEventSource } from './human-decisions.js'

const CAPABILITY: HostUserDecisionCapability = Object.freeze({
  status: 'unavailable',
  target: 'web',
  reason: 'no_dedicated_trusted_user_event',
  highRiskExemption: 'blocked',
})

export function createWebHostUserSource(): TrustedUserEventSource {
  return Object.freeze({
    target: 'web' as const,
    capability: () => CAPABILITY,
    install: (_handler: (event: unknown) => void) => () => {},
  })
}
