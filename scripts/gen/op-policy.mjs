// @ts-check
/**
 * scripts/gen/op-policy.mjs — render shared/protocol/op-policy.generated.ts from
 * contracts/source/op-policy.json.
 *
 * One policy source for the Gateway gate, the runtime catalog and the host
 * tools: read-only / host-local / session-read op sets plus the per-route
 * policies. The generated module also carries the single pure evaluator so no
 * consumer re-implements the decision.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as prettier from 'prettier'
import { sourceSha256 } from './source-hash.mjs'
import { loadModeling, modelingProvenance, tsConst } from './modeling.mjs'
import { errorCodes } from './tools.mjs'

export const SOURCE = 'contracts/source/op-policy.json'
export const OUTPUT = 'shared/protocol/op-policy.generated.ts'

const fail = (message) => {
  throw new Error('op-policy: ' + message)
}

const readJson = (root, file) => {
  let raw
  try {
    raw = fs.readFileSync(path.join(root, file), 'utf8')
  } catch (error) {
    fail('cannot read ' + file + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  try {
    return { raw, config: JSON.parse(raw) }
  } catch (error) {
    fail(file + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
}

function validate(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config))
    fail('top level must be an object')
  if (config.version !== 1) fail('version must be 1')
  const lists = ['readOnlyOps', 'hostLocalOps', 'sessionReadOps']
  const seen = new Map()
  for (const key of lists) {
    if (!Array.isArray(config[key])) fail(key + ' must be an array')
    for (const op of config[key]) {
      if (typeof op !== 'string' || !op) fail(key + ' entries must be non-empty strings')
      if (seen.has(op)) fail('op ' + op + ' is listed in both ' + seen.get(op) + ' and ' + key)
      seen.set(op, key)
    }
  }
  // Session-free ops are an explicit subset of the existing read-only/local lists.
  // They are not a fourth disjoint storage list: catalog and vision_* already live in
  // readOnlyOps/hostLocalOps; this subset says which of those may skip the /plan session gate.
  if (config.sessionFreeOps !== undefined) {
    if (!Array.isArray(config.sessionFreeOps)) fail('sessionFreeOps must be an array')
    const free = new Set()
    for (const op of config.sessionFreeOps) {
      if (typeof op !== 'string' || !op) fail('sessionFreeOps entries must be non-empty strings')
      if (free.has(op)) fail('duplicate sessionFreeOps op ' + op)
      const owner = seen.get(op)
      // ext_mesh_check is a pure local checker that predates the readOnly/hostLocal tables.
      const knownLocalExtra = op === 'ext_mesh_check'
      if (owner === 'sessionReadOps' || (!owner && !knownLocalExtra))
        fail(
          'sessionFreeOps op ' +
            op +
            ' must be explicitly known local (readOnlyOps, hostLocalOps, or ext_mesh_check)',
        )
      free.add(op)
    }
  }
  const policies = config.routePolicies
  if (!policies || typeof policies !== 'object' || Array.isArray(policies))
    fail('routePolicies must be an object')
  for (const [route, policy] of Object.entries(policies)) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy))
      fail('routePolicies.' + route + ' must be an object')
    if (policy.readOnlyOps !== undefined) {
      if (!Array.isArray(policy.readOnlyOps))
        fail('routePolicies.' + route + '.readOnlyOps must be an array')
      for (const op of policy.readOnlyOps) {
        if (typeof op !== 'string' || !op)
          fail('routePolicies.' + route + '.readOnlyOps entries must be non-empty strings')
      }
    }
    for (const ref of ['readOnlyOpsRef', 'hostLocalOpsRef', 'sessionReadOpsRef']) {
      if (policy[ref] !== undefined && !lists.includes(policy[ref]))
        fail('routePolicies.' + route + '.' + ref + ' must name a top-level op list')
    }
    if (policy.writeScope !== undefined && policy.writeScope !== 'exclusive')
      fail('routePolicies.' + route + '.writeScope must be exclusive')
    if (policy.isolatedBypass !== undefined && typeof policy.isolatedBypass !== 'boolean')
      fail('routePolicies.' + route + '.isolatedBypass must be boolean')
    if (
      policy.readOnlyCommandAccess !== undefined &&
      typeof policy.readOnlyCommandAccess !== 'string'
    )
      fail('routePolicies.' + route + '.readOnlyCommandAccess must be a string')
    if (policy.readOnlyCommands !== undefined) {
      if (!Array.isArray(policy.readOnlyCommands))
        fail('routePolicies.' + route + '.readOnlyCommands must be an array')
      for (const name of policy.readOnlyCommands) {
        if (typeof name !== 'string' || !name)
          fail('routePolicies.' + route + '.readOnlyCommands entries must be non-empty strings')
      }
    }
    if (policy.pyLock !== undefined) {
      if (!policy.pyLock || typeof policy.pyLock !== 'object' || Array.isArray(policy.pyLock))
        fail('routePolicies.' + route + '.pyLock must be an object')
      if (policy.pyLock.skipWhen !== 'waitMs>0')
        fail('routePolicies.' + route + '.pyLock.skipWhen must be waitMs>0')
    }
    if (policy.dryRun !== undefined) {
      if (!policy.dryRun || typeof policy.dryRun !== 'object' || Array.isArray(policy.dryRun))
        fail('routePolicies.' + route + '.dryRun must be an object')
      if (policy.dryRun.readOnly !== true)
        fail('routePolicies.' + route + '.dryRun.readOnly must be true')
    }
  }
}

const quote = (value) => JSON.stringify(value)

function listLiteral(name, values) {
  return [
    'export const ' + name + ' = [',
    ...values.map((value) => '  ' + quote(value) + ','),
    '] as const',
  ].join('\n')
}

function renderCode(config, hash, modeling) {
  const policies = config.routePolicies
  const lines = [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + SOURCE,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + hash,
    '',
    listLiteral('PLAN_READ_ONLY_OPS', config.readOnlyOps),
    '',
    'export const PLAN_READ_ONLY: ReadonlySet<string> = new Set(PLAN_READ_ONLY_OPS)',
    '',
    listLiteral('PLAN_HOST_LOCAL_OPS', config.hostLocalOps),
    '',
    'export const PLAN_HOST_LOCAL: ReadonlySet<string> = new Set(PLAN_HOST_LOCAL_OPS)',
    '',
    listLiteral('PLAN_SESSION_FREE_OPS', config.sessionFreeOps || []),
    '',
    'export const PLAN_SESSION_FREE: ReadonlySet<string> = new Set(PLAN_SESSION_FREE_OPS)',
    '',
    '/** Explicit opt-in for Gateway-local /plan handlers that never touch a session or lease. */',
    'export function isSessionFreePlanOp(op: string): boolean {',
    '  return PLAN_SESSION_FREE.has(op)',
    '}',
    '',
    listLiteral('PLAN_SESSION_READ_OPS', config.sessionReadOps),
    '',
    'export const PLAN_SESSION_READ: ReadonlySet<string> = new Set(PLAN_SESSION_READ_OPS)',
    '',
    'export type RoutePolicy = {',
    '  readonly readOnlyOps?: readonly string[]',
    '  readonly readOnlyOpsRef?: string',
    '  readonly hostLocalOpsRef?: string',
    '  readonly sessionReadOpsRef?: string',
    "  readonly writeScope?: 'exclusive'",
    '  readonly isolatedBypass?: boolean',
    '  readonly readOnlyCommandAccess?: string',
    '  readonly readOnlyCommands?: readonly string[]',
    "  readonly pyLock?: { readonly skipWhen: 'waitMs>0' }",
    '  readonly dryRun?: { readonly readOnly: true; readonly sessionReadStillNeedsSession?: boolean }',
    '}',
    '',
    'export const ROUTE_POLICIES: Readonly<Record<string, RoutePolicy>> = ' +
      JSON.stringify(policies, null, 2),
    '',
    'export interface PlanGateMode {',
    '  /** Catalog read-only or host-local op: no session, no write gate. */',
    '  readOnly: boolean',
    '  /** Session-read op: session required, still no write grant. */',
    '  sessionRead: boolean',
    '  /** Resolve a ready session before dispatch. */',
    '  needsSession: boolean',
    '}',
    '',
    '/** Single evaluator for /plan: catalog reads, dry-run and session-read rules. */',
    'export function planGateMode(op: string, dryRun: boolean): PlanGateMode {',
    '  const catalogRead = PLAN_READ_ONLY.has(op) || PLAN_HOST_LOCAL.has(op)',
    '  const sessionFree = PLAN_SESSION_FREE.has(op)',
    '  const noSession = sessionFree || PLAN_HOST_LOCAL.has(op)',
    '  const sessionReadOp = !catalogRead && !sessionFree && PLAN_SESSION_READ.has(op)',
    '  const dryRunRead = dryRun && !sessionReadOp',
    '  // readOnly here means "no write grant", not "no GUI session": audit_mesh is readOnly but needs a scene.',
    '  const readOnly = dryRunRead || catalogRead || sessionFree',
    '  const sessionRead = !readOnly && sessionReadOp',
    '  return { readOnly, sessionRead, needsSession: noSession ? false : sessionRead ? true : !dryRun }',
    '}',
    '',
    '/** Read-only op list declared for a route policy, if that route has one. */',
    'export function readOnlyOpsFor(route: string): readonly string[] | null {',
    '  const policy = ROUTE_POLICIES[route]',
    '  if (!policy) return null',
    '  if (policy.readOnlyOps) return policy.readOnlyOps',
    "  if (policy.readOnlyOpsRef === 'readOnlyOps') return PLAN_READ_ONLY_OPS",
    '  return null',
    '}',
    '',
    '/** True when the route treats this op as read-only (gate may be skipped). */',
    'export function isReadOnlyRouteOp(route: string, op: string): boolean {',
    '  const policy = ROUTE_POLICIES[route]',
    '  if (!policy) return false',
    '  const list = readOnlyOpsFor(route)',
    '  if (list && list.includes(op)) return true',
    "  if (policy.hostLocalOpsRef === 'hostLocalOps' && PLAN_HOST_LOCAL.has(op)) return true",
    '  return false',
    '}',
    '',
    '/** /cmd read policy: wire ping and catalog commands declared with access=read. */',
    'export function isReadOnlyCommand(name: string, access: string | undefined): boolean {',
    '  const policy = ROUTE_POLICIES.cmd',
    '  if (!policy) return false',
    '  if (policy.readOnlyCommands && policy.readOnlyCommands.includes(name)) return true',
    '  return policy.readOnlyCommandAccess !== undefined && access === policy.readOnlyCommandAccess',
    '}',
    '',
    '/** /worker isolated:true skips the global write lease (session ownership still applies). */',
    'export function workerIsolatedBypass(): boolean {',
    '  return ROUTE_POLICIES.worker?.isolatedBypass === true',
    '}',
    '',
    '/** /txn always asks for the exclusive scope, regardless of a narrower body scope. */',
    "export function txnWriteScope(): 'exclusive' {",
    "  return ROUTE_POLICIES.txn?.writeScope ?? 'exclusive'",
    '}',
    '',
    '/** /act with waitMs>0 leaves the py lock to beginPy so the wait can happen. */',
    'export function actSkipsPyLock(waitMs: number): boolean {',
    "  return ROUTE_POLICIES.act?.pyLock?.skipWhen === 'waitMs>0' && waitMs > 0",
    '}',
    '',
  ]
  if (modeling.actions.length) {
    lines.push(
      ...modelingProvenance(modeling, '//'),
      '',
      tsConst('MODELING_OP_POLICY', modeling.policy),
      '',
    )
  }
  return lines.join('\n')
}

async function prettierOptions(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.prettierrc.json'), 'utf8'))
  } catch {
    return {}
  }
}

export async function render(root, modeling = loadModeling(root, new Set(errorCodes(root)))) {
  const { raw, config } = readJson(root, SOURCE)
  validate(config)
  const hash = sourceSha256(raw)
  const options = await prettierOptions(root)
  const content = await prettier.format(renderCode(config, hash, modeling), {
    ...options,
    parser: 'typescript',
    filepath: path.join(root, OUTPUT),
  })
  return {
    files: [{ file: OUTPUT, content }],
    readOnly: config.readOnlyOps.length,
    hostLocal: config.hostLocalOps.length,
    sessionRead: config.sessionReadOps.length,
  }
}
