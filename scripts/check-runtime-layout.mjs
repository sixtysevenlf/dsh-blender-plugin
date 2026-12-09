#!/usr/bin/env node
// The generated address projection is the only Python module map; every module resolves on disk.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PY = path.join(ROOT, 'blender', 'python', 'dsh_blender_runtime')
const source = JSON.parse(
  readFileSync(path.join(ROOT, 'contracts', 'source', 'python.json'), 'utf8'),
)
const addresses = JSON.parse(
  readFileSync(path.join(ROOT, 'contracts', 'derived', 'addresses.json'), 'utf8'),
)
const modules = source.modules || {}
const packages = new Set(source.target.packages || [])
const failures = []
for (const [name, meta] of Object.entries(modules)) {
  const domain = meta.targetDomain
  if (!domain || domain === '.') failures.push(name + ': invalid domain ' + JSON.stringify(domain))
  const file = path.join(PY, String(domain), name + '.py')
  const pkg = path.join(PY, String(domain), name, '__init__.py')
  const wanted = packages.has(name) ? pkg : file
  if (!existsSync(wanted)) failures.push(name + ': missing ' + path.relative(ROOT, wanted))
  if (packages.has(name) && existsSync(file))
    failures.push(
      name + ': declared as a package but ' + path.relative(ROOT, file) + ' still exists',
    )
  if (!packages.has(name) && existsSync(pkg))
    failures.push(name + ': package form on disk but not declared in target.packages')
  if (existsSync(path.join(PY, name + '.py'))) failures.push(name + ': flat shim still exists')
}
for (const domain of source.target.domains || []) {
  const dir = path.join(PY, domain)
  if (!existsSync(path.join(dir, '__init__.py')))
    failures.push('domain ' + domain + ': missing __init__.py')
}
for (const dir of [path.join(ROOT, 'runtime'), path.join(ROOT, 'blender', 'python')]) {
  if (!existsSync(dir)) continue
  const flat = readdirSync(dir).filter((f) => f.endsWith('.py'))
  if (flat.length) failures.push(path.relative(ROOT, dir) + '/*.py not empty: ' + flat.join(', '))
}
const pkgSiblings = readdirSync(path.join(ROOT, 'blender', 'python')).filter(
  (f) => f !== 'dsh_blender_runtime',
)
if (pkgSiblings.length)
  failures.push('blender/python/ must contain only dsh_blender_runtime/: ' + pkgSiblings.join(', '))

const sourceAddresses = new Set()
const nonAddresses = new Set(source.target.nonAddresses || [])
for (const [name, meta] of Object.entries(modules)) {
  if (!nonAddresses.has(name)) sourceAddresses.add(meta.targetDomain + '.' + name)
}
const generated = new Set(Object.keys(addresses.addresses || {}))
if (generated.size !== sourceAddresses.size)
  failures.push(
    'addresses.json has ' + generated.size + ' addresses, source has ' + sourceAddresses.size,
  )
for (const address of sourceAddresses) {
  if (!generated.has(address)) failures.push('address missing from addresses.json: ' + address)
}
for (const address of generated) {
  if (!sourceAddresses.has(address)) failures.push('address not in python.json: ' + address)
}
if (JSON.stringify(addresses.domains) !== JSON.stringify(source.target.domains))
  failures.push('addresses.json domains differ from python.json')
if (JSON.stringify(addresses.nonAddresses) !== JSON.stringify(source.target.nonAddresses))
  failures.push('addresses.json nonAddresses differ from python.json')
if (JSON.stringify(addresses.packages) !== JSON.stringify(source.target.packages))
  failures.push('addresses.json packages differ from python.json')
for (const [name, meta] of Object.entries(modules)) {
  const generatedModule = addresses.modules && addresses.modules[name]
  if (!generatedModule || generatedModule.domain !== meta.targetDomain)
    failures.push('addresses.json module ' + name + ' has the wrong domain')
  if (!generatedModule || generatedModule.package !== packages.has(name))
    failures.push('addresses.json module ' + name + ' has the wrong package form')
}

const manifestTs = readFileSync(path.join(ROOT, 'runtime', 'paths', 'manifest.ts'), 'utf8')
if (/modules\.json/.test(manifestTs))
  failures.push('runtime/paths/manifest.ts still references the retired registry')
if (!/addresses\.generated/.test(manifestTs))
  failures.push('runtime/paths/manifest.ts does not use the generated address table')

if (failures.length) {
  console.error('check-runtime-layout: FAIL')
  for (const f of failures) console.error('  x ' + f)
  process.exit(1)
}
console.log(
  'check-runtime-layout: PASS (' +
    Object.keys(modules).length +
    ' modules / ' +
    generated.size +
    ' addresses in ' +
    (source.target.domains || []).length +
    ' domains)',
)
