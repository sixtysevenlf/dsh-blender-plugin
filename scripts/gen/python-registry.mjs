// @ts-check
/**
 * scripts/gen/python-registry.mjs — render the target Python address projection
 * from contracts/source/python.json.
 *
 * The source is normative: it records the seven target domains and the
 * per-module target mapping. The generated address table is address-to-module
 * plus module form/domain metadata; API signatures and op names are deliberately
 * absent.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sourceSha256 } from './source-hash.mjs'
import { loadModeling, modelingProvenance } from './modeling.mjs'
import { errorCodes } from './tools.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const SOURCE = 'contracts/source/python.json'
export const ADDRESSES = 'contracts/derived/addresses.json'
export const ADDRESSES_TS = 'shared/protocol/addresses.generated.ts'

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
export const INTERNAL_DOMAINS = ['modeling']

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
  if (Object.hasOwn(target, 'internalDomains')) {
    assertExactDomains(target.internalDomains, INTERNAL_DOMAINS, 'target.internalDomains')
  }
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
  if (names.length !== 44) fail('modules must contain 44 entries, found ' + names.length)

  const targetDomains = new Set(target.domains)
  const compatDomains = new Set(compat.domains)
  const expectedModuleMap = {}
  for (const name of names) {
    const module = modules[name]
    const at = 'modules.' + name
    if (!module || typeof module !== 'object' || Array.isArray(module))
      fail(at + ' must be an object')
    assertString(module.targetDomain, at + '.targetDomain')
    if (!targetDomains.has(module.targetDomain))
      fail(at + '.targetDomain is not in target.domains: ' + module.targetDomain)
    const hasLegacy =
      module.legacyDomain !== undefined ||
      module.legacyModule !== undefined ||
      Object.prototype.hasOwnProperty.call(compat.moduleMap, name)
    if (hasLegacy) {
      // Legacy modules remain strictly validated: both fields plus the compat map are mandatory.
      for (const field of ['legacyDomain', 'legacyModule'])
        assertString(module[field], at + '.' + field)
      if (!compatDomains.has(module.legacyDomain))
        fail(at + '.legacyDomain is not in compat.domains: ' + module.legacyDomain)
      expectedModuleMap[name] = module.legacyDomain + '.' + module.legacyModule
    } else if (module.legacyDomain !== undefined || module.legacyModule !== undefined) {
      fail(at + ' must either declare both legacy fields or omit both')
    }
  }
  const moduleMapNames = Object.keys(compat.moduleMap).sort()
  const legacyNames = Object.keys(expectedModuleMap).sort()
  if (
    moduleMapNames.length !== legacyNames.length ||
    moduleMapNames.some((name, index) => name !== legacyNames[index])
  )
    fail('compat.moduleMap must name every legacy module exactly once')
  for (const name of legacyNames) {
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

const DEFAULT_ROOT = path.resolve(HERE, '..', '..')

/** True when the module file resolves to a literal ``API = api({...})`` declaration. */
function hasLiteralApi(root, config, name) {
  const { file, rel } = modulePaths(root, config, name)
  try {
    resolveApiFile(root, file)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!message.includes('no literal API')) throw error
    fail(
      'module ' +
        name +
        ' is not a nonAddress and has no literal API = api({...}) at ' +
        rel +
        '; an address needs the module declaration, not its name',
    )
  }
}

/**
 * The target address table, sorted by address; addresses are derived, never stored.
 *
 * An address exists only when the module declares a literal ``API = api({...})``.
 * A module that is not a nonAddress and has no literal API fails the generator
 * with the module named: falling back to ``targetDomain + '.' + moduleName``
 * would register an address that cannot be dispatched.
 */
export function targetAddresses(config, root = DEFAULT_ROOT) {
  const skipped = new Set(config.target.nonAddresses)
  const addresses = {}
  for (const name of Object.keys(config.modules).sort()) {
    if (skipped.has(name)) continue
    hasLiteralApi(root, config, name)
    const address = config.modules[name].targetDomain + '.' + name
    if (Object.prototype.hasOwnProperty.call(addresses, address))
      fail('duplicate target address ' + address)
    addresses[address] = name
  }
  return addresses
}

