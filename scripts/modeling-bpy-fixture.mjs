#!/usr/bin/env node
/** Run one repository modeling fixture in an isolated Blender 4.2 background process. */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = fs.realpathSync(path.resolve(import.meta.dirname, '..'))
const fixtures = path.join(root, 'tests/integration/blender/modeling')

function insideFixtures(file) {
  const relative = path.relative(fixtures, file)
  return (
    !path.isAbsolute(relative) &&
    !relative.startsWith('..' + path.sep) &&
    path.extname(file) === '.py'
  )
}

function fixturePath(args) {
  if (args.length !== 1 || args[0].startsWith('-')) {
    throw new Error('expected one tests/integration/blender/modeling/<fixture>.py path')
  }
  const file = path.resolve(args[0])
  if (!insideFixtures(file)) throw new Error('invalid modeling fixture path')
  const real = fs.realpathSync(file)
  if (!insideFixtures(real) || !fs.statSync(real).isFile()) {
    throw new Error('expected a regular .py file inside tests/integration/blender/modeling')
  }
  return real
}

function blenderPath() {
  const configured = process.env.DSH_BLENDER_EXE || process.env.BLENDER_BIN
  const cache = path.join(root, '.cache/blender-4.2.23')
  const binary = process.platform === 'win32' ? 'blender-4.2.23-windows-x64/blender.exe' : 'blender'
  const file = configured || path.join(cache, binary)
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Blender 4.2 missing at ${file}. Set DSH_BLENDER_EXE or BLENDER_BIN`)
  }
  return fs.realpathSync(file)
}

function isolatedEnv(work) {
  const env = { ...process.env, TEMP: work, TMP: work, TMPDIR: work }
  for (const key of Object.keys(env)) {
    if (/^(?:BLENDER_|DSH_BLENDER_|PYTHON)/i.test(key)) delete env[key]
  }
  for (const key of ['BLENDER_USER_CONFIG', 'BLENDER_USER_SCRIPTS', 'BLENDER_USER_EXTENSIONS']) {
    env[key] = path.join(work, key)
    fs.mkdirSync(env[key])
  }
  return env
}

// Validate the embedded runtime before loading any fixture. Require completion even when a
// misconfigured executable or an early quit returns zero without running the whole script.
const bootstrap = `
import inspect, json, os, runpy, sys
from pathlib import Path
import _bpy, bpy

binary, script = sys.argv[sys.argv.index('--') + 1:]
app = bpy.app
if app.version[:2] != (4, 2) or app.version_cycle != 'release':
    raise RuntimeError(f'expected Blender 4.2 release, got {app.version_string}')
if not (inspect.isbuiltin(_bpy.ops.call) and _bpy.app is app and _bpy.data is bpy.data
        and os.path.samefile(binary, app.binary_path) and app.background and app.factory_startup
        and not bpy.data.filepath and __debug__):
    raise RuntimeError('expected native Blender with a fresh background scene and assertions enabled')
receipt = Path.cwd() / 'completed.json'
sys.dont_write_bytecode = True
sys.argv[:] = [script]
sys.path.insert(0, str(Path(script).parent))
runpy.run_path(script, run_name='__main__')
receipt.write_text(json.dumps({'pid': os.getpid(), 'version': list(app.version)}), encoding='utf-8')
`

function run(script, binary, work) {
  const args = [
    '--background',
    '--factory-startup',
    '--disable-autoexec',
    '--offline-mode',
    '--python-exit-code',
    '1',
    '--python-expr',
    bootstrap,
    '--',
    binary,
    script,
  ]
  const result = spawnSync(binary, args, {
    cwd: work,
    env: isolatedEnv(work),
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
    timeout: 300_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Blender failed (${result.signal || result.status})`)
  const receipt = path.join(work, 'completed.json')
  if (!fs.existsSync(receipt)) throw new Error('missing Blender fixture completion record')
  const { pid, version } = JSON.parse(fs.readFileSync(receipt, 'utf8'))
  if (pid !== result.pid || !Array.isArray(version) || !/^4\.2\.\d+$/.test(version.join('.'))) {
    throw new Error('unverified Blender 4.2 fixture completion record')
  }
  console.log(`PASS ${path.basename(script)} (Blender ${version.join('.')})`)
}

try {
  const script = fixturePath(process.argv.slice(2))
  const binary = blenderPath()
  const base = path.join(root, 'temp/test-artifacts/legacy-fixture')
  fs.mkdirSync(base, { recursive: true })
  const work = fs.mkdtempSync(path.join(base, 'run-'))
  try {
    run(script, binary, work)
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
} catch (error) {
  console.error(`modeling-bpy-fixture: ${error.message}`)
  process.exitCode = 1
}
