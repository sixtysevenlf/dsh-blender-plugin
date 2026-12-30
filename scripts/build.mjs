/**
 * scripts/build.mjs —— the single TypeScript build entry.
 *
 * `node scripts/build.mjs all` (also `npm run build`) runs one project-reference
 * build for shared → runtime → host, then builds the client half. It does not
 * build the Blender extension; that has its own extension build script.
 */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

const target = (process.argv[2] || '').toLowerCase()
if (target !== 'all') {
  console.error('build: usage: node scripts/build.mjs all')
  process.exit(2)
}

const printed = spawnSync(process.execPath, [path.join(HERE, 'typecheck.mjs'), '--print'], {
  cwd: ROOT,
  encoding: 'utf8',
  env: process.env,
})
if (printed.status !== 0) {
  console.error(String(printed.stderr || printed.stdout || '').trim())
  process.exit(2)
}
const tsc = (printed.stdout || '').trim()

function buildPolicy() {
  const script = path.join(HERE, 'build-modeling-policy.mjs')
  console.log(
    'build: modeling evaluation policy (config + approved rulepack → lib/modeling/evaluation-policy-v1.json)',
  )
  if (!fs.existsSync(script)) {
    console.error('build: scripts/build-modeling-policy.mjs 不存在 —— 评估策略无法打包')
    return 1
  }
  const r = spawnSync(process.execPath, [script], { cwd: ROOT, stdio: 'inherit', env: process.env })
  return typeof r.status === 'number' ? r.status : 1
}

function buildClient() {
  const script = path.join(HERE, 'build-client.mjs')
  console.log('build: client half (src/surfaces/web → lib/client.next.js)')
  if (!fs.existsSync(script)) {
    console.error('build: scripts/build-client.mjs 不存在 —— 客户端半边无法构建')
    return 1
  }
  const r = spawnSync(process.execPath, [script], { cwd: ROOT, stdio: 'inherit', env: process.env })
  return typeof r.status === 'number' ? r.status : 1
}

const policyCode = buildPolicy()
if (policyCode !== 0) process.exit(policyCode)

console.log('build: project references (shared → runtime → host) · tsc=' + tsc)
const r = spawnSync(process.execPath, [tsc, '-b', path.join(ROOT, 'tsconfig.build.json')], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
})
if (r.status !== 0) process.exit(typeof r.status === 'number' ? r.status : 1)
const clientCode = buildClient()
if (clientCode !== 0) process.exit(clientCode)
const clientPath = path.join(ROOT, 'lib', 'client.js')
if (fs.existsSync(clientPath)) {
  const bundle = fs.readFileSync(clientPath, 'utf8')
  const forbidden = [
    /require\(['"](?:node:)?(?:fs|path|net|http|https|child_process|crypto|sqlite|os|url)['"]\)/,
    /\bhost-read-transport-state\b/,
    /\breadTaskProjection\b/,
    /\bopenLedgerStore\b/,
    /\bbetter-sqlite3\b/,
    /\bnode:sqlite\b/,
    /\brandomBytes\b/,
  ]
  for (const pattern of forbidden) {
    if (pattern.test(bundle)) {
      console.error('build: lib/client.js contains server-only marker ' + String(pattern))
      process.exit(1)
    }
  }
  console.log('build: client bundle browser-safe (' + bundle.length + ' B)')
}
console.log('build: all targets OK')
process.exit(0)
