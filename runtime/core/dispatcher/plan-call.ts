// plan/qc/audit 前缀路由（由 contracts/source/dispatch.json 生成表驱动）
import { extractLoop } from '../output/index.js'
import type { PlanCallDeps } from './index.js'
import { MAIN_ROUTES, MODULE_ROUTES } from './routes.generated.js'
import type { GuiRoute } from './routes.generated.js'
import { isLegacyModelingOp, modelingFailure } from './modeling.js'

export type RouteDecision = { matched: true; result: Promise<unknown> } | { matched: false }

export const hit = (result: unknown): RouteDecision => ({
  matched: true,
  result: Promise.resolve(result),
})
export const miss = (): RouteDecision => ({ matched: false })

/** evidence：先注入默认 view.path 再走契约层 */
export async function prepareEvidencePayload(
  E: PlanCallDeps,
  o: string,
  payload: unknown,
): Promise<unknown> {
  if (o !== 'evidence') return payload
  const { SESSION_NAME } = E
  const p: Record<string, unknown> =
    payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  const viewRec: Record<string, unknown> =
    p.view !== null && typeof p.view === 'object' ? (p.view as Record<string, unknown>) : {}
  if (!viewRec.path)
    viewRec.path = E.paths.blenderJoin(
      E.paths.WIN_TMP,
      'dsh_evidence_' + SESSION_NAME.replace(/[^A-Za-z0-9_.-]/g, '_') + '.png',
    )
  p.view = viewRec
  return p
}

/** 通用：把 op 派给 Blender 侧模块（地址来自 routing.json）的 dispatch(op, json) */
export async function dispatchViaKernelModule(
  E: PlanCallDeps,
  addr: string,
  subOp: string,
  payload: unknown,
  timeoutMs: number,
): Promise<unknown> {
  const body =
    'def _dsh_loop_text(_value):' +
    '\n    return _value if isinstance(_value, str) else _json.dumps(_value, ensure_ascii=False)' +
    '\nprint("LOOP " + _dsh_loop_text(K.api(' +
    JSON.stringify(addr) +
    ')["dispatch"](' +
    JSON.stringify(subOp) +
    ', _json.dumps(_json.loads(' +
    JSON.stringify(JSON.stringify(payload || {})) +
    ')))))'
  return extractLoop(
    await E.addon.send(
      'execute_code',
      { code: E.kernelBootstrap + '\nimport json as _json\n' + body },
      timeoutMs,
    ),
  )
}

/** 生成表共用的匹配/切片口径：exact 行按 op 全等，prefix 行按前缀命中。 */
export function routeMatches(route: GuiRoute, o: string): boolean {
  if (isLegacyModelingOp(o)) return false
  return route.match === 'exact' ? o === route.op : o.indexOf(route.prefix) === 0
}

/** 固定 sub（别名）优先；否则按表里的 strip 长度从 op 上切掉前缀。 */
function routeSubOp(route: GuiRoute, o: string): string {
  return route.sub === null ? o.slice(route.strip) : route.sub
}

async function handleQcRender(
  E: PlanCallDeps,
  route: GuiRoute,
  o: string,
  payload: unknown,
): Promise<unknown> {
  const p: Record<string, unknown> =
    payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  if (p.asJob) {
    const { pyImportExpr, jobStart } = E
    const mods = String(route.preload || 'render.qc,render.qc_render')
      .split(',')
      .map((addr) => String(addr).trim())
      .filter(Boolean)
      .map(pyImportExpr)
      .join(String.fromCharCode(10))
    const driver =
      'import json as _json' +
      String.fromCharCode(10) +
      'print("HEADLESS " + K.api(' +
      JSON.stringify(route.addr) +
      ')["render_views"](_json.loads(' +
      JSON.stringify(JSON.stringify(p)) +
      ')))'
    const j = jobStart({
      file: p.file,
      outdir: p.outdir || E.paths.WIN_TMP,
      engine: p.engine && String(p.engine) !== 'keep' ? String(p.engine) : 'eevee',
      timeoutMs: Number(p.timeoutMs) || 3600000,
      script: mods + String.fromCharCode(10) + driver,
    })
    return {
      ok: true,
      mode: 'job',
      jobId: j.id,
      ms: 0,
      outdir: j.outdir,
      logDir: j.logDir,
      jsonl: E.paths.blenderJoin(String(p.outdir || E.paths.WIN_TMP), 'render_views.jsonl'),
      job: j,
      hint:
        '长活已转作业层：blender_run(action=""status"/"collect", id="' +
        j.id +
        '") 跟进；产物与日志在 outdir/jobs/ 下',
    }
  }
  return dispatchViaKernelModule(E, route.addr, routeSubOp(route, o), p, route.timeoutMs)
}

const MONTAGE_KEYS = ['cols', 'tile', 'out', 'labels', 'grid', 'scale_m'] as const

function montageInvalid(error: string): Record<string, unknown> {
  return { ok: false, op: 'montage', code: 'invalid_params', error: 'montage: ' + error }
}

/** Adapt the public declarative payload to real Python kwargs; never forward unknown keys. */
export function montageKwargs(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return montageInvalid('args 必须是对象')
  const p = payload as Record<string, unknown>
  const unknown = Object.keys(p).filter(
    (k) => k !== 'images' && k !== 'paths' && !(MONTAGE_KEYS as readonly string[]).includes(k),
  )
  if (unknown.length) return montageInvalid('未知参数：' + unknown.join(', '))
  const imageList = p.images
  const pathList = p.paths
  if (imageList !== undefined && !Array.isArray(imageList))
    return montageInvalid('images 必须是路径数组')
  if (pathList !== undefined && !Array.isArray(pathList))
    return montageInvalid('paths 必须是路径数组')
  if (
    imageList !== undefined &&
    pathList !== undefined &&
    JSON.stringify(imageList) !== JSON.stringify(pathList)
  )
    return montageInvalid('images 与 paths 别名冲突，不能同时给不同列表')
  const paths = imageList !== undefined ? imageList : pathList
  if (!Array.isArray(paths) || paths.length === 0)
    return montageInvalid('必须提供非空的 images（或 paths）数组')
  const kwargs: Record<string, unknown> = { paths }
  for (const k of MONTAGE_KEYS) if (p[k] !== undefined) kwargs[k] = p[k]
  return kwargs
}

