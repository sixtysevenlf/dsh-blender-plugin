#!/usr/bin/env node
/**
 * E2E: real Blender headless script failure semantics (task 1.51).
 *
 * Not part of unit/integration CI: every job below starts a real Blender 4.2
 * process via the canonical headless queue core. Run with DSH_BLENDER_EXE
 * pointing at an isolated Blender 4.2.x executable; a missing executable is a
 * hard failure, never a skip.
 */
import fs from 'node:fs'
import path from 'node:path'
import { ensureBuild } from '../../scripts/ensure-build.mjs'

const root = path.resolve(import.meta.dirname, '..', '..')
const artifactRoot = path.join(
  root,
  'temp',
  'test-artifacts',
  'headless-script-failure-e2e-' + String(process.pid),
)
const workDir = path.join(artifactRoot, 'work')
const homeDir = path.join(artifactRoot, 'home')
fs.mkdirSync(workDir, { recursive: true })
fs.mkdirSync(homeDir, { recursive: true })
process.env.DSH_BLENDER_WORKDIR = workDir
process.env.DSH_BLENDER_HOME = homeDir

ensureBuild()
const { createRuntimeEnv } = await import('../../lib/runtime/app-context.js')
const { JobQueue } = await import('../../lib/runtime/services/jobs/queue.js')
const { JobStore } = await import('../../lib/runtime/services/jobs/store.js')
const { HeadlessJobExecutor } =
  await import('../../lib/runtime/services/jobs/executors/headless.js')
const { createHeadlessRun } = await import('./headless-adapter.mjs')

const CFG = createRuntimeEnv().config
const exe = process.env.DSH_BLENDER_EXE || CFG.blenderExe
if (!exe || !fs.existsSync(exe)) {
  console.error(
    'FAIL headless-script-failure E2E: no Blender executable (set DSH_BLENDER_EXE to Blender 4.2.x)',
  )
  fs.rmSync(artifactRoot, { recursive: true, force: true })
  process.exit(1)
}

const caller = { hostId: 'e2e', dshSessionId: 'e2e', agentId: 'e2e-main', role: 'main' }
const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : ''))
}

