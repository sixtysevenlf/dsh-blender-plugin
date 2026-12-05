// @ts-check
/**
 * scripts/gen/python-registry.mjs — render the target Python address projection
 * from contracts/source/python.json.
 *
 * The source is normative: it records the seven target domains, the per-module
 * target/legacy mapping, and the compat projection that must still reproduce the
 * pre-refactor six-domain modules.json. `--shadow` compares that compat
 * projection with the current legacy file; `--compat` writes the legacy file
 * from it for the 1.3 baseline only. Neither flag is a runtime reader.
 *
 * The generated address table is address-to-module only. API signatures and op
 * names are deliberately absent; 3.2 refreshes it from the literal declarations.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sourceSha256 } from './source-hash.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const SOURCE = 'contracts/source/python.json'
export const ADDRESSES = 'contracts/derived/addresses.json'
export const ADDRESSES_TS = 'shared/protocol/addresses.generated.ts'
export const LEGACY_MODULES = 'blender/python/dsh_blender_runtime/modules.json'

const TARGET_DOMAINS = [
  'kernel',
  'workflow',
  'geometry',
  'assembly',
  'render',
  'export',
  'animation',
]
const COMPAT_DOMAINS = ['core', 'geometry', 'assembly', 'render', 'export', 'animation']

const fail = (message) => {
  throw new Error('python-registry: ' + message)
}

function readJson(root, file) {
  const target = path.join(root, file)
  let raw
  try {
    raw = fs.readFileSync(target, 'utf8')
  } catch (error) {
    fail('cannot read ' + file + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  try {
    return { raw, value: JSON.parse(raw) }
  } catch (error) {
    fail(file + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
}

function assertString(value, at) {
  if (typeof value !== 'string' || !value) fail(at + ' must be a non-empty string')
}

function assertStringArray(value, at) {
  if (!Array.isArray(value)) fail(at + ' must be an array')
  const seen = new Set()
  for (const [index, entry] of value.entries()) {
    assertString(entry, at + '[' + index + ']')
    if (seen.has(entry)) fail(at + ' contains duplicate ' + entry)
    seen.add(entry)
  }
}

function assertExactDomains(value, expected, at) {
  assertStringArray(value, at)
  if (value.length !== expected.length || value.some((domain, index) => domain !== expected[index]))
    fail(at + ' must be exactly ' + expected.join(', '))
}

function validate(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config))
    fail('top level must be an object')
  if (config.version !== 1) fail('version must be 1')

  const target = config.target
  if (!target || typeof target !== 'object' || Array.isArray(target))
    fail('target must be an object')
  assertExactDomains(target.domains, TARGET_DOMAINS, 'target.domains')
  assertStringArray(target.nonAddresses, 'target.nonAddresses')
  assertStringArray(target.packages, 'target.packages')
  if (!target.packageRoot || typeof target.packageRoot !== 'object')
    fail('target.packageRoot must be an object')
  for (const field of ['path', 'module', 'package'])
    assertString(target.packageRoot[field], 'target.packageRoot.' + field)

  const compat = config.compat
  if (!compat || typeof compat !== 'object' || Array.isArray(compat))
    fail('compat must be an object')
  if (compat.version !== 1) fail('compat.version must be 1')
  assertExactDomains(compat.domains, COMPAT_DOMAINS, 'compat.domains')
  assertStringArray(compat.nonAddresses, 'compat.nonAddresses')
  assertStringArray(compat.packages, 'compat.packages')
  if (!compat.domainMap || typeof compat.domainMap !== 'object' || Array.isArray(compat.domainMap))
    fail('compat.domainMap must be an object')
  const expectedDomainMap = Object.fromEntries(
    TARGET_DOMAINS.map((domain) => [
      domain,
      domain === 'kernel' || domain === 'workflow' ? 'core' : domain,
    ]),
  )
  if (JSON.stringify(compat.domainMap) !== JSON.stringify(expectedDomainMap))
    fail(
      'compat.domainMap must map kernel/workflow to core and every other target domain to itself',
    )
  if (!compat.moduleMap || typeof compat.moduleMap !== 'object' || Array.isArray(compat.moduleMap))
    fail('compat.moduleMap must be an object')

  const modules = config.modules
  if (!modules || typeof modules !== 'object' || Array.isArray(modules))
    fail('modules must be an object')
  const names = Object.keys(modules).sort()
  if (names.length !== 43) fail('modules must contain 43 entries, found ' + names.length)

  const targetDomains = new Set(target.domains)
  const compatDomains = new Set(compat.domains)
  const expectedModuleMap = {}
  for (const name of names) {
    const module = modules[name]
    const at = 'modules.' + name
    if (!module || typeof module !== 'object' || Array.isArray(module))
      fail(at + ' must be an object')
    for (const field of ['targetDomain', 'legacyDomain', 'legacyModule'])
      assertString(module[field], at + '.' + field)
    if (!targetDomains.has(module.targetDomain))
      fail(at + '.targetDomain is not in target.domains: ' + module.targetDomain)
    if (!compatDomains.has(module.legacyDomain))
      fail(at + '.legacyDomain is not in compat.domains: ' + module.legacyDomain)
    expectedModuleMap[name] = module.legacyDomain + '.' + module.legacyModule
  }
  const moduleMapNames = Object.keys(compat.moduleMap).sort()
  if (
    moduleMapNames.length !== names.length ||
    moduleMapNames.some((name, index) => name !== names[index])
  )
    fail('compat.moduleMap must name every target module exactly once')
  for (const name of names) {
    if (compat.moduleMap[name] !== expectedModuleMap[name])
      fail('compat.moduleMap.' + name + ' must be ' + expectedModuleMap[name])
  }

  for (const name of target.nonAddresses) {
    if (!modules[name]) fail('target.nonAddresses names unknown module ' + name)
  }
  for (const name of compat.nonAddresses) {
    if (!modules[name]) fail('compat.nonAddresses names unknown module ' + name)
  }
}

/** The legacy modules.json shape rendered from the compat projection only. */
export function compatModules(config) {
  const modules = {}
  for (const name of Object.keys(config.modules).sort()) {
    const module = config.modules[name]
    if (Object.prototype.hasOwnProperty.call(modules, module.legacyModule))
      fail('duplicate legacy module ' + module.legacyModule)
    modules[module.legacyModule] = module.legacyDomain
  }
  return {
    version: config.compat.version,
    domains: config.compat.domains,
    nonAddresses: config.compat.nonAddresses,
    packages: config.compat.packages,
    modules,
  }
}