async function handleMontage(E: PlanCallDeps, route: GuiRoute, payload: unknown): Promise<unknown> {
  const kwargs = montageKwargs(payload)
  if (kwargs.ok === false) return kwargs
  const body =
    'print("LOOP " + _json.dumps(K.api(' +
    JSON.stringify(route.addr) +
    ')[' +
    JSON.stringify('montage') +
    '](**_json.loads(' +
    JSON.stringify(JSON.stringify(kwargs)) +
    ')), ensure_ascii=False))'
  return extractLoop(
    await E.addon.send(
      'execute_code',
      { code: E.kernelBootstrap + '\nimport json as _json\n' + body },
      route.timeoutMs,
    ),
  )
}

/** motion_/deliver_ 的模块 API 不是统一 dispatch，需要按函数名直调。 */
async function handleModuleAlias(
  E: PlanCallDeps,
  route: GuiRoute,
  o: string,
  payload: unknown,
): Promise<unknown> {
  const name = o.slice(route.strip)
  const body = [
    'import json as _json',
    'A = K.api(' + JSON.stringify(route.addr) + ')',
    'P = _json.loads(' + JSON.stringify(JSON.stringify(payload || {})) + ')',
    'if isinstance(P, dict) and isinstance(P.get("args"), dict): P = P["args"]',
    'print("LOOP " + (A["dispatch"](' +
      JSON.stringify(name) +
      ', _json.dumps(P)) if A.get("dispatch") else A[' +
      JSON.stringify(name) +
      '](**P)))',
  ].join(String.fromCharCode(10))
  return extractLoop(
    await E.addon.send('execute_code', { code: E.kernelBootstrap + '\n' + body }, route.timeoutMs),
  )
}

/** gui_* 走 dsh_view_api 的直调入口（名字固定带 gui_ 前缀）。 */
async function handleView(
  E: PlanCallDeps,
  route: GuiRoute,
  o: string,
  payload: unknown,
): Promise<unknown> {
  const name = 'gui_' + o.slice(route.strip)
  const body =
    'print("LOOP " + K.api(' +
    JSON.stringify(route.addr) +
    ')[' +
    JSON.stringify(name) +
    '](**_json.loads(' +
    JSON.stringify(JSON.stringify(payload || {})) +
    ')))'
  return extractLoop(
    await E.addon.send(
      'execute_code',
      { code: E.kernelBootstrap + '\nimport json as _json\n' + body },
      route.timeoutMs,
    ),
  )
}

/** render_* 的锁查询别名（render_lock_status -> status）在 routing.json 里显式声明。 */
async function handleRender(
  E: PlanCallDeps,
  route: GuiRoute,
  o: string,
  payload: unknown,
): Promise<unknown> {
  const rest = o.slice(route.strip)
  const sub = route.subAliases[rest] || rest
  const body =
    'print("LOOP " + K.api(' +
    JSON.stringify(route.addr) +
    ')["dispatch"](' +
    JSON.stringify(sub) +
    ', _json.dumps(_json.loads(' +
    JSON.stringify(JSON.stringify(payload || {})) +
    '))))'
  return extractLoop(
    await E.addon.send(
      'execute_code',
      { code: E.kernelBootstrap + '\nimport json as _json\n' + body },
      route.timeoutMs,
    ),
  )
}

/** 按生成行的 kind 选择调用形态；api/strip/sub/preload/timeout 一律来自 contracts/source/dispatch.json。 */
export async function handleRoute(
  E: PlanCallDeps,
  route: GuiRoute,
  o: string,
  payload: unknown,
): Promise<unknown> {
  switch (route.kind) {
    case 'qc-render':
      return handleQcRender(E, route, o, payload)
    case 'montage':
      return handleMontage(E, route, payload)
    case 'motion':
    case 'deliver':
      return handleModuleAlias(E, route, o, payload)
    case 'view':
      return handleView(E, route, o, payload)
    case 'render':
      return handleRender(E, route, o, payload)
    default:
      return dispatchViaKernelModule(E, route.addr, routeSubOp(route, o), payload, route.timeoutMs)
  }
}

async function routeTable(
  E: PlanCallDeps,
  o: string,
  payload: unknown,
  routes: readonly GuiRoute[],
): Promise<RouteDecision> {
  if (isLegacyModelingOp(o)) {
    return hit(
      modelingFailure(
        'unsupported',
        'legacy /plan cannot call modeling_*; use the closed modeling envelope',
        { op: o },
      ),
    )
  }
  for (const route of routes) {
    if (!routeMatches(route, o)) continue
    return hit(handleRoute(E, route, o, payload))
  }
  return miss()
}

export async function routeMainPlanOps(
  E: PlanCallDeps,
  o: string,
  payload: unknown,
): Promise<RouteDecision> {
  return routeTable(E, o, payload, MAIN_ROUTES)
}

export async function routeModulePlanOps(
  E: PlanCallDeps,
  o: string,
  payload: unknown,
): Promise<RouteDecision> {
  return routeTable(E, o, payload, MODULE_ROUTES)
}
