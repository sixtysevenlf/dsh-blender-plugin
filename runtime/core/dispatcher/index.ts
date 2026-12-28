// plan/EXT 前缀路由入口（拆分自 dispatch.ts）
export interface PlanCallDeps {
  kernelBootstrap: string
  SESSION_NAME: string
  addon: import('../../transport/probes.js').AddonClient
  jobStart: (opts: Record<string, unknown>) => Record<string, unknown>
  /** 地址 → 一行 `import sys;sys.path.insert(0,<包根>);import dsh_blender_runtime.<d>.<m>`（作业/无头前导用）。 */
  pyImportExpr: (addr: string) => string
  paths: import('../../app-context.js').RuntimePaths
}

import { prepareEvidencePayload, routeMainPlanOps, routeModulePlanOps } from './plan-call.js'
import { routeExtRouting } from './ext-routing.js'
import { isLegacyModelingOp, modelingFailure } from './modeling.js'

async function routePlanCall(E: PlanCallDeps, op: unknown, payload: unknown): Promise<unknown> {
  const o = String(op || 'status')
  if (isLegacyModelingOp(o)) {
    return modelingFailure(
      'unsupported',
      'legacy /plan cannot call modeling_*; use the closed modeling envelope',
      { op: o },
    )
  }
  const withEvidence = await prepareEvidencePayload(E, o, payload)
  const main = await routeMainPlanOps(E, o, withEvidence)
  if (main.matched) return main.result
  const moduleRoute = await routeModulePlanOps(E, o, withEvidence)
  if (moduleRoute.matched) return moduleRoute.result
  const ext = await routeExtRouting(E, o, withEvidence)
  if (!ext.matched) return { ok: false, op: o, error: 'no route for ' + o }
  return ext.result
}

export function createPlanCallInner(E: PlanCallDeps) {
  return {
    planCallInner: (op: unknown, payload: unknown) => routePlanCall(E, op, payload),
  }
}