/** The target address table, sorted by address; addresses are derived, never stored. */
export function targetAddresses(config) {
  const skipped = new Set(config.target.nonAddresses)
  const addresses = {}
  for (const name of Object.keys(config.modules).sort()) {
    if (skipped.has(name)) continue
    const address = config.modules[name].targetDomain + '.' + name
    if (Object.prototype.hasOwnProperty.call(addresses, address))
      fail('duplicate target address ' + address)
    addresses[address] = name
  }
  return addresses
}

export function renderAddresses(config) {
  const addresses = targetAddresses(config)
  return {
    version: 1,
    source: SOURCE,
    addresses: Object.fromEntries(
      Object.keys(addresses)
        .sort()
        .map((address) => [address, addresses[address]]),
    ),
  }
}

function tsQuote(value) {
  return JSON.stringify(value).replaceAll('"', "'")
}

/** Render the generated TypeScript table from the rendered addresses document. */
export function renderAddressesTs(addressDoc, hash) {
  const entries = Object.entries(addressDoc.addresses)
  return [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + ADDRESSES,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + hash,
    '',
    'export const PY_ADDRESSES = {',
    ...entries.map(([address, module]) => '  ' + tsQuote(address) + ': ' + tsQuote(module) + ','),
    '} as const',
    '',
    'export type PythonAddress = keyof typeof PY_ADDRESSES',
    '',
  ].join('\n')
}

