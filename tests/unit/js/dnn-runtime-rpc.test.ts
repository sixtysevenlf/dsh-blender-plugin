import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RUNTIME_RPC_METHODS,
  handleRuntimeRpc,
  type RuntimeRpcDeps,
} from '../../../runtime/vision/runtime-rpc.js'
import { runtimeInstallDir } from '../../../runtime/vision/runtime-installer.js'
import {
  createEmptyRuntimeState,
  readRuntimeInstallState,
  writeRuntimeInstallState,
} from '../../../runtime/vision/runtime-state.js'
import { venvPythonPath } from '../../../runtime/vision/python-detect.js'

const NOW = Date.parse('2026-12-25T02:00:00.000Z')
const OWNER = { principal: { kind: 'owner' } }
const AGENT = { principal: { kind: 'agent' } }
const temps: string[] = []

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-rpc-'))
  temps.push(dir)
  return dir
}

function rpcError(res: unknown): { code: string; message: string } {
  const record = res as { ok?: boolean; error?: { code?: string; message?: string } }
  if (!record || record.ok !== false || !record.error)
    throw new Error('expected RPC failure: ' + JSON.stringify(res))
  return { code: String(record.error.code), message: String(record.error.message) }
}

function rpcValue<T = any>(res: unknown): T {
  const record = res as { ok?: boolean; value?: T; error?: unknown }
  if (!record || record.ok !== true) throw new Error('expected RPC success: ' + JSON.stringify(res))
  return record.value as T
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('condition not met before timeout')
}

