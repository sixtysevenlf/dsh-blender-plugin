#!/usr/bin/env node
// modules.json is the only Python module map; every module resolves on disk.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PY = path.join(ROOT, 'blender', 'python', 'dsh_blender_runtime')
const manifest = JSON.parse(readFileSync(path.join(PY, 'modules.json'), 'utf8'))
const failures = []
const packaged = new Set((manifest.packages || []).map(String))
for (const [name, domain] of Object.entries(manifest.modules || {})) {
  if (!domain || domain === '.') failures.push(name + ': invalid domain ' + JSON.stringify(domain))
  const file = path.join(PY, String(domain), name + '.py')
  const pkg = path.join(PY, String(domain), name, '__init__.py')
  const wanted = packaged.has(name) ? pkg : file
  if (!existsSync(wanted)) failures.push(name + ': missing ' + path.relative(ROOT, wanted))
  if (packaged.has(name) && existsSync(file))
    failures.push(
      name + ': declared as a package but ' + path.relative(ROOT, file) + ' still exists',
    )
  if (!packaged.has(name) && existsSync(pkg))
    failures.push(name + ': package form on disk but not declared in modules.json packages')
  if (existsSync(path.join(PY, name + '.py'))) failures.push(name + ': flat shim still exists')
}
for (const domain of manifest.domains || []) {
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
if (
  !/modules\.json/.test(readFileSync(path.join(ROOT, 'runtime', 'paths', 'manifest.ts'), 'utf8'))
) {
  failures.push('runtime/paths/manifest.ts does not reference modules.json')
}
if (failures.length) {
  console.error('check-runtime-layout: FAIL')
  for (const f of failures) console.error('  x ' + f)
  process.exit(1)
}
console.log(
  'check-runtime-layout: PASS (' +
    Object.keys(manifest.modules).length +
    ' modules in ' +
    (manifest.domains || []).length +
    ' domains)',
)