function firstDifference(compat, legacy) {
  if (compat.version !== legacy.version) return 'version'
  for (const key of ['domains', 'nonAddresses', 'packages']) {
    if (JSON.stringify(compat[key]) !== JSON.stringify(legacy[key])) return key
  }
  const compatNames = Object.keys(compat.modules).sort()
  const legacyNames = Object.keys(legacy.modules ?? {}).sort()
  if (compatNames.length !== legacyNames.length) return 'modules'
  for (let index = 0; index < compatNames.length; index += 1) {
    if (compatNames[index] !== legacyNames[index]) return 'modules.' + compatNames[index]
  }
  for (const name of compatNames) {
    if (compat.modules[name] !== legacy.modules[name]) return 'modules.' + name
  }
  return null
}


const PACKAGE_ROOT = 'blender/python/dsh_blender_runtime'
export const OPS = 'contracts/derived/ops.json'
export const REGISTRY = 'blender/python/dsh_blender_runtime/generated/registry.py'

function pyFile(root, rel) {
  return path.join(root, rel)
}

function readText(file) {
  return fs.readFileSync(file, 'utf8')
}

function modulePaths(root, config, name) {
  const meta = config.modules[name]
  const dir = path.join(root, PACKAGE_ROOT, meta.targetDomain)
  const flat = path.join(dir, name + '.py')
  const pkg = path.join(dir, name, '__init__.py')
  if (fs.existsSync(flat)) return { file: flat, rel: path.relative(root, flat).split(path.sep).join('/') }
  if (fs.existsSync(pkg)) return { file: pkg, rel: path.relative(root, pkg).split(path.sep).join('/') }
  fail('missing Python module for ' + name + ' under ' + meta.targetDomain)
}

function matchClose(text, openIndex, openChar, closeChar) {
  let depth = 0
  let quote = ''
  let triple = false
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (triple) {
        if (text.startsWith(quote.repeat(3), i)) {
          i += 2
          quote = ''
          triple = false
        }
      } else if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      triple = text.startsWith(ch.repeat(3), i)
      if (triple) i += 2
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function dictEntries(text) {
  const entries = []
  let depth = 0
  let start = 0
  let quote = ''
  let triple = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (triple) {
        if (text.startsWith(quote.repeat(3), i)) {
          i += 2
          quote = ''
          triple = false
        }
      } else if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      triple = text.startsWith(ch.repeat(3), i)
      if (triple) i += 2
      continue
    }
    if (ch === '{' || ch === '[' || ch === '(') depth += 1
    else if (ch === '}' || ch === ']' || ch === ')') depth -= 1
    else if (ch === ',' && depth === 0) {
      entries.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail) entries.push(tail)
  return entries.filter(Boolean)
}

