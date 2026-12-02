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

function buildClient() {
  const script = path.join(HERE, 'build-client.mjs')
  console.log('build: client half (src/client → lib/client.js)')
  if (!fs.existsSync(script)) {
    console.log(
      'build: scripts/build-client.mjs 不存在 —— 跳过客户端半边（lib/client.js 不会更新）',
    )
    return 0
  }
  const r = spawnSync(process.execPath, [script], { cwd: ROOT, stdio: 'inherit', env: process.env })
  return typeof r.status === 'number' ? r.status : 1
}

console.log('build: project references (shared → runtime → host) · tsc=' + tsc)
const r = spawnSync(process.execPath, [tsc, '-b', path.join(ROOT, 'tsconfig.build.json')], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
})
if (r.status !== 0) process.exit(typeof r.status === 'number' ? r.status : 1)
const clientCode = buildClient()
if (clientCode !== 0) process.exit(clientCode)
// One local-code bundle avoids resolving the entire host tool graph on every CLI
// invocation. Keep npm peers external so defineTool uses the installed SDK.
const { build } = await import('vite')
await build({
  root: ROOT,
  configFile: false,
  publicDir: false,
  build: {
    ssr: path.join(ROOT, 'src/cli/command.ts'),
    target: 'node24',
    outDir: path.join(ROOT, 'lib'),
    emptyOutDir: false,
    minify: false,
    sourcemap: true,
    rolldownOptions: { output: { entryFileNames: 'cli.js', codeSplitting: false } },
  },
})
console.log('build: all targets OK')
process.exit(0)