function fakeSuccess(plan: any, installationId = 'inst-1') {
  const directory = runtimeInstallDir(
    path.dirname(path.dirname(path.dirname('') || '.')),
    'cpu',
    installationId,
  )
  return {
    ok: true as const,
    target: plan.target,
    installationId,
    directory,
    python: path.join(directory, 'python.exe'),
    provider: plan.provider,
    plan,
    pointer: {
      installationId,
      target: plan.target,
      directory,
      python: path.join(directory, 'python.exe'),
      provider: plan.provider,
      engine: 'onnxruntime',
      verifiedAt: new Date(NOW).toISOString(),
      supportLevel: plan.supportLevel,
      lockFile: plan.lock.file,
      lockSha256: plan.lock.sha256,
    },
    state: createEmptyRuntimeState(NOW),
    logPath: '/tmp/runtime-install.log',
    progress: [],
  }
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('owner-only managed runtime RPC (task 6.1)', () => {
  it('rejects non-owner peers for every fixed method before touching dependencies', async () => {
    const sharedRoot = tempRoot()
    let installerCalls = 0
    const deps: RuntimeRpcDeps = {
      sharedRoot,
      platform: 'win32-x64',
      now: () => NOW,
      install: async () => {
        installerCalls += 1
        throw new Error('must not install')
      },
    }
    expect([...RUNTIME_RPC_METHODS]).toEqual([
      'vision.runtime.catalog',
      'vision.runtime.status',
      'vision.runtime.plan',
      'vision.runtime.install',
      'vision.runtime.cancel',
      'vision.runtime.retry',
      'vision.runtime.remove',
    ])
    for (const method of RUNTIME_RPC_METHODS) {
      const res = await handleRuntimeRpc({ method, target: 'cpu', confirmation: 'x' }, AGENT, deps)
      expect(rpcError(res).code).toBe('forbidden')
    }
    expect(installerCalls).toBe(0)
    expect(fs.existsSync(path.join(sharedRoot, 'vision'))).toBe(false)
  })

  it('handles catalog/status/plan read-only with narrow fields and no filesystem side effects', async () => {
    const sharedRoot = tempRoot()
    const deps: RuntimeRpcDeps = { sharedRoot, platform: 'win32-x64', now: () => NOW }
    const catalog = rpcValue<{ entries: any[] }>(
      await handleRuntimeRpc({ method: 'vision.runtime.catalog' }, OWNER, deps),
    )
    expect(catalog.entries.map((entry) => entry.target)).toEqual(['cpu', 'cuda', 'directml'])
    const cpu = catalog.entries.find((entry) => entry.target === 'cpu')
    expect(cpu).toMatchObject({
      package: 'onnxruntime',
      version: '1.30.0',
      provider: 'CPUExecutionProvider',
      supportLevel: 'verified',
    })
    const dml = catalog.entries.find((entry) => entry.target === 'directml')
    expect(dml.supportLevel).toBe('candidate')
    expect(JSON.stringify(dml)).toMatch(/unverified/i)

    const status = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.status' }, OWNER, deps),
    )
    expect(status.schemaVersion).toBe(1)
    expect(status.targets.map((item: any) => item.target)).toEqual(['cpu', 'cuda', 'directml'])
    expect(status.targets.find((item: any) => item.target === 'cpu').ready).toBeNull()
    expect(status.jobs).toEqual({})

    const planned = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.plan', target: 'cpu' }, OWNER, deps),
    )
    expect(planned.plan.target).toBe('cpu')
    expect(planned.plan.platform).toBe('win32-x64')
    expect(planned.plan.packages.length).toBeGreaterThan(0)
    expect(
      planned.plan.packages.every((pkg: any) =>
        pkg.wheels.every(
          (wheel: any) =>
            /^[a-f0-9]{64}$/.test(wheel.sha256) &&
            wheel.url.startsWith('https://files.pythonhosted.org/'),
        ),
      ),
    ).toBe(true)
    expect(typeof planned.confirmation.token).toBe('string')
    expect(planned.confirmation.target).toBe('cpu')
    expect(planned.confirmation.planDigest).toBe(planned.plan.planDigest)

    for (const [payload, code] of [
      [{ method: 'vision.runtime.catalog', extra: true }, 'invalid_params'],
      [{ method: 'vision.runtime.status', extra: true }, 'invalid_params'],
      [{ method: 'vision.runtime.plan', target: 'cpu', package: 'evil' }, 'invalid_params'],
      [{ method: 'vision.runtime.plan', target: 'rocm' }, 'invalid_params'],
      [{ method: 'vision.runtime.unknown' }, 'not_found'],
    ] as const) {
      const err = rpcError(await handleRuntimeRpc(payload, OWNER, deps))
      expect(err.code).toBe(code)
    }
    expect(fs.existsSync(path.join(sharedRoot, 'vision'))).toBe(false)
  })

  it('requires fresh bound confirmation and narrow args before starting install, streams progress, and never writes active config', async () => {
    const sharedRoot = tempRoot()
    const profileHome = tempRoot()
    const calls: any[] = []
    let installCount = 0
    const deps: RuntimeRpcDeps = {
      sharedRoot,
      profileHome,
      platform: 'win32-x64',
      now: () => NOW,
      install: async (options) => {
        installCount += 1
        calls.push(options)
        options.onProgress?.({
          target: options.target,
          installationId: 'inst-' + installCount,
          stage: 'staging',
          status: 'running',
          message: 'staged',
          at: new Date(NOW).toISOString(),
        })
        options.onProgress?.({
          target: options.target,
          installationId: 'inst-' + installCount,
          stage: 'verified',
          status: 'verified',
          message: 'verified',
          at: new Date(NOW).toISOString(),
        })
        return fakeSuccess(options.plan, 'inst-' + installCount) as never
      },
    }
    const planned = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.plan', target: 'cpu' }, OWNER, deps),
    )
    const invalidPayloads: any[] = [
      { method: 'vision.runtime.install', target: 'cpu' },
      { method: 'vision.runtime.install', target: 'cpu', confirmation: 'bogus' },
      {
        method: 'vision.runtime.install',
        target: 'cpu',
        confirmation: planned.confirmation,
        package: 'evil',
      },
      {
        method: 'vision.runtime.install',
        target: 'cpu',
        confirmation: planned.confirmation,
        url: 'https://evil',
      },
      {
        method: 'vision.runtime.install',
        target: 'cpu',
        confirmation: planned.confirmation,
        path: '/tmp/x',
      },
      { method: 'vision.runtime.install', target: 'rocm', confirmation: planned.confirmation },
    ]
    for (const payload of invalidPayloads) {
      const res = await handleRuntimeRpc(payload, OWNER, deps)
      expect((res as any).ok).toBe(false)
    }
    expect(installCount).toBe(0)

    const started = rpcValue<any>(
      await handleRuntimeRpc(
        { method: 'vision.runtime.install', target: 'cpu', confirmation: planned.confirmation },
        OWNER,
        deps,
      ),
    )
    expect(started.target).toBe('cpu')
    expect(started.status).toBe('running')
    expect(typeof started.jobId).toBe('string')
    await waitFor(() => {
      // status polling should expose completion
      return true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(installCount).toBe(1)
    expect(calls[0].target).toBe('cpu')
    expect(calls[0].plan.planDigest).toBe(planned.plan.planDigest)
    expect(calls[0].signal).toBeInstanceOf(AbortSignal)
    expect(calls[0].sharedRoot).toBe(sharedRoot)

    const status = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.status', target: 'cpu' }, OWNER, deps),
    )
    expect(status.jobs.cpu.jobId).toBe(started.jobId)
    expect(status.jobs.cpu.status).toBe('verified')
    expect(status.jobs.cpu.stage).toBe('verified')
    expect(status.jobs.cpu.progress.map((item: any) => item.stage)).toEqual(['staging', 'verified'])
    expect(fs.existsSync(path.join(profileHome, 'vision', 'runtime.json'))).toBe(false)
    expect(fs.existsSync(path.join(profileHome, 'vision', 'runtime-install-state.json'))).toBe(
      false,
    )
  })

  it('makes cancel idempotent, aborts in-flight install, and retry requires confirmation and creates a new job', async () => {
    const sharedRoot = tempRoot()
    const calls: any[] = []
    const releases: (() => void)[] = []
    const deps: RuntimeRpcDeps = {
      sharedRoot,
      platform: 'win32-x64',
      now: () => NOW,
      install: async (options) => {
        const index = calls.length + 1
        calls.push(options)
        return await new Promise((resolve) => {
          const finishCancelled = () =>
            resolve({
              ok: false,
              code: 'vision_runtime_install_cancelled',
              stage: 'cancelled',
              message: 'cancelled',
              installationId: 'cancel-' + index,
              progress: [],
            } as never)
          if (options.signal?.aborted) return finishCancelled()
          options.signal?.addEventListener('abort', finishCancelled, { once: true })
          releases.push(() => {
            if (index === 1) {
              resolve({
                ok: false,
                code: 'vision_runtime_install_failed',
                stage: 'installing',
                message: 'pip failed',
                installationId: 'fail-1',
                progress: [],
              } as never)
            } else {
              resolve(fakeSuccess(options.plan, 'retry-' + index) as never)
            }
          })
        })
      },
    }
    const planned = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.plan', target: 'cpu' }, OWNER, deps),
    )
    const started = rpcValue<any>(
      await handleRuntimeRpc(
        { method: 'vision.runtime.install', target: 'cpu', confirmation: planned.confirmation },
        OWNER,
        deps,
      ),
    )
    expect(started.status).toBe('running')
    const cancelled = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.cancel', target: 'cpu' }, OWNER, deps),
    )
    expect(cancelled.target).toBe('cpu')
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.status).toBe('cancelled')
    expect(calls[0].signal.aborted).toBe(true)
    const second = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.cancel', target: 'cpu' }, OWNER, deps),
    )
    expect(second.cancelled).toBe(false)
    expect(second.status).toBe('cancelled')
    const unknownCancel = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.cancel', target: 'cuda' }, OWNER, deps),
    )
    expect(unknownCancel.cancelled).toBe(false)
    expect(
      rpcError(
        await handleRuntimeRpc(
          { method: 'vision.runtime.cancel', target: 'cpu', extra: 1 },
          OWNER,
          deps,
        ),
      ).code,
    ).toBe('invalid_params')

    // Retry requires a bound confirmation token.
    expect(
      rpcError(
        await handleRuntimeRpc({ method: 'vision.runtime.retry', target: 'cpu' }, OWNER, deps),
      ).code,
    ).toBe('invalid_params')
    expect(
      rpcError(
        await handleRuntimeRpc(
          { method: 'vision.runtime.retry', target: 'cpu', confirmation: 'bogus' },
          OWNER,
          deps,
        ),
      ).code,
    ).toBe('vision_runtime_confirm_invalid')
    const retried = rpcValue<any>(
      await handleRuntimeRpc(
        { method: 'vision.runtime.retry', target: 'cpu', confirmation: planned.confirmation },
        OWNER,
        deps,
      ),
    )
    expect(retried.jobId).not.toBe(started.jobId)
    expect(retried.status).toBe('running')
    await waitFor(() => calls.length === 2)
    releases[1]()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const status = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.status', target: 'cpu' }, OWNER, deps),
    )
    expect(status.jobs.cpu.jobId).toBe(retried.jobId)
    expect(status.jobs.cpu.status).toBe('verified')
    expect(status.jobs.cpu.installationId).toBe('retry-2')
  })

  it('rejects failed installs and allows retry only after a failed/cancelled attempt', async () => {
    const sharedRoot = tempRoot()
    let calls = 0
    const deps: RuntimeRpcDeps = {
      sharedRoot,
      platform: 'win32-x64',
      now: () => NOW,
      install: async () => {
        calls += 1
        return {
          ok: false,
          code: 'vision_runtime_install_failed',
          stage: 'installing',
          message: 'pip failed',
          installationId: 'fail-' + calls,
          progress: [],
        } as never
      },
    }
    const planned = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.plan', target: 'cpu' }, OWNER, deps),
    )
    const noPrevious = await handleRuntimeRpc(
      { method: 'vision.runtime.retry', target: 'cpu', confirmation: planned.confirmation },
      OWNER,
      deps,
    )
    expect((noPrevious as any).ok).toBe(false)
    expect(calls).toBe(0)
    await handleRuntimeRpc(
      { method: 'vision.runtime.install', target: 'cpu', confirmation: planned.confirmation },
      OWNER,
      deps,
    )
    await waitFor(() => calls === 1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const status = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.status', target: 'cpu' }, OWNER, deps),
    )
    expect(status.jobs.cpu.status).toBe('failed')
    expect(status.jobs.cpu.error.code).toBe('vision_runtime_install_failed')
    expect(JSON.stringify(status.jobs.cpu)).not.toMatch(/pip-secret|Authorization/)
  })

  it('removes only inactive managed targets and rejects active or extra-field remove requests', async () => {
    const sharedRoot = tempRoot()
    const dir = runtimeInstallDir(sharedRoot, 'cpu', 'cpu-1')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'marker.txt'), 'ok')
    const state = createEmptyRuntimeState(NOW - 1000)
    state.targets.cpu = {
      ready: {
        installationId: 'cpu-1',
        target: 'cpu',
        directory: dir,
        python: venvPythonPath(dir, process.platform),
        provider: 'CPUExecutionProvider',
        engine: 'onnxruntime',
        verifiedAt: new Date(NOW - 1000).toISOString(),
        supportLevel: 'verified',
        lockFile: 'cpu.json',
        lockSha256: 'a'.repeat(64),
      },
      installations: {
        'cpu-1': {
          installationId: 'cpu-1',
          target: 'cpu',
          directory: dir,
          status: 'verified',
          stage: 'verified',
          startedAt: new Date(NOW - 1000).toISOString(),
          finishedAt: new Date(NOW - 1000).toISOString(),
          lockFile: 'cpu.json',
          lockSha256: 'a'.repeat(64),
        },
      },
    }
    expect(writeRuntimeInstallState(sharedRoot, state).ok).toBe(true)
    let activeTargets: string[] = ['cpu']
    const deps: RuntimeRpcDeps = {
      sharedRoot,
      platform: 'win32-x64',
      now: () => NOW,
      activeTargets: () => activeTargets as never,
    }
    const active = await handleRuntimeRpc(
      { method: 'vision.runtime.remove', target: 'cpu' },
      OWNER,
      deps,
    )
    expect(rpcError(active).code).toBe('vision_runtime_active')
    expect(fs.existsSync(path.join(dir, 'marker.txt'))).toBe(true)

    expect(
      rpcError(
        await handleRuntimeRpc(
          { method: 'vision.runtime.remove', target: 'cpu', directory: '/tmp/x' },
          OWNER,
          deps,
        ),
      ).code,
    ).toBe('invalid_params')
    expect(
      rpcError(
        await handleRuntimeRpc({ method: 'vision.runtime.remove', target: 'custom' }, OWNER, deps),
      ).code,
    ).toBe('invalid_params')
    expect(fs.existsSync(path.join(dir, 'marker.txt'))).toBe(true)

    activeTargets = []
    const removed = rpcValue<any>(
      await handleRuntimeRpc({ method: 'vision.runtime.remove', target: 'cpu' }, OWNER, deps),
    )
    expect(removed.target).toBe('cpu')
    expect(removed.removedInstallationIds).toEqual(['cpu-1'])
    expect(fs.existsSync(dir)).toBe(false)
    const persisted = readRuntimeInstallState(sharedRoot)
    expect(persisted.ok).toBe(true)
    if (persisted.ok) expect(persisted.state.targets.cpu?.ready).toBeUndefined()
  })
})
