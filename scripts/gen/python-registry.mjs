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

function renderProjection(root) {
  const { value: config } = readJson(root, SOURCE)
  validate(config)
  const addressDoc = renderAddresses(config)
  const addressesRaw = JSON.stringify(addressDoc, null, 2) + '\n'
  const ts = renderAddressesTs(addressDoc, sourceSha256(addressesRaw))
  return {
    config,
    addressDoc,
    files: [
      { file: ADDRESSES, content: addressesRaw },
      { file: ADDRESSES_TS, content: ts },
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
