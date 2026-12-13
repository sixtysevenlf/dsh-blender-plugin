#!/usr/bin/env node
/**
 * build-client.mjs — bundle the browser half with esbuild.
 *
 * Source:  src/surfaces/web/index.ts (the TS slices ported in 3.2)
 * Output:  lib/client.next.js (+ .map) during 3.3; 3.4 switches the export.
 *
 * The bundle keeps the DSH loader envelope:
 *   window.__ModuleLoader__.load({ id, factory: (require) => { ... } })
 * esbuild emits CJS; banner/footer add the wrapper and `module.exports` result.
 * React stays external: the factory receives it through `require`.
 *
 * Usage:
 *   node scripts/build-client.mjs                     # write lib/client.next.js
 *   node scripts/build-client.mjs --out /tmp/x.js     # write elsewhere
 *   node scripts/build-client.mjs --check             # build in a temp dir, compare sha256
 *
 * Exit: 0 = success/latest; 1 = source missing, build error, or stale output.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')
const DEFAULT_ENTRY = path.join(ROOT, 'src', 'surfaces', 'web', 'index.ts')
const DEFAULT_OUT = path.join(ROOT, 'lib', 'client.next.js')

const argv = process.argv.slice(2)
function flagValue(name) {
  const i = argv.indexOf(name)
  if (i < 0) return null
  const value = argv[i + 1]
  if (value === undefined || value.startsWith('--')) {
    console.error('build-client: ' + name + ' 需要一个路径参数')
    process.exit(1)
  }
  return value
}

const CHECK_ONLY = argv.includes('--check')
const entryArg = flagValue('--src')
const outArg = flagValue('--out')
const ENTRY = entryArg ? path.resolve(process.cwd(), entryArg) : DEFAULT_ENTRY
const OUT = outArg ? path.resolve(process.cwd(), outArg) : DEFAULT_OUT

if (!fs.existsSync(ENTRY)) {
  console.error('build-client: 入口不存在：' + path.relative(ROOT, ENTRY))
  console.error('  客户端入口应位于 src/surfaces/web/index.ts。')
  process.exit(1)
}

const BANNER = `window.__ModuleLoader__.load({
  id: 'dsh-blender-plugin',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;`
const FOOTER = `    return module.exports;
  },
});`

/** Deterministic virtual entry: the loader hands the factory a require() for react. */
const ENTRY_SOURCE = [
  "import * as React from 'react'",
  "import { createWebPlugin } from './index'",
  'const plugin = createWebPlugin(React)',
  'module.exports = plugin',
  '',
].join('\n')

async function bundle(outfile) {
  return build({
    stdin: {
      contents: ENTRY_SOURCE,
      resolveDir: path.dirname(ENTRY),
      sourcefile: path.join(path.dirname(path.relative(ROOT, ENTRY)), 'bundle-entry.ts'),
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'es2020',
    external: ['react'],
    sourcemap: 'external',
    sourcesContent: true,
    write: false,
    banner: { js: BANNER },
    footer: { js: FOOTER },
    legalComments: 'none',
    logLevel: 'silent',
  })
}

function outputs(result, outfile) {
  const files = new Map()
  for (const item of result.outputFiles || []) files.set(path.resolve(item.path), item)
  // esbuild keys the js as outfile and the map as outfile + '.map'
  return {
    js: files.get(path.resolve(outfile)),
    map: files.get(path.resolve(outfile + '.map')),
  }
}

/** Legacy copy from src/client/index.js (kept until 3.4 removes the JS entry). */
function legacyCode() {
  const legacySrc = path.join(ROOT, 'src', 'client', 'index.js')
  if (!fs.existsSync(legacySrc)) return null
  return fs
    .readFileSync(legacySrc, 'utf8')
    .replace(/^[ \t]*\/\/[#@][ \t]*sourceMappingURL=[^\n]*$/gm, '')
    .replace(/\n{3,}$/, '\n')
}

function sha(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

async function main() {
  const result = await bundle(OUT)
  const built = outputs(result, OUT)
  if (!built.js) throw new Error('esbuild produced no JS output')
  const js = built.js.contents
  const map = built.map ? built.map.contents : null

  if (CHECK_ONLY) {
    if (!fs.existsSync(OUT)) {
      console.error('build-client --check: 产物不存在 → ' + path.relative(ROOT, OUT))
      process.exit(1)
    }
    const current = fs.readFileSync(OUT)
    if (sha(current) !== sha(js)) {
      console.error('build-client --check: 产物已过期 → ' + path.relative(ROOT, OUT))
      console.error('  期望 sha256 ' + sha(js).slice(0, 12) + ' / ' + js.length + ' B')
      console.error('  实际 sha256 ' + sha(current).slice(0, 12) + ' / ' + current.length + ' B')
      console.error('  修法：node scripts/build-client.mjs')
      process.exit(1)
    }
    // 3.3 keeps the legacy copy until 3.4: --check also proves lib/client.js
    // still matches src/client/index.js so a stray edit fails the gate.
    if (!outArg) {
      const legacyOut = path.join(ROOT, 'lib', 'client.js')
      if (legacyCode() !== null && fs.existsSync(legacyOut)) {
        if (fs.readFileSync(legacyOut, 'utf8') !== legacyCode()) {
          console.error('build-client --check: 旧产物已过期 → lib/client.js（3.4 前保留对照）')
          process.exit(1)
        }
      }
    }
    if (map) {
      const mapPath = OUT + '.map'
      if (!fs.existsSync(mapPath) || sha(fs.readFileSync(mapPath)) !== sha(map)) {
        console.error('build-client --check: sourcemap 已过期 → ' + path.relative(ROOT, mapPath))
        process.exit(1)
      }
    }
    console.log(
      'build-client --check: 最新 ✅  ' +
        path.relative(ROOT, OUT) +
        '  sha256 ' +
        sha(js).slice(0, 12) +
        ' / ' +
        js.length +
        ' B',
    )
    return
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, js)
  if (map) fs.writeFileSync(OUT + '.map', map)
  if (!outArg) {
    const legacy = legacyCode()
    if (legacy !== null) fs.writeFileSync(path.join(ROOT, 'lib', 'client.js'), legacy)
  }
  console.log('build-client: ' + path.relative(ROOT, ENTRY) + ' → ' + path.relative(ROOT, OUT))
  console.log('  · ' + js.length + ' B  sha256 ' + sha(js).slice(0, 12))
  console.log('  · sourcemap：' + (map ? path.basename(OUT) + '.map' : '无'))
}

main().catch((error) => {
  console.error('build-client: ' + (error && error.message ? error.message : String(error)))
  process.exit(1)
})
