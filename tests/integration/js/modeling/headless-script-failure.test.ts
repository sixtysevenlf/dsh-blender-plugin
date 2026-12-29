/**
 * Real Blender headless job failures through the canonical queue and /job surface.
 *
 * Requires DSH_BLENDER_EXE (Blender 4.2.x). Without it the suite is skipped so CI
 * hosts without Blender stay honest; with it configured the three outcomes run
 * against the real process: uncaught exceptions fail, normal and caught-exception
 * scripts succeed, and script_file honors the same exit-code contract.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startBackend } from '../../../helpers/backend'

const configuredExe = process.env.DSH_BLENDER_EXE || ''
if (configuredExe && !fs.existsSync(configuredExe)) {
  throw new Error('DSH_BLENDER_EXE does not exist: ' + configuredExe)
}
const hasBlender = !!configuredExe

const headers = {
  'x-dsh-host-id': 'host-headless-script',
  'x-dsh-session-id': 'dsh-headless-script',
  'x-dsh-agent-id': 'agent-main',
  'x-dsh-agent-role': 'main',
}

const artifactRoot = path.resolve(
  process.cwd(),
  'temp',
  'test-artifacts',
  'headless-script-failure-' + String(process.pid),
)
let backend: Awaited<ReturnType<typeof startBackend>> | null = null

async function postJob(body: Record<string, unknown>): Promise<any> {
  if (!backend) throw new Error('backend is not started')
  const response = await fetch(backend.base + '/job', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  const raw = await response.text()
  const lines = raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  const json = lines[lines.length - 1]
  expect(response.status).toBe(200)
  return json
}

describe.skipIf(!hasBlender)('real Blender headless script failure semantics', () => {
  beforeAll(async () => {
    const workDir = path.join(artifactRoot, 'work')
    const home = path.join(artifactRoot, 'home')
    fs.mkdirSync(workDir, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    backend = await startBackend({
      env: { DSH_BLENDER_EXE: configuredExe },
      workDir,
      home,
    })
  }, 60_000)

  afterAll(async () => {
    if (backend) await backend.stop()
    backend = null
    fs.rmSync(artifactRoot, { recursive: true, force: true })
  }, 60_000)

  it('fails an uncaught exception script with exit code 2 in wait and collect', async () => {
    const outdir = path.join(artifactRoot, 'work', 'uncaught-out')
    fs.mkdirSync(outdir, { recursive: true })
    const started = await postJob({
      op: 'start',
      kind: 'headless',
      script: 'print("before-boom", flush=True)\nraise RuntimeError("HEADLESS_BOOM")\n',
      outdir,
      timeout_ms: 120000,
    })
    expect(started.ok).toBe(true)
    const id = String(started.job.id)

    const waited = await postJob({ op: 'wait', id, timeout_ms: 120000 })
    expect(waited.ok).toBe(true)
    expect(waited.waitTimedOut).toBe(false)
    expect(waited.job.state).toBe('failed')
    expect(waited.job.result?.exitCode).toBe(2)
    expect(waited.job.error?.code).toBe('script_error')
    expect(String(waited.job.error?.root_cause || '')).toContain('RuntimeError: HEADLESS_BOOM')

    const collected = await postJob({ op: 'collect', id, tail: 8000 })
    expect(collected.ok).toBe(true)
    expect(collected.job.state).toBe('failed')
    expect(collected.job.error?.code).toBe('script_error')
    expect(String(collected.job.logs.stderr || '')).toContain('RuntimeError: HEADLESS_BOOM')
    expect(String(collected.job.logs.stdout || '')).not.toContain('script-end')
    expect(String(collected.job.logs.stdout || '')).not.toContain('"name": "done"')
  }, 60_000)

  it('completes a normal script with exit code 0', async () => {
    const outdir = path.join(artifactRoot, 'work', 'normal-out')
    fs.mkdirSync(outdir, { recursive: true })
    const started = await postJob({
      op: 'start',
      kind: 'headless',
      script: 'import json\nprint("HEADLESS " + json.dumps({"ok": True, "probe": "normal"}))\n',
      outdir,
      timeout_ms: 120000,
    })
    const id = String(started.job.id)
    const waited = await postJob({ op: 'wait', id, timeout_ms: 120000 })
    expect(waited.job.state).toBe('completed')
    expect(waited.job.result?.exitCode).toBe(0)
    expect(waited.job.result?.parsed).toEqual({ ok: true, probe: 'normal' })
    expect(waited.job.error).toBeNull()
    const collected = await postJob({ op: 'collect', id, tail: 4000 })
    expect(collected.job.state).toBe('completed')
    expect(collected.job.error).toBeNull()
  }, 60_000)

  it('completes scripts that catch exceptions and print Traceback text', async () => {
    const outdir = path.join(artifactRoot, 'work', 'caught-out')
    fs.mkdirSync(outdir, { recursive: true })
    const script = [
      'import json, traceback',
      'try:',
      '    raise ValueError("caught-boom")',
      'except Exception:',
      '    traceback.print_exc()',
      'print("Traceback (most recent call last)")',
      'print("HEADLESS " + json.dumps({"ok": True}))',
    ].join('\n')
    const started = await postJob({
      op: 'start',
      kind: 'headless',
      script,
      outdir,
      timeout_ms: 120000,
    })
    const id = String(started.job.id)
    const waited = await postJob({ op: 'wait', id, timeout_ms: 120000 })
    expect(waited.job.state).toBe('completed')
    expect(waited.job.result?.exitCode).toBe(0)
    expect(waited.job.result?.parsed).toEqual({ ok: true })
    expect(waited.job.error).toBeNull()
    const collected = await postJob({ op: 'collect', id, tail: 8000 })
    expect(collected.job.state).toBe('completed')
    expect(String(collected.job.logs.stderr || '')).toContain('ValueError: caught-boom')
    expect(collected.job.error).toBeNull()
  }, 60_000)

  it('completes a normal script with hard_exit disabled', async () => {
    const outdir = path.join(artifactRoot, 'work', 'hard-exit-off-out')
    fs.mkdirSync(outdir, { recursive: true })
    const started = await postJob({
      op: 'start',
      kind: 'headless',
      script: 'import json\nprint("HEADLESS " + json.dumps({"ok": True, "hard_exit": False}))\n',
      outdir,
      hard_exit: false,
      timeout_ms: 120000,
    })
    const id = String(started.job.id)
    const waited = await postJob({ op: 'wait', id, timeout_ms: 120000 })
    expect(waited.job.state).toBe('completed')
    expect(waited.job.result?.exitCode).toBe(0)
    expect(waited.job.result?.parsed).toEqual({ ok: true, hard_exit: false })
    expect(waited.job.error).toBeNull()
  }, 60_000)

  it('fails an uncaught exception script_file with hard_exit disabled', async () => {
    if (!backend) throw new Error('backend is not started')
    const outdir = path.join(artifactRoot, 'work', 'script-file-out')
    fs.mkdirSync(outdir, { recursive: true })
    const entry = path.join(backend.workDir, 'failing_entry.py')
    fs.writeFileSync(entry, 'raise RuntimeError("HEADLESS_FILE_BOOM")\n', 'utf8')
    const started = await postJob({
      op: 'start',
      kind: 'headless',
      script_file: entry,
      outdir,
      hard_exit: false,
      timeout_ms: 120000,
    })
    const id = String(started.job.id)
    const waited = await postJob({ op: 'wait', id, timeout_ms: 120000 })
    expect(waited.job.state).toBe('failed')
    expect(waited.job.result?.exitCode).toBe(2)
    expect(waited.job.error?.code).toBe('script_error')
    expect(String(waited.job.error?.root_cause || '')).toContain('RuntimeError: HEADLESS_FILE_BOOM')
    const collected = await postJob({ op: 'collect', id, tail: 8000 })
    expect(collected.job.state).toBe('failed')
    expect(String(collected.job.logs.stderr || '')).toContain('RuntimeError: HEADLESS_FILE_BOOM')
  }, 60_000)
})
