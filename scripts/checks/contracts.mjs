#!/usr/bin/env node
// @ts-check
/**
 * scripts/checks/contracts.mjs — single-source contract gate.
 *
 * Checks the generated projections' source-sha256 freshness, the shape of the
 * source declarations, the definitions that must come from the generator instead
 * of a local literal, and that the public counts fixture equals the derived one.
 * Cross-language projection equality stays in `node scripts/gen.mjs --check`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { GENERATED, generate } from '../gen.mjs'
import { sourceSha256 } from '../gen/source-hash.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SOURCE = 'contracts/source'
const SCAN_ROOTS = ['runtime', 'src', 'shared']
const CODE_EXTENSIONS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'])
const LIST_NAMES = [
  'MAIN_ROUTES',
  'MODULE_ROUTES',
  'EXT_ROUTES',
  'PLAN_READ_ONLY_OPS',
  'PLAN_HOST_LOCAL_OPS',
  'PLAN_SESSION_READ_OPS',
]
const REQUIRED = {
  protocol: ['version', 'generated', 'addon', 'gateway', 'handshake', 'settings'],
  availability: ['version', 'generated', 'stages', 'requiredFields', 'fallbackKinds', 'budgetsMs'],
  dispatch: ['version', 'generated', 'hostSideFamilies', 'routes'],
  catalog: ['version', 'families'],
  routes: ['version', 'contractPaths', 'routes'],
  'op-policy': ['version', 'readOnlyOps', 'hostLocalOps', 'sessionReadOps', 'routePolicies'],
  tools: ['version', 'tools'],
  errors: ['version', 'codes'],
  vision: ['version', 'frame', 'stages', 'builtinOps', 'visionOps'],
}
const GATES = new Set(['none', 'read', 'write', 'policy'])

function readJson(root, file, failures) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
  } catch (error) {
    failures.push(
      file + ' is not readable JSON: ' + (error instanceof Error ? error.message : error),
    )
    return null
  }
}

async function checkFreshness(root, failures) {
  try {
    const result = await generate(root, { check: true })
    for (const stale of result.stale)
      failures.push(stale.file + ' is ' + stale.reason + ': run node scripts/gen.mjs')
  } catch (error) {
    failures.push('generation failed: ' + (error instanceof Error ? error.message : error))
    return
  }
  for (const file of GENERATED) {
    if (!file.endsWith('.ts') && !file.endsWith('.py')) continue
    let text
    try {
      text = fs.readFileSync(path.join(root, file), 'utf8')
    } catch {
      failures.push(file + ' is missing: run node scripts/gen.mjs')
      continue
    }
    const source = /(?:^|\n)(?:\/\/ |# | )?Source: (\S+)/.exec(text)
    const header = /source-sha256: ([0-9a-f]{64})/.exec(text)
    if (!source || !header) {
      failures.push(file + ' has no Source/source-sha256 header: run node scripts/gen.mjs')
      continue
    }
    let actual
    try {
      actual = sourceSha256(fs.readFileSync(path.join(root, source[1]), 'utf8'))
    } catch {
      failures.push(file + ' names a missing source: ' + source[1])
      continue
    }
    if (actual !== header[1]) {
      failures.push(
        file +
          ' has a stale source-sha256 (header ' +
          header[1].slice(0, 12) +
          ', source ' +
          actual.slice(0, 12) +
          '): run node scripts/gen.mjs',
      )
    }
  }
}

function checkSources(root, failures) {
  const parsed = {}
  for (const [name, keys] of Object.entries(REQUIRED)) {
    const file = SOURCE + '/' + name + '.json'
    const value = readJson(root, file, failures)
    if (!value) continue
    parsed[name] = value
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      failures.push(file + ' must be an object')
      continue
    }
    if (value.version !== 1) failures.push(file + ' version must be 1')
    for (const key of keys) {
      if (!(key in value)) failures.push(file + ' is missing ' + key)
    }
  }

  const routes = parsed.routes
  if (routes) {
    if (!Array.isArray(routes.contractPaths) || routes.contractPaths.length === 0)
      failures.push('routes.json contractPaths must be a non-empty array')
    else {
      for (const entry of routes.contractPaths) {
        if (typeof entry !== 'string' || !entry.startsWith('/'))
          failures.push('routes.json contractPaths entry must be an absolute path: ' + entry)
      }
    }
    if (!Array.isArray(routes.routes) || routes.routes.length === 0)
      failures.push('routes.json routes must be a non-empty array')
    else {
      const ids = new Set()
      for (const route of routes.routes) {
        if (!route || typeof route !== 'object') {
          failures.push('routes.json route must be an object')
          continue
        }
        if (typeof route.id !== 'string' || !route.id)
          failures.push('routes.json route is missing a string id')
        else if (ids.has(route.id)) failures.push('routes.json duplicate route id ' + route.id)
        else ids.add(route.id)
        if (typeof route.handler !== 'string' || !route.handler)
          failures.push('routes.json route ' + route.id + ' has no handler')
        if (!GATES.has(route.gate))
          failures.push('routes.json route ' + route.id + ' has no declared gate')
      }
    }
  }

  const catalog = parsed.catalog
  if (catalog) {
    if (!Array.isArray(catalog.families) || catalog.families.length === 0)
      failures.push('catalog.json families must be a non-empty array')
    else {
      const names = new Set()
      for (const family of catalog.families) {
        if (!family || typeof family.f !== 'string' || !family.f)
          failures.push('catalog.json family is missing its name')
        else if (names.has(family.f)) failures.push('catalog.json duplicate family ' + family.f)
        else names.add(family.f)
        const ops = family.opOrder || family.ops
        if (!Array.isArray(ops) || ops.length === 0)
          failures.push('catalog.json family ' + family.f + ' has no ops')
      }
    }
  }

  for (const name of ['readOnlyOps', 'hostLocalOps', 'sessionReadOps']) {
    const list = parsed['op-policy'] && parsed['op-policy'][name]
    if (list !== undefined && !Array.isArray(list))
      failures.push('op-policy.json ' + name + ' must be an array')
  }
  if (parsed.tools && !Array.isArray(parsed.tools.tools))
    failures.push('tools.json tools must be an array')
  if (parsed.errors && !Array.isArray(parsed.errors.codes))
    failures.push('errors.json codes must be an array')
}

function filesUnder(root, dir, out) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name)
    if (entry.isDirectory()) filesUnder(root, relative, out)
    else if (CODE_EXTENSIONS.has(path.extname(entry.name))) out.push(relative)
  }
  return out
}

function arrayLiteral(text, open) {
  let quote = ''
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === '\\') index += 1
      else if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"') quote = char
    else if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) return text.slice(open, index + 1)
    }
  }
  return text.slice(open)
}

function splitElements(body) {
  const out = []
  let quote = ''
  let current = ''
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    if (quote) {
      current += char
      if (char === '\\') {
        current += body[index + 1] ?? ''
        index += 1
      } else if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      current += char
    } else if (char === ',') {
      out.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  if (current.trim()) out.push(current.trim())
  return out
}

function checkHandwritten(root, failures) {
  for (const rootDir of SCAN_ROOTS) {
    for (const file of filesUnder(root, rootDir, [])) {
      if (file.endsWith('.generated.ts')) continue
      const text = fs.readFileSync(path.join(root, file), 'utf8')
      for (const name of LIST_NAMES) {
        const declaration = new RegExp('(?:export\\s+)?const\\s+' + name + '\\b[^=\\n]*=\\s*\\[')
        if (declaration.test(text))
          failures.push(file + ' declares ' + name + ' locally; import the generated projection')
      }
      if (file !== path.join('runtime', 'vision', 'dispatch.ts')) continue
      const arrays = /(?:export\s+)?const\s+\w+\s*(?::[^=]+)?=\s*\[/g
      for (const match of text.matchAll(arrays)) {
        const block = arrayLiteral(text, (match.index ?? 0) + match[0].length - 1)
        const elements = splitElements(block.slice(1, -1))
        if (
          elements.length > 0 &&
          elements.every((entry) => /^['"][a-z0-9_]+['"]$/.test(entry)) &&
          elements.some((entry) => entry.startsWith("'vision_") || entry.startsWith('"vision_'))
        ) {
          failures.push(file + ' declares a vision_* literal list; import the generated projection')
        }
      }
    }
  }
}

function checkCounts(root, failures) {
  const derived = readJson(root, 'contracts/derived/counts.json', failures)
  const fixture = readJson(root, 'tests/fixtures/public-contract.json', failures)
  if (!derived || !fixture) return
  const pairs = [
    ['tools', 'tools'],
    ['families', 'families'],
    ['ops', 'ops'],
    ['routes', 'contractPaths'],
    ['routeDefs', 'routeDefs'],
    ['commands', 'commands'],
    ['wireCommands', 'wireCommands'],
    ['protocol', 'protocol'],
    ['addon', 'addonVersion'],
    ['legacyAddon', 'legacyAddonVersion'],
    ['legacyAddonSha256', 'legacyAddonSha256'],
  ]
  for (const [fixtureKey, countKey] of pairs) {
    if (JSON.stringify(fixture[fixtureKey]) !== JSON.stringify(derived[countKey])) {
      failures.push(
        'tests/fixtures/public-contract.json ' +
          fixtureKey +
          ' does not match contracts/derived/counts.json ' +
          countKey +
          ': run node scripts/gen.mjs',
      )
    }
  }
}

async function main() {
  const args = process.argv.slice(2)
  let root = ROOT
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--root') {
      const value = args[index + 1]
      if (!value) {
        console.error('contracts: --root needs a directory')
        process.exit(2)
      }
      root = path.resolve(value)
      index += 1
    } else {
      console.error('contracts: unknown argument ' + args[index])
      process.exit(2)
    }
  }
  const failures = []
  await checkFreshness(root, failures)
  checkSources(root, failures)
  checkHandwritten(root, failures)
  checkCounts(root, failures)
  if (failures.length) {
    for (const failure of failures) console.error('contracts: ' + failure)
    process.exit(1)
  }
  console.log(
    'contracts: OK (' +
      GENERATED.length +
      ' generated files, ' +
      Object.keys(REQUIRED).length +
      ' sources)',
  )
}

main()
