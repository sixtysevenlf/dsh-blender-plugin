// @ts-check
/**
 * scripts/gen/catalog.mjs — render runtime/catalog/data.generated.ts from
 * contracts/source/catalog.json (the 37 family / 246 op plan catalog).
 *
 * Pure render: source JSON -> file content. scripts/gen.mjs owns writing and
 * --check. The generated module keeps the public PlanFamily shape, family order
 * and op order so catalogHash stays byte-compatible.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as prettier from 'prettier'
import { sourceSha256 } from './source-hash.mjs'
import { loadModeling, modelingProvenance, tsConst } from './modeling.mjs'
import { errorCodes } from './tools.mjs'

export const SOURCE = 'contracts/source/catalog.json'
export const OPS = 'contracts/derived/ops.json'
export const OUTPUT = 'runtime/catalog/data.generated.ts'

const fail = (message) => {
  throw new Error('catalog: ' + message)
}

function readSource(root) {
  const sourcePath = path.join(root, SOURCE)
  let raw
  try {
    raw = fs.readFileSync(sourcePath, 'utf8')
  } catch (error) {
    fail('cannot read ' + SOURCE + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  let config
  try {
    config = JSON.parse(raw)
  } catch (error) {
    fail(SOURCE + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
  let ops
  try {
    ops = JSON.parse(fs.readFileSync(path.join(root, OPS), 'utf8'))
  } catch (error) {
    fail('cannot read ' + OPS + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  return { raw, config, ops }
}

function familyRows(family, ops) {
  return (ops.ops || [])
    .filter(
      (row) => row && row.catalog === true && row.family === family.f && typeof row.op === 'string',
    )
    .map((row) => row.op)
}

export function expectedFamilyOps(family, ops) {
  const fromOps = familyRows(family, ops)
  const host = Object.keys(family.hostOps || {})
  const aliases = Object.keys(family.aliases || {})
  return [...new Set([...fromOps, ...host, ...aliases])]
}

export function catalogErrors(config, ops) {
  const errors = []
  const add = (message) => errors.push(message)
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return ['top level must be an object']
  }
  if (config.version !== 1) add('version must be 1')
  if (!Array.isArray(config.families) || config.families.length === 0) {
    add('families must be a non-empty array')
    return errors
  }
  if (!ops || !Array.isArray(ops.ops)) add('ops.ops must be an array')
  const familyNames = new Set()
  const fields = ['f', 'requires_session', 'write_scope', 'prefix', 'when', 'not', 'sk', 'key']
  const allOps = new Set((ops?.ops || []).map((row) => row && row.full_name).filter(Boolean))
  const allOpKeys = new Set((ops?.ops || []).map((row) => row && row.op).filter(Boolean))
  for (const [index, family] of config.families.entries()) {
    const at = 'families[' + index + ']'
    if (!family || typeof family !== 'object' || Array.isArray(family)) {
      add(at + ' must be an object')
      continue
    }
    for (const field of fields) if (!(field in family)) add(at + ': missing field ' + field)
    if (typeof family.f !== 'string' || !family.f) add(at + ': f must be a non-empty string')
    if (familyNames.has(family.f)) add(at + ': duplicate family ' + family.f)
    familyNames.add(family.f)
    if (typeof family.requires_session !== 'boolean') add(at + ': requires_session must be boolean')
    if (family.write_scope !== 'exclusive' && family.write_scope !== 'none')
      add(at + ': write_scope must be exclusive|none')
    for (const field of ['prefix', 'when', 'not', 'sk', 'key']) {
      if (typeof family[field] !== 'string') add(at + ': ' + field + ' must be a string')
    }
    const hostOps = family.hostOps || {}
    if (typeof hostOps !== 'object' || Array.isArray(hostOps))
      add(at + ': hostOps must be an object')
    for (const [op, reason] of Object.entries(hostOps)) {
      if (!op || typeof reason !== 'string' || !reason.trim())
        add(at + ': invalid hostOps entry ' + op)
    }
    const aliases = family.aliases || {}
    if (typeof aliases !== 'object' || Array.isArray(aliases))
      add(at + ': aliases must be an object')
    for (const [alias, target] of Object.entries(aliases)) {
      if (!alias || typeof target !== 'string' || !target.trim())
        add(at + ': invalid alias ' + alias)
      else if (!allOps.has(target) && !allOpKeys.has(target))
        add(at + ': alias ' + alias + ' targets missing op ' + target)
    }
    const expected = expectedFamilyOps(family, ops)
    if (expected.length === 0) add(at + ': ops must be non-empty')
    if (new Set(expected).size !== expected.length) add(at + ': duplicate op inside ' + family.f)
    const order = Array.isArray(family.opOrder) ? family.opOrder : []
    if (new Set(order).size !== order.length) add(at + ': duplicate opOrder entry')
    if (order.length) {
      const expectedSet = new Set(expected)
      // First sync after adding a family to catalog.json: ops.json still carries
      // the module's API rows with catalog:false because the Python-registry
      // step rendered against the pre-sync catalog snapshot. Those concrete API
      // rows are valid sources for opOrder during bootstrap; the next gen round
      // flips catalog:true once this family is declared. pythonExtras remain
      // excluded from the required expected set.
      const apiRows = new Set(
        (ops?.ops || [])
          .filter(
            (row) =>
              row && row.kind === 'api' && row.family === family.f && row.address === family.addr,
          )
          .map((row) => row.op),
      )
      for (const op of order)
        if (!expectedSet.has(op) && !apiRows.has(op)) add(at + ': opOrder has no source for ' + op)
      for (const op of expected) if (!order.includes(op)) add(at + ': opOrder is missing ' + op)
    }
  }
  return errors
}

function validate(config, ops) {
  const errors = catalogErrors(config, ops)
  if (errors.length) fail(errors[0])
}

export function mergedOps(family, ops) {
  const order = Array.isArray(family.opOrder) ? family.opOrder : []
  return order.length ? [...order] : expectedFamilyOps(family, ops).sort()
}

const quote = (value) => JSON.stringify(value)

function familyLiteral(family) {
  const ops = family.ops
  return (
    '{\n' +
    [
      '  f: ' + quote(family.f),
      '  requires_session: ' + String(family.requires_session),
      '  write_scope: ' + quote(family.write_scope) + ' as const',
      '  prefix: ' + quote(family.prefix),
      '  when: ' + quote(family.when),
      '  not: ' + quote(family.not),
      '  sk: ' + quote(family.sk),
      '  ops: [' + ops.map(quote).join(', ') + ']',
      '  key: ' + quote(family.key),
      '}',
    ].join(',\n') +
    ',\n'
  )
}

function renderCode(config, hash, modeling) {
  const lines = [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + SOURCE,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + hash,
    '',
    '// plan/command 目录数据表（纯数据，无副作用）',
    'export interface PlanFamily {',
    '  f: string',
    '  prefix: string',
    '  /** 3.1 target surface: G (GUI session) requires a ready session; L (host-local) does not. */',
    '  requires_session: boolean',
    "  /** Max write scope a family may request when it mutates the scene; 'none' for host-local families. */",
    "  write_scope: 'exclusive' | 'none'",
    '  when: string',
    '  not: string',
    '  sk: string',
    '  ops: string[]',
    '  key: string',
    '}',
    '',
    'export const PLAN_CATALOG: PlanFamily[] = [',
    ...config.families.map((family) => familyLiteral(family)),
    ']',
    '',
  ]
  if (modeling.actions.length) {
    lines.push(
      ...modelingProvenance(modeling, '//'),
      '',
      tsConst('MODELING_CATALOG', modeling.catalog),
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
  const { raw, config, ops } = readSource(root)
  validate(config, ops)
  for (const family of config.families) family.ops = mergedOps(family, ops)
  const hash = sourceSha256(raw)
  const options = await prettierOptions(root)
  const content = await prettier.format(renderCode(config, hash, modeling), {
    ...options,
    parser: 'typescript',
    filepath: path.join(root, OUTPUT),
  })
  return { files: [{ file: OUTPUT, content }], families: config.families.length }
}