/**
 * The retired address table, derived from the compat map and the target module.
 * Old equals target for modules that kept their domain; only real moves are rows.
 */
export function retiredAddresses(config) {
  const retired = {}
  for (const name of Object.keys(config.modules).sort()) {
    const meta = config.modules[name]
    const target = meta.targetDomain + '.' + name
    const compat = config.compat && config.compat.moduleMap ? config.compat.moduleMap[name] : ''
    const old =
      compat ||
      (meta.legacyDomain && meta.legacyModule ? meta.legacyDomain + '.' + meta.legacyModule : '')
    if (old && old !== target) retired[old] = target
  }
  return Object.fromEntries(
    Object.keys(retired)
      .sort()
      .map((old) => [old, retired[old]]),
  )
}

/** Addresses added/removed between the checked-in document and the rendered one. */
export function addressDrift(actual, rendered) {
  const before = (actual && actual.addresses) || {}
  const after = (rendered && rendered.addresses) || {}
  const removed = Object.keys(before)
    .filter((address) => !(address in after))
    .sort()
  const added = Object.keys(after)
    .filter((address) => !(address in before))
    .sort()
  return { removed, added }
}

export function renderAddresses(config, root = DEFAULT_ROOT) {
  const addresses = targetAddresses(config, root)
  const packages = new Set(config.target.packages)
  const modules = Object.fromEntries(
    Object.keys(config.modules)
      .sort()
      .map((name) => [
        name,
        { domain: config.modules[name].targetDomain, package: packages.has(name) },
      ]),
  )
  return {
    version: 1,
    source: SOURCE,
    domains: config.target.domains,
    nonAddresses: config.target.nonAddresses,
    packages: config.target.packages,
    modules,
    retired: retiredAddresses(config),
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
function tsArray(values) {
  if (!values.length) return '[]'
  return '[\n' + values.map((value) => '  ' + tsQuote(value) + ',').join('\n') + '\n]'
}

function tsKey(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : tsQuote(name)
}

export function renderAddressesTs(addressDoc, hash) {
  const entries = Object.entries(addressDoc.addresses)
  const modules = Object.entries(addressDoc.modules)
  return [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + ADDRESSES,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + hash,
    '',
    'export const PY_DOMAINS = ' + tsArray(addressDoc.domains) + ' as const',
    '',
    'export const PY_NON_ADDRESSES = ' + tsArray(addressDoc.nonAddresses) + ' as const',
    '',
    'export const PY_PACKAGES = ' + tsArray(addressDoc.packages) + ' as const',
    '',
    'export const PY_MODULES = {',
    ...modules.map(
      ([name, meta]) =>
        '  ' +
        tsKey(name) +
        ': { domain: ' +
        tsQuote(meta.domain) +
        ', package: ' +
        String(meta.package) +
        ' },',
    ),
    '} as const',
    '',
    'export const PY_ADDRESSES = {',
    ...entries.map(([address, module]) => '  ' + tsQuote(address) + ': ' + tsQuote(module) + ','),
    '} as const',
    '',
    'export type PythonAddress = keyof typeof PY_ADDRESSES',
    '',
  ].join('\n')
}

const PACKAGE_ROOT = 'blender/python/dsh_blender_runtime'
export const OPS = 'contracts/derived/ops.json'
export const REGISTRY = 'blender/python/dsh_blender_runtime/generated/registry.py'

function readText(file) {
  return fs.readFileSync(file, 'utf8')
}

function modulePaths(root, config, name) {
  const meta = config.modules[name]
  const dir = path.join(root, PACKAGE_ROOT, meta.targetDomain)
  const packaged = config.target.packages.includes(name)
  const file = packaged ? path.join(dir, name, '__init__.py') : path.join(dir, name + '.py')
  if (!fs.existsSync(file))
    fail('missing Python module for ' + name + ' at ' + path.relative(root, file))
  return { file, rel: path.relative(root, file).split(path.sep).join('/') }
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
    let items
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
    if (family.addr)
      familyByAddress[family.addr] = { family: family.f, prefix: family.prefix || '' }
  }
  return { catalog, familyByAddress }
}

export const DISPATCH_SPECS = {
  qc: { file: 'api.py', function: 'qc_ops', kind: 'return', family: 'qc' },
  qc_render: {
    file: 'dispatch.py',
    function: 'qc_render_dispatch',
    kind: 'dict',
    var: 'ops',
    family: 'qc_render',
  },
  shapegen: {
    file: 'shapegen.py',
    function: 'shape_dispatch',
    kind: 'dict',
    var: 'ops',
    family: 'shape',
  },
  vehicle: {
    file: 'api.py',
    function: 'vehicle_dispatch',
    kind: 'dict',
    var: 'ops',
    family: 'vehicle',
  },
  imgtools: { file: 'api.py', function: 'img_dispatch', kind: 'dict', var: 'ops', family: 'img' },
  plan: { file: 'plan.py', function: 'p_ops', kind: 'return', family: 'plan' },
  view: { file: 'gui.py', kind: 'functions', prefix: 'gui_', family: 'gui' },
}

function moduleDir(root, config, name) {
  const meta = config.modules[name]
  const base = path.join(root, PACKAGE_ROOT, meta.targetDomain)
  return config.target.packages.includes(name) ? path.join(base, name) : base
}

function functionBody(text, name) {
  const re = new RegExp('^def\\s+' + name + '\\s*\\(', 'm')
  const match = re.exec(text)
  if (!match) return null
  const lines = text.slice(match.index).split('\n')
  let end = lines.length
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    if (!/^[ \t]/.test(line)) {
      end = i
      break
    }
  }
  return lines.slice(0, end).join('\n')
}

