/**
 * Shared E2E assembly for queued headless jobs.
 *
 * The queue executor only owns lifecycle; headless semantics live in the
 * canonical engine surface. E2E scripts must inject this adapter instead of
 * constructing a SpawnJobExecutor without `headlessRun`.
 */
import os from 'node:os'
import path from 'node:path'

export async function createHeadlessRun(blenderExe, homeDir) {
  const { createEngine } = await import('../../lib/runtime/engine.js')
  const { createRuntimeEnv } = await import('../../lib/runtime/app-context.js')
  const { createProcessSupervisor } =
    await import('../../lib/runtime/capabilities/process-supervisor.js')
  const runtime = createRuntimeEnv()
  const addonClient = {
    ensure: async () => {},
    send: async () => ({ ok: false, error: { code: 'e2e_headless_only' } }),
    close: () => {},
  }
  const supervisor = createProcessSupervisor({
    homeDir: path.join(homeDir || os.tmpdir(), 'supervisor'),
    preflight: false,
  })
  const vision = {
    statusReport: async () => ({}),
    ensureInstalled: async () => ({}),
    op: async () => ({}),
  }
  const engine = createEngine(
    {
      addonClient,
      runtime: blenderExe ? { ...runtime, config: { ...runtime.config, blenderExe } } : runtime,
    },
    { supervisor, vision },
  )
  return (job) => engine.headlessJob(job)
}
