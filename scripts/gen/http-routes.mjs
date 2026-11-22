// @ts-check
/**
 * scripts/gen/http-routes.mjs — render runtime/http/routes.generated.ts from
 * contracts/source/routes.json.
 *
 * The projection carries the ordered 29 contract paths and the 23 dispatch
 * route specs with their declared gate and op policy. scripts/gen.mjs owns
 * writing and --check; the app slice wires ROUTE_SPECS into the router.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import * as prettier from 'prettier'

export const SOURCE = 'contracts/source/routes.json'
export const OUTPUT = 'runtime/http/routes.generated.ts'
const POLICY_SOURCE = 'contracts/source/op-policy.json'
const GATES = new Set(['none', 'read', 'write', 'policy'])

const fail = (message) => {
  throw new Error('http-routes: ' + message)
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

function validate(config, policies) {
  if (!config || typeof config !== 'object' || Array.isArray(config))
    fail('top level must be an object')
  if (config.version !== 1) fail('version must be 1')
  if (!Array.isArray(config.contractPaths) || config.contractPaths.length === 0)
    fail('contractPaths must be a non-empty array')
  const seenPaths = new Set()
  for (const entry of config.contractPaths) {
    if (typeof entry !== 'string' || !entry.startsWith('/'))
      fail('contractPaths entries must be absolute paths: ' + String(entry))
    if (seenPaths.has(entry)) fail('duplicate contract path ' + entry)
    seenPaths.add(entry)
  }
  if (!Array.isArray(config.routes) || config.routes.length === 0)
    fail('routes must be a non-empty array')
  const routePolicyNames = new Set(Object.keys(policies.routePolicies || {}))
  const ids = new Set()
  for (const [index, route] of config.routes.entries()) {
    const at = 'routes[' + index + ']'
    if (!route || typeof route !== 'object' || Array.isArray(route)) fail(at + ' must be an object')
    if (typeof route.id !== 'string' || !route.id) fail(at + ': id must be a non-empty string')
    if (ids.has(route.id)) fail(at + ': duplicate id ' + route.id)
    ids.add(route.id)
    if (typeof route.handler !== 'string' || !route.handler)
      fail(at + ': handler must be a non-empty string')
    if (!GATES.has(route.gate)) fail(at + ': gate must be none|read|write|policy')
    if (route.gate === 'policy') {
      if (typeof route.opPolicy !== 'string' || !route.opPolicy)
        fail(at + ': policy routes need opPolicy')
      if (!routePolicyNames.has(route.opPolicy))
        fail(at + ': opPolicy ' + route.opPolicy + ' is not declared in op-policy.json')
    } else if (route.opPolicy !== undefined) {
      fail(at + ': opPolicy is only allowed on policy routes')
    }
    if (route.method !== null && route.method !== 'GET' && route.method !== 'POST')
      fail(at + ': method must be null|GET|POST')
    const hasPaths = Array.isArray(route.paths)
    const hasExact = typeof route.exact === 'string'
    const hasPrefix = typeof route.prefix === 'string'
    if (hasPaths && (hasExact || hasPrefix)) fail(at + ': use paths or exact/prefix, not both')
    if (!hasPaths && !hasExact && !hasPrefix) fail(at + ': route needs paths, exact or prefix')
    if (hasPaths) {
      if (route.paths.length === 0) fail(at + ': paths must not be empty')
      for (const entry of route.paths) {
        if (typeof entry !== 'string' || !entry.startsWith('/'))
          fail(at + ': paths entries must be absolute paths')
      }
    }
    if (hasExact && !route.exact.startsWith('/')) fail(at + ': exact must be an absolute path')
    if (hasPrefix) {
      if (!route.prefix.endsWith('/')) fail(at + ': prefix must end with /')
      if (!route.prefix.startsWith('/')) fail(at + ': prefix must be an absolute path')
    }
  }
  const covered = new Set()
  for (const route of config.routes) {
    if (route.paths) for (const entry of route.paths) covered.add(entry)
    if (route.exact) covered.add(route.exact)
    if (route.prefix) {
      for (const entry of config.contractPaths)
        if (entry.startsWith(route.prefix)) covered.add(entry)
    }
  }
  const uncovered = config.contractPaths.filter((entry) => !covered.has(entry))
  if (uncovered.length) fail('contract paths not covered by any route: ' + uncovered.join(', '))
}

const quote = (value) => JSON.stringify(value)

function routeLiteral(route) {
  const fields = [
    'id: ' + quote(route.id),
    'handler: ' + quote(route.handler),
    'gate: ' + quote(route.gate) + ' as const',
  ]
  if (route.opPolicy) fields.push('opPolicy: ' + quote(route.opPolicy))
  fields.push('method: ' + (route.method === null ? 'null' : quote(route.method) + ' as const'))
  if (route.paths) fields.push('paths: [' + route.paths.map(quote).join(', ') + '] as const')
  if (route.exact) fields.push('exact: ' + quote(route.exact))
  if (route.prefix) fields.push('prefix: ' + quote(route.prefix))
  return '  { ' + fields.join(', ') + ' },'
}

function renderCode(config, hash) {
  return [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + SOURCE,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + hash,
    '',
    'export type RouteGate = ' + [...GATES].map(quote).join(' | '),
    '',
    'export interface RouteSpec {',
    '  readonly id: string',
    '  readonly handler: string',
    '  readonly gate: RouteGate',
    '  readonly opPolicy?: string',
    "  readonly method: 'GET' | 'POST' | null",
    '  readonly paths?: readonly string[]',
    '  readonly exact?: string',
    '  readonly prefix?: string',
    '}',
    '',
    '/** 对外路由契约（稳定集合，顺序与拆分前 onListening 日志一致）。 */',
    'export const CONTRACT_PATHS = [',
    ...config.contractPaths.map((entry) => '  ' + quote(entry) + ','),
    '] as const',
    '',
    'export type ContractPath = (typeof CONTRACT_PATHS)[number]',
    '',
    'export const ROUTE_SPECS: readonly RouteSpec[] = [',
    ...config.routes.map(routeLiteral),
    ']',
    '',
  ].join('\n')
}

async function prettierOptions(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.prettierrc.json'), 'utf8'))
  } catch {
    return {}
  }
}

export async function render(root) {
  const { raw, config } = readJson(root, SOURCE)
  const policies = readJson(root, POLICY_SOURCE).config
  validate(config, policies)
  const hash = crypto.createHash('sha256').update(raw).digest('hex')
  const options = await prettierOptions(root)
  const content = await prettier.format(renderCode(config, hash), {
    ...options,
    parser: 'typescript',
    filepath: path.join(root, OUTPUT),
  })
  return {
    files: [{ file: OUTPUT, content }],
    contractPaths: config.contractPaths.length,
    routes: config.routes.length,
  }
}