const DISPATCH_KEYS = new Set(['file', 'function', 'kind', 'var', 'family', 'prefix'])

/**
 * Validate one explicit dispatch location. The declaration names a module,
 * file, function/table and family only; it never carries op names.
 */
export function validateDispatchSpec(root, config, name, spec) {
  if (!config.modules[name])
    fail('dispatch module ' + name + ' is not in contracts/source/python.json')
  if (!spec || typeof spec !== 'object' || Array.isArray(spec))
    fail('dispatch declaration for module ' + name + ' must be an object')
  for (const key of Object.keys(spec)) {
    if (!DISPATCH_KEYS.has(key))
      fail('dispatch declaration for module ' + name + ' has unexpected field ' + key)
  }
  if (!['return', 'dict', 'functions'].includes(spec.kind))
    fail('dispatch declaration for module ' + name + ' has invalid kind ' + spec.kind)
  if (!spec.file) fail('dispatch declaration for module ' + name + ' needs a file')
  const dir = moduleDir(root, config, name)
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
    fail('dispatch module ' + name + ' has no module directory ' + path.relative(root, dir))
  if (spec.kind === 'dict' && !spec.var)
    fail('dispatch declaration for module ' + name + ' needs a var for its dict table')
  if (spec.kind === 'functions' && !spec.prefix)
    fail('dispatch declaration for module ' + name + ' needs a function prefix')
  const rows = dispatchRows(root, config, name, spec)
  if (spec.kind === 'functions' && rows.size === 0)
    fail('dispatch module ' + name + ' has no functions with prefix ' + spec.prefix)
  return rows
}

/** Validate every DISPATCH_SPECS entry before rendering any op row. */
export function validateDispatchSpecs(root, config) {
  for (const name of Object.keys(DISPATCH_SPECS).sort())
    validateDispatchSpec(root, config, name, DISPATCH_SPECS[name])
}