let queue = null
let fatal = null
try {
  const jobHome = path.join(artifactRoot, 'job-home')
  fs.mkdirSync(path.join(jobHome, 'queue'), { recursive: true })
  const store = new JobStore({
    homeDir: jobHome,
    queueFile: path.join(jobHome, 'queue', 'queue.json'),
  })
  await store.load()
  const headlessRun = await createHeadlessRun(exe, artifactRoot)
  queue = new JobQueue({
    executor: new HeadlessJobExecutor(headlessRun),
    store,
  })

  async function runJob(params) {
    const submitted = queue.submit(caller, {
      kind: 'headless',
      timeout_ms: 120000,
      ...params,
    })
    const waited = await queue.wait(caller, submitted.id, 120000)
    const collected = queue.collect(caller, submitted.id, 8000)
    return { waited, collected }
  }

  const uncaughtOut = path.join(workDir, 'uncaught-out')
  fs.mkdirSync(uncaughtOut, { recursive: true })
  const uncaught = await runJob({
    script: 'print("before-boom", flush=True)\nraise RuntimeError("HEADLESS_BOOM")\n',
    outdir: uncaughtOut,
  })
  const uncaughtJob = uncaught.waited.job
  const uncaughtCollected = uncaught.collected.job
  check(
    'uncaught script fails wait and collect with exit code 2 and script_error',
    !uncaught.waited.waitTimedOut &&
      uncaughtJob.state === 'failed' &&
      uncaughtCollected.state === 'failed' &&
      uncaughtJob.result?.exitCode === 2 &&
      uncaughtJob.error?.code === 'script_error' &&
      String(uncaughtJob.error?.root_cause || '').includes('RuntimeError: HEADLESS_BOOM') &&
      String(uncaughtCollected.logs?.stderr || '').includes('RuntimeError: HEADLESS_BOOM') &&
      !String(uncaughtCollected.logs?.stdout || '').includes('script-end') &&
      !String(uncaughtCollected.logs?.stdout || '').includes('"name": "done"'),
    String(uncaughtJob.state) +
      ' exit=' +
      String(uncaughtJob.result?.exitCode) +
      ' code=' +
      String(uncaughtJob.error?.code),
  )

  const normalOut = path.join(workDir, 'normal-out')
  fs.mkdirSync(normalOut, { recursive: true })
  const normal = await runJob({
    script: 'import json\nprint("HEADLESS " + json.dumps({"ok": True, "probe": "normal"}))\n',
    outdir: normalOut,
  })
  const normalJob = normal.waited.job
  const normalCollected = normal.collected.job
  check(
    'normal script completes with exit code 0 and parsed result',
    normalJob.state === 'completed' &&
      normalJob.result?.exitCode === 0 &&
      JSON.stringify(normalJob.result?.parsed) === JSON.stringify({ ok: true, probe: 'normal' }) &&
      normalJob.error === null &&
      normalCollected.state === 'completed' &&
      normalCollected.error === null,
    String(normalJob.state) + ' exit=' + String(normalJob.result?.exitCode),
  )

  const caughtOut = path.join(workDir, 'caught-out')
  fs.mkdirSync(caughtOut, { recursive: true })
  const caught = await runJob({
    script: [
      'import json, traceback',
      'try:',
      '    raise ValueError("caught-boom")',
      'except Exception:',
      '    traceback.print_exc()',
      'print("Traceback (most recent call last)")',
      'print("HEADLESS " + json.dumps({"ok": True}))',
    ].join('\n'),
    outdir: caughtOut,
  })
  const caughtJob = caught.waited.job
  const caughtCollected = caught.collected.job
  check(
    'caught exception and Traceback log still complete successfully',
    caughtJob.state === 'completed' &&
      caughtJob.result?.exitCode === 0 &&
      JSON.stringify(caughtJob.result?.parsed) === JSON.stringify({ ok: true }) &&
      caughtJob.error === null &&
      caughtCollected.state === 'completed' &&
      String(caughtCollected.logs?.stderr || '').includes('ValueError: caught-boom') &&
      caughtCollected.error === null,
    String(caughtJob.state) + ' exit=' + String(caughtJob.result?.exitCode),
  )

  const hardExitOffOut = path.join(workDir, 'hard-exit-off-out')
  fs.mkdirSync(hardExitOffOut, { recursive: true })
  const hardExitOff = await runJob({
    script: 'import json\nprint("HEADLESS " + json.dumps({"ok": True, "hard_exit": False}))\n',
    outdir: hardExitOffOut,
    hard_exit: false,
  })
  const hardExitJob = hardExitOff.waited.job
  check(
    'normal script completes with hard_exit disabled',
    hardExitJob.state === 'completed' &&
      hardExitJob.result?.exitCode === 0 &&
      JSON.stringify(hardExitJob.result?.parsed) ===
        JSON.stringify({ ok: true, hard_exit: false }) &&
      hardExitJob.error === null,
    String(hardExitJob.state) + ' exit=' + String(hardExitJob.result?.exitCode),
  )

  const scriptFileOut = path.join(workDir, 'script-file-out')
  fs.mkdirSync(scriptFileOut, { recursive: true })
  const entry = path.join(workDir, 'failing_entry.py')
  fs.writeFileSync(entry, 'raise RuntimeError("HEADLESS_FILE_BOOM")\n', 'utf8')
  const scriptFile = await runJob({
    script_file: entry,
    outdir: scriptFileOut,
    hard_exit: false,
  })
  const scriptFileJob = scriptFile.waited.job
  const scriptFileCollected = scriptFile.collected.job
  check(
    'uncaught script_file fails wait and collect with exit code 2',
    scriptFileJob.state === 'failed' &&
      scriptFileCollected.state === 'failed' &&
      scriptFileJob.result?.exitCode === 2 &&
      scriptFileJob.error?.code === 'script_error' &&
      String(scriptFileJob.error?.root_cause || '').includes('RuntimeError: HEADLESS_FILE_BOOM') &&
      String(scriptFileCollected.logs?.stderr || '').includes('RuntimeError: HEADLESS_FILE_BOOM'),
    String(scriptFileJob.state) +
      ' exit=' +
      String(scriptFileJob.result?.exitCode) +
      ' code=' +
      String(scriptFileJob.error?.code),
  )
} catch (error) {
  fatal = error
  console.error(
    'FAIL headless-script-failure E2E:',
    error && error.stack ? error.stack : String(error),
  )
} finally {
  try {
    if (queue) await queue.close()
  } catch {
    /* best effort */
  }
  fs.rmSync(artifactRoot, { recursive: true, force: true })
}

const failed = checks.filter((item) => !item.ok)
if (fatal || failed.length) {
  console.error(
    'FAIL headless-script-failure E2E' +
      (failed.length ? ' · ' + failed.map((x) => x.name).join(', ') : ''),
  )
  process.exit(1)
}
console.log('PASS headless-script-failure E2E · 5/5 · blender ' + path.basename(exe))
