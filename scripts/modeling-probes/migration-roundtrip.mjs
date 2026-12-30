#!/usr/bin/env node
/**
 * Real Blender 4.2 -> built TS parser roundtrip probe for the 26 migrated P
 * actions. The Python fixture executes every action through
 * dispatch.bound_call + dispatch.execute; this probe re-verifies every receipt
 * with the built createOperatorRegistry/createOperatorInvoker without touching
 * the recorded inputs or results.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { ensureBuild } from '../ensure-build.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const FIXTURE = 'tests/integration/blender/modeling/migrated_dispatch.py'
const EXPECTED_OPS = {
  effect: [
    'modeling_effect_list',
    'modeling_effect_add',
    'modeling_effect_set',
    'modeling_effect_move',
    'modeling_effect_enable',
    'modeling_effect_remove',
    'modeling_effect_bake',
  ],
  immediate: [
    'modeling_cylinder_create',
    'modeling_prism_create',
    'modeling_loft_create',
    'modeling_stack_create',
    'modeling_boolean_cut',
    'modeling_hole_cut',
    'modeling_slots_cut',
    'modeling_bevel_bake',
    'modeling_shade_auto',
    'modeling_shade_flat',
    'modeling_normals_recalc',
    'modeling_mirror_create',
    'modeling_array_create',
  ],
  join: ['modeling_join_world_space'],
  mesh: ['modeling_mesh_repair', 'modeling_mesh_decimate'],
  sculpt: ['modeling_sculpt_remesh', 'modeling_sculpt_multires', 'modeling_sculpt_displace'],
}
const ALL_OPS = Object.values(EXPECTED_OPS).flat()
const EXPECTED_CATEGORY = new Map(
  Object.entries(EXPECTED_OPS).flatMap(([category, ops]) => ops.map((op) => [op, category])),
)

function artifactDir() {
  const base = path.join(ROOT, 'temp/test-artifacts/migration-roundtrip')
  const dir = path.join(base, 'run-' + Date.now() + '-' + process.pid)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function runFixture(dir) {
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts/modeling-bpy-fixture.mjs'), path.join(ROOT, FIXTURE)],
    {
      cwd: ROOT,
      env: { ...process.env, MIGRATION_ROUNDTRIP_DIR: dir },
      encoding: 'utf8',
      timeout: 360_000,
      windowsHide: true,
    },
  )
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error('Blender fixture failed (' + (result.signal || result.status) + ')')
  const file = path.join(dir, 'records.json')
  if (!fs.existsSync(file)) throw new Error('missing fixture records: ' + file)
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!payload || payload.version !== 1 || !Array.isArray(payload.records)) {
    throw new Error('invalid fixture records payload')
  }
  return payload.records
}

async function loadBuilt() {
  if (!ensureBuild()) throw new Error('built lib/ is unavailable; run node scripts/build.mjs all')
  const load = (relative) => import(pathToFileURL(path.join(ROOT, 'lib', relative)).href)
  return {
    registry: await load('modeling/operators/registry.js'),
    invoker: await load('modeling/operators/invoker.js'),
  }
}

function contextFor(record) {
  if (record.context === null || record.context === undefined) return undefined
  const source = record.context
  return {
    caller: source.caller ?? null,
    session: source.session ?? null,
    scope: source.scope ?? null,
    checkpoint: null,
  }
}

function buildInvoker(modules, op, result) {
  const registry = modules.registry.createOperatorRegistry()
  if (ALL_OPS.includes(op)) {
    registry.register(op, async () => structuredClone(result))
  }
  return modules.invoker.createOperatorInvoker(registry)
}

function pythonSummary(record) {
  const result = record.result ?? {}
  return {
    ok: result.ok,
    op: record.op,
    persistence: result.persistence,
    targets: result.targets,
    affected: result.affected,
    failure: result.failure,
  }
}

function mismatch(record, receipt) {
  const node = { ok: receipt.ok, failure: receipt.failure, summary: receipt.summary }
  return new Error(
    'MIGRATION_ROUNDTRIP_MISMATCH op=' +
      record.op +
      ' kind=' +
      record.kind +
      ' python=' +
      (record.kind === 'success' ? 'ok' : record.expected_code) +
      ' node=' +
      (receipt.ok ? 'ok' : receipt.failure && receipt.failure.code) +
      '\n  python=' +
      JSON.stringify(pythonSummary(record)) +
      '\n  node=' +
      JSON.stringify(node),
  )
}

function checkUnchanged(record, inputBefore, resultBefore) {
  if (!isDeepStrictEqual(record.input, inputBefore)) {
    throw new Error('recorded input was mutated while re-verifying ' + record.op)
  }
  if (!isDeepStrictEqual(record.result, resultBefore)) {
    throw new Error('recorded result was mutated while re-verifying ' + record.op)
  }
}

async function verifySuccess(modules, record) {
  const inputBefore = structuredClone(record.input)
  const resultBefore = structuredClone(record.result)
  const invoker = buildInvoker(modules, record.op, record.result)
  const receipt = await invoker.invoke(record.op, record.input, contextFor(record))
  if (receipt.ok !== true) throw mismatch(record, receipt)
  if (receipt.op !== record.op || receipt.version !== 1 || receipt.summary.ok !== true) {
    throw new Error(
      'unexpected success receipt shape for ' + record.op + ': ' + JSON.stringify(receipt.summary),
    )
  }
  for (const key of ['targets', 'affected', 'observations', 'artifacts']) {
    if (!isDeepStrictEqual(receipt[key], record.result[key])) {
      throw new Error('receipt ' + key + ' mismatch for ' + record.op)
    }
  }
  if (!isDeepStrictEqual(receipt.domain, record.result)) {
    throw new Error('receipt domain mismatch for ' + record.op)
  }
  checkUnchanged(record, inputBefore, resultBefore)
  return receipt
}

async function verifyRejection(modules, record) {
  const inputBefore = structuredClone(record.input)
  const resultBefore = structuredClone(record.result)
  const invoker = buildInvoker(modules, record.op, record.result)
  const receipt = await invoker.invoke(record.op, record.input, contextFor(record))
  if (receipt.ok !== false || !receipt.failure || receipt.failure.code !== record.expected_code) {
    throw mismatch(record, receipt)
  }
  checkUnchanged(record, inputBefore, resultBefore)
  return receipt
}

function validateRecords(records) {
  const successes = records.filter((entry) => entry.kind === 'success')
  const rejections = records.filter((entry) => entry.kind === 'rejection')
  if (successes.length !== ALL_OPS.length) {
    throw new Error('expected 26 success records, got ' + successes.length)
  }
  const seen = new Map()
  for (const record of successes) {
    if (!EXPECTED_CATEGORY.has(record.op) || EXPECTED_CATEGORY.get(record.op) !== record.category) {
      throw new Error(
        'unexpected migrated action record: ' + record.op + ' (' + record.category + ')',
      )
    }
    if (seen.has(record.op)) throw new Error('duplicate success record for ' + record.op)
    seen.set(record.op, record)
  }
  for (const op of ALL_OPS) {
    if (!seen.has(op)) throw new Error('missing success record for ' + op)
  }
  for (const record of rejections) {
    if (record.scene_unchanged !== true || record.result?.ok !== false) {
      throw new Error('invalid rejection record for ' + record.op)
    }
  }
  if (rejections.length < ALL_OPS.length) throw new Error('missing no-binding rejection records')
  return { successes, rejections }
}

async function main() {
  const dir = artifactDir()
  console.log('migration-roundtrip artifacts: ' + dir)
  const modules = await loadBuilt()
  const records = runFixture(dir)
  const { successes, rejections } = validateRecords(records)
  for (const record of records) {
    if (record.kind === 'success') await verifySuccess(modules, record)
    else await verifyRejection(modules, record)
  }
  const report = {
    ok: true,
    artifacts: dir,
    successes: successes.length,
    rejections: rejections.length,
    ops: successes.map((record) => record.op),
  }
  fs.writeFileSync(
    path.join(dir, 'verification.json'),
    JSON.stringify(report, null, 2) + '\n',
    'utf8',
  )
  console.log(
    'PASS migration-roundtrip: ' +
      report.successes +
      ' migrated actions and ' +
      report.rejections +
      ' rejections re-verified by built TS invoker',
  )
}

main().catch((error) => {
  console.error('migration-roundtrip: ' + (error && error.stack ? error.stack : String(error)))
  process.exitCode = 1
})