function dispatchRows(root, config, name, spec = DISPATCH_SPECS[name]) {
  if (!spec) return new Map()
  if (!config.modules[name])
    fail('dispatch module ' + name + ' is not in contracts/source/python.json')
  const file = path.join(moduleDir(root, config, name), spec.file)
  const rel = path.relative(root, file)
  if (!fs.existsSync(file))
    fail(
      'module ' +
        name +
        ': missing dispatch file ' +
        rel +
        ' for ' +
        (spec.function || spec.prefix || ''),
    )
  const text = readText(file)
  const rows = new Map()
  if (spec.kind === 'functions') {
    const re = new RegExp('^def\\s+' + spec.prefix + '([A-Za-z_]\\w*)\\s*\\(', 'gm')
    let match
    while ((match = re.exec(text))) {
      const target = spec.prefix + match[1]
      rows.set(match[1], { target, key: target, signature: signatureFor(target, file, root), file })
    }
    return rows
  }
  const body = functionBody(text, spec.function)
  if (!body) fail('module ' + name + ': missing dispatch function ' + spec.function + ' in ' + rel)
  let open = -1
  if (spec.kind === 'return') {
    const match = /\breturn\s*\{/.exec(body)
    if (match) open = body.indexOf('{', match.index)
  } else {
    const re = new RegExp('^\\s*' + spec.var + '\\s*=\\s*\\{', 'm')
    const match = re.exec(body)
    if (match) open = body.indexOf('{', match.index)
  }
  if (open < 0)
    fail('module ' + name + ': missing dispatch table ' + (spec.var || 'return') + ' in ' + rel)
  const close = matchClose(body, open, '{', '}')
  if (close < 0) fail('module ' + name + ': unterminated dispatch table in ' + rel)
  for (const raw of dictEntries(body.slice(open + 1, close))) {
    const match = /^(["'])(.*?)\1\s*:\s*([\s\S]*)$/.exec(raw)
    if (!match) continue
    const target = match[3].trim()
    if (!/^[A-Za-z_]\w*$/.test(target)) continue
    rows.set(match[2], { target, key: match[2], signature: signatureFor(target, file, root), file })
  }
  return rows
}

function renderOps(root, config) {
  validateDispatchSpecs(root, config)
  const { catalog, familyByAddress } = catalogMetadata(root)
  const extrasByFamily = new Map(
    catalog.families.map((family) => [family.f, new Set(family.pythonExtras || [])]),
  )
  const rows = []
  const seen = new Set()
  const apiNames = new Map()
  const rowKey = (family, op) => family + '.' + op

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
    const legacy =
      meta.legacyDomain && meta.legacyModule ? meta.legacyDomain + '.' + meta.legacyModule : ''
    const familyInfo = (legacy && familyByAddress[legacy]) ||
      familyByAddress[address] || { family: name, prefix: '' }
    for (const [op, value] of entries) {
      if (op === 'version' || op === 'dispatch' || op === 'default_op') continue
      if (/^\{/.test(value)) continue
      if (/^(None|True|False|\d)/.test(value)) continue
      if (/^["']/.test(value)) continue
      const family = familyInfo.family
      const familyDef = catalog.families.find((item) => item.f === family)
      const catalogMember = Boolean(
        familyDef &&
        (familyDef.opOrder || []).includes(op) &&
        !(familyDef.pythonExtras || []).includes(op),
      )
      const key = rowKey(family, op)
      if (seen.has(key)) continue
      seen.add(key)
      apiNames.set(address, new Set([...(apiNames.get(address) || []), op]))
      rows.push({
        family,
        op,
        full_name: (familyDef?.prefix || '') + op,
        address,
        signature: signatureFor(value, file, root),
        target: value,
        kind: 'api',
        catalog: catalogMember,
      })
    }
  }

  for (const name of Object.keys(DISPATCH_SPECS).sort()) {
    const spec = DISPATCH_SPECS[name]
    const address = spec.family ? config.modules[name].targetDomain + '.' + name : null
    const extras = extrasByFamily.get(spec.family) || new Set()
    for (const [op, row] of dispatchRows(root, config, name)) {
      if (extras.has(op)) continue
      if ((apiNames.get(address) || new Set()).has(op)) continue
      const key = rowKey(spec.family, op)
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({
        family: spec.family,
        op,
        full_name: (catalog.families.find((f) => f.f === spec.family)?.prefix || '') + op,
        address,
        signature: row.signature,
        target: row.target,
        dispatch_key: row.key || op,
        kind: 'dispatch',
        catalog: true,
      })
    }
  }

  // Alias targets that are dispatch-only still need a concrete row for the
  // alias validator, but they are not catalog members.
  for (const family of catalog.families) {
    for (const [alias, target] of Object.entries(family.aliases || {})) {
      if (rows.some((row) => row.family === family.f && row.op === alias)) continue
      if (rows.some((row) => row.family === family.f && row.full_name === target)) continue
      if (rows.some((row) => row.full_name === target)) continue
      const source = dispatchRows(root, config, 'qc_render')
      const row = source.get(target) || source.get(alias)
      if (!row) fail('alias ' + family.f + '.' + alias + ' targets missing op ' + target)
      rows.push({
        family: family.f,
        op: target,
        full_name: target,
        address: family.addr,
        signature: row.signature,
        target: row.target,
        kind: 'alias-target',
        catalog: false,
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

function renderRegistry(config, hash, opsDoc, modeling) {
  const modules = {}
  const packages = new Set(config.target.packages)
  for (const name of Object.keys(config.modules).sort()) {
    const meta = config.modules[name]
    const address = meta.targetDomain + '.' + name
    modules[address] = {
      module: name,
      domain: meta.targetDomain,
      file: packages.has(name)
        ? meta.targetDomain + '/' + name + '/__init__.py'
        : meta.targetDomain + '/' + name + '.py',
    }
  }
  const dispatch = {}
  for (const row of opsDoc.ops) {
    if (row.kind !== 'dispatch') continue
    if (!dispatch[row.address]) dispatch[row.address] = {}
    dispatch[row.address][row.op] = row.dispatch_key
  }
  const lines = [
    '# -*- coding: utf-8 -*-',
    '# AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '# Source: ' + SOURCE,
    '# source-sha256: ' + hash,
    '',
    'DOMAINS = ' + JSON.stringify(config.target.domains),
    '',
    ...(Array.isArray(config.target.internalDomains) && config.target.internalDomains.length
      ? ['INTERNAL_DOMAINS = ' + JSON.stringify(config.target.internalDomains), '']
      : []),
    'NON_ADDRESSES = ' + JSON.stringify(config.target.nonAddresses),
    '',
    'PACKAGES = ' + JSON.stringify(config.target.packages),
    '',
    'PACKAGE_ROOT = ' + JSON.stringify(PACKAGE_ROOT),
    '',
    'RETIRED = ' + JSON.stringify(retiredAddresses(config), null, 4) + '',
    '',
    'DISPATCH = ' + JSON.stringify(dispatch, null, 4) + '',
    '',
    'MODULES = ' +
      JSON.stringify(modules, null, 4)
        .replace(/"([^"]+)":/g, "'$1':")
        .replace(/"/g, "'"),
    '',
  ]
  if (modeling.actions.length) {
    lines.push(
      ...modelingProvenance(modeling, '#'),
      '',
      'MODELING_ACTIONS = {',
      ...Object.entries(modeling.pythonActions).map(([op, row], index, entries) => {
        const fields = Object.entries(row).map(
          ([key, value]) => '        ' + JSON.stringify(key) + ': ' + JSON.stringify(value),
        )
        const comma = index + 1 < entries.length ? ',' : ''
        return '    ' + JSON.stringify(op) + ': {\n' + fields.join(',\n') + '\n    }' + comma
      }),
      '}',
      '',
    )
  }
  return lines.join('\n')
}

function renderProjection(root, modeling = loadModeling(root, new Set(errorCodes(root)))) {
  const { raw: sourceRaw, value: config } = readJson(root, SOURCE)
  validate(config)
  const addressDoc = renderAddresses(config)
  const addressesRaw = JSON.stringify(addressDoc, null, 2) + '\n'
  const ts = renderAddressesTs(addressDoc, sourceSha256(addressesRaw))
  const opsDoc = renderOps(root, config)
  const opsRaw = JSON.stringify(opsDoc, null, 2) + '\n'
  const registry = renderRegistry(config, sourceSha256(sourceRaw), opsDoc, modeling)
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
export async function render(root, modeling = loadModeling(root, new Set(errorCodes(root)))) {
  return { files: renderProjection(root, modeling).files }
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

function main() {
  const args = process.argv.slice(2)
  let root = path.resolve(HERE, '..', '..')
  let check = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--check') check = true
    else if (arg === '--root') {
      const value = args[index + 1]
      if (!value) fail('--root needs a directory')
      root = path.resolve(value)
      index += 1
    } else fail('unknown argument ' + arg)
  }
  if (check) checkProjection(root)
  else writeProjection(root)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