function parseApiDict(text) {
  const call = /^API\s*=\s*api\s*\(/m.exec(text)
  if (!call) return null
  const open = text.indexOf('{', call.index)
  if (open < 0) return null
  const close = matchClose(text, open, '{', '}')
  if (close < 0) return null
  const entries = new Map()
  let spread = null
  for (const raw of dictEntries(text.slice(open + 1, close))) {
    if (raw.startsWith('**')) {
      spread = raw.slice(2).trim()
      continue
    }
    const match = /^(["'])(.*?)\1\s*:\s*([\s\S]*)$/.exec(raw)
    if (!match) continue
    entries.set(match[2], match[3].trim())
  }
  return { entries, spread, close }
}

function parseNamedDict(text, name) {
  const match = new RegExp('^' + name + '\\s*=\\s*\\{', 'm').exec(text)
  if (!match) return null
  const open = text.indexOf('{', match.index)
  const close = matchClose(text, open, '{', '}')
  if (close < 0) return null
  const entries = new Map()
  for (const raw of dictEntries(text.slice(open + 1, close))) {
    const item = /^(["'])(.*?)\1\s*:\s*([\s\S]*)$/.exec(raw)
    if (item) entries.set(item[2], item[3].trim())
  }
  return entries
}

function parseInlineDict(value) {
  const open = value.indexOf('{')
  if (open < 0) return null
  const close = matchClose(value, open, '{', '}')
  if (close < 0) return null
  const entries = new Map()
  for (const raw of dictEntries(value.slice(open + 1, close))) {
    const item = /^(["'])(.*?)\1\s*:\s*([\s\S]*)$/.exec(raw)
    if (item) entries.set(item[2], item[3].trim())
  }
  return entries
}

function parseOpsDict(text) {
  return parseNamedDict(text, '_OPS')
}

function resolveApiFile(root, file, seen = new Set()) {
  if (seen.has(file)) fail('circular API import at ' + file)
  seen.add(file)
  const text = readText(file)
  if (parseApiDict(text)) return { file, text, textApi: text }
  const re = /from\s+(\.+)([\w.]+)\s+import\s+API\b/g
  let match
  while ((match = re.exec(text))) {
    const dots = match[1]
    const rest = match[2]
    let base = path.dirname(file)
    for (let i = 0; i < dots.length - 1; i += 1) base = path.dirname(base)
    const parts = rest.split('.')
    let target = path.join(base, ...parts) + '.py'
    if (!fs.existsSync(target)) target = path.join(base, ...parts, '__init__.py')
    if (!fs.existsSync(target)) continue
    return resolveApiFile(root, target, seen)
  }
  const reSub = /from\s+(\.+)([\w.]*)\s+import\s+([^\n]+)/g
  while ((match = reSub.exec(text))) {
    const dots = match[1]
    const rest = match[2]
    let base = path.dirname(file)
    for (let i = 0; i < dots.length - 1; i += 1) base = path.dirname(base)
    const baseParts = rest ? rest.split('.') : []
    for (const rawName of match[3].split(',')) {
      const name = rawName.trim().split(/\s+as\s+/)[0]
      if (!name || name === 'API' || name === '*') continue
      const parts = baseParts.concat(name.split('.'))
      let target = path.join(base, ...parts) + '.py'
      if (!fs.existsSync(target)) target = path.join(base, ...parts, '__init__.py')
      if (!fs.existsSync(target)) continue
      try {
        return resolveApiFile(root, target, new Set(seen))
      } catch {
        // this imported submodule has no API; try the next one
      }
    }
  }
  fail('no literal API = api({...}) in ' + path.relative(root, file))
}

const defCache = new Map()

function signaturesIn(file) {
  if (defCache.has(file)) return defCache.get(file)
  const text = readText(file)
  const found = new Map()
  const re = /\bdef\s+([A-Za-z_]\w*)\s*\(/g
  let match
  while ((match = re.exec(text))) {
    const open = text.indexOf('(', match.index)
    const close = matchClose(text, open, '(', ')')
    if (close < 0) continue
    const signature = text
      .slice(open, close + 1)
      .replace(/\s+/g, ' ')
      .trim()
    if (!found.has(match[1])) found.set(match[1], signature)
  }
  defCache.set(file, found)
  return found
}

function signatureFor(name, apiFile, root) {
  if (!/^[A-Za-z_]\w*$/.test(name)) return null
  const dir = path.dirname(apiFile)
  const files = [apiFile]
  const seen = new Set(files)
  const walk = (current) => {
    let items = []
    try {
      items = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const target = path.join(current, item.name)
      if (item.isDirectory()) {
        if (item.name !== '__pycache__') walk(target)
      } else if (item.name.endsWith('.py') && !seen.has(target)) {
        seen.add(target)
        files.push(target)
      }
    }
  }
  walk(dir)
  const parent = path.dirname(dir)
  const pkg = path.join(root, PACKAGE_ROOT)
  if (parent.startsWith(pkg) && parent !== dir) walk(parent)
  if (!dir.startsWith(pkg)) walk(pkg)
  for (const file of files) {
    const found = signaturesIn(file)
    if (found.has(name)) return found.get(name)
  }
  return null
}

function catalogMetadata(root) {
  const { value: catalog } = readJson(root, 'contracts/source/catalog.json')
  const familyByAddress = {}
  for (const family of catalog.families) {
    if (family.addr) familyByAddress[family.addr] = { family: family.f, prefix: family.prefix || '' }
  }
  return { catalog, familyByAddress }
}

function targetAddressForLegacy(config, legacy) {
  for (const [name, meta] of Object.entries(config.modules)) {
    if (meta.legacyDomain + '.' + meta.legacyModule === legacy)
      return meta.targetDomain + '.' + name
  }
  return legacy
}

function renderOps(root, config) {
  const { catalog, familyByAddress } = catalogMetadata(root)
  const catalogOps = new Map()
  for (const family of catalog.families) {
    for (const op of Object.keys(family.hostOps || {})) catalogOps.set(family.f + '.' + op, family)
  }
  for (const row of (readJson(root, OPS).value.ops || [])) {
    if (row && row.catalog) catalogOps.set(row.family + '.' + row.op, { f: row.family })
  }
  const rows = []
  for (const name of Object.keys(config.modules).sort()) {
    if (config.target.nonAddresses.includes(name)) continue
    const meta = config.modules[name]
    const address = meta.targetDomain + '.' + name
    const { file } = modulePaths(root, config, name)
    const { text } = resolveApiFile(root, file)
    const parsed = parseApiDict(text)
    const entries = new Map(parsed.entries)
    if (parsed.spread) {
      const ops = parseOpsDict(text)
      if (!ops) fail('missing spread dict ' + parsed.spread + ' in ' + path.relative(root, file))
      for (const [key, value] of ops) if (!entries.has(key)) entries.set(key, value)
    }
    for (const field of ['ops', 'extra']) {
      const value = entries.get(field)
      if (!value) continue
      entries.delete(field)
      let table = null
      if (/^\{/.test(value)) table = parseInlineDict(value)
      else if (/^[A-Za-z_]\w*$/.test(value)) table = parseNamedDict(text, value)
      if (table) for (const [key, item] of table) if (!entries.has(key)) entries.set(key, item)
    }
    const legacy = meta.legacyDomain + '.' + meta.legacyModule
    const familyInfo = familyByAddress[legacy] || familyByAddress[address] || { family: name, prefix: '' }
    for (const [op, value] of entries) {
      if (op === 'version' || op === 'dispatch' || op === 'default_op') continue
      if (/^\{/.test(value)) continue
      if (/^(None|True|False|\d)/.test(value)) continue
      if (/^["']/.test(value)) continue
      const family = familyInfo.family
      const prefix = familyInfo.prefix || ''
      rows.push({
        family,
        op,
        full_name: prefix + op,
        address,
        signature: signatureFor(value, file, root),
        catalog: catalogOps.has(family + '.' + op),
      })
    }
  }
  rows.sort((a, b) => (a.address + '.' + a.op).localeCompare(b.address + '.' + b.op))
  return {
    version: 1,
    source: SOURCE,
    counts: { all: rows.length, catalog: rows.filter((row) => row.catalog).length },
    ops: rows,
  }
}

function renderRegistry(config, hash) {
  const modules = {}
  for (const name of Object.keys(config.modules).sort()) {
    const meta = config.modules[name]
    const address = meta.targetDomain + '.' + name
    modules[address] = {
      module: name,
      domain: meta.targetDomain,
      file: meta.targetDomain + '/' + name + '.py',
    }
  }
  return [
    '# -*- coding: utf-8 -*-',
    '# AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '# Source: ' + SOURCE,
    '# source-sha256: ' + hash,
    '',
    'DOMAINS = ' + JSON.stringify(config.target.domains),
    '',
    'NON_ADDRESSES = ' + JSON.stringify(config.target.nonAddresses),
    '',
    'PACKAGE_ROOT = ' + JSON.stringify(PACKAGE_ROOT),
    '',
    'MODULES = ' + JSON.stringify(modules, null, 4).replace(/"([^"]+)":/g, "'$1':").replace(/"/g, "'"),
    '',
  ].join('\n')
}

function renderProjection(root) {
  const { raw: sourceRaw, value: config } = readJson(root, SOURCE)
  validate(config)
  const addressDoc = renderAddresses(config)
  const addressesRaw = JSON.stringify(addressDoc, null, 2) + '\n'
  const ts = renderAddressesTs(addressDoc, sourceSha256(addressesRaw))
  const opsDoc = renderOps(root, config)
  const opsRaw = JSON.stringify(opsDoc, null, 2) + '\n'
  const registry = renderRegistry(config, sourceSha256(sourceRaw))
  return {
    config,
    addressDoc,
    files: [
      { file: ADDRESSES, content: addressesRaw },
      { file: ADDRESSES_TS, content: ts },
      { file: OPS, content: opsRaw },
      { file: REGISTRY, content: registry },
    ],
  }
}

/** gen.mjs step: pure render of the address table and its TypeScript projection. */
export async function render(root) {
  return { files: renderProjection(root).files }
}

function writeProjection(root) {
  const { files } = renderProjection(root)
  for (const entry of files) {
    const target = path.join(root, entry.file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, entry.content, 'utf8')
    console.log('python-registry: wrote ' + entry.file)
  }
}

function checkProjection(root) {
  const { files } = renderProjection(root)
  let stale = false
  for (const entry of files) {
    let actual
    try {
      actual = fs.readFileSync(path.join(root, entry.file), 'utf8')
    } catch {
      console.error('python-registry: ' + entry.file + ' is missing')
      stale = true
      continue
    }
    if (actual !== entry.content) {
      console.error('python-registry: ' + entry.file + ' is stale')
      stale = true
    }
  }
  if (stale) process.exit(1)
  console.log('python-registry: addresses are fresh')
}

function shadow(root) {
  const { value: config } = readJson(root, SOURCE)
  validate(config)
  const { value: legacy } = readJson(root, LEGACY_MODULES)
  const key = firstDifference(compatModules(config), legacy)
  if (key) {
    console.error('python-registry: shadow first difference at ' + key)
    process.exit(1)
  }
  console.log('python-registry: shadow no diff')
}

function compat(root, check) {
  const { value: config } = readJson(root, SOURCE)
  validate(config)
  const content = JSON.stringify(compatModules(config), null, 2) + '\n'
  const target = path.join(root, LEGACY_MODULES)
  if (check) {
    const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (actual !== content) {
      console.error('python-registry: compat differs from ' + LEGACY_MODULES)
      process.exit(1)
    }
    console.log('python-registry: compat no diff')
    return
  }
  fs.writeFileSync(target, content, 'utf8')
  console.log('python-registry: wrote ' + LEGACY_MODULES)
}

function main() {
  const args = process.argv.slice(2)
  let root = path.resolve(HERE, '..', '..')
  let mode = 'write'
  let check = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--shadow') mode = 'shadow'
    else if (arg === '--compat') mode = 'compat'
    else if (arg === '--check') check = true
    else if (arg === '--root') {
      const value = args[index + 1]
      if (!value) fail('--root needs a directory')
      root = path.resolve(value)
      index += 1
    } else fail('unknown argument ' + arg)
  }
  if (mode === 'shadow') shadow(root)
  else if (mode === 'compat') compat(root, check)
  else if (check) checkProjection(root)
  else writeProjection(root)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
