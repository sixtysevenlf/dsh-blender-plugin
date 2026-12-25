import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installManagedRuntime,
  issueRuntimeInstallConfirmation,
  planRuntimeInstall,
  removeManagedRuntime,
  runtimeInstallDir,
  runtimeInstallLogPath,
  type RuntimeInstallCommandRunner,
  type RuntimeInstallPlan,
  type RuntimeInstallTransactionOptions,
} from '../../../runtime/vision/runtime-installer.js'
import {
  createEmptyRuntimeState,
  readRuntimeInstallState,
  writeRuntimeInstallState,
  type RuntimeInstallState,
} from '../../../runtime/vision/runtime-state.js'
import { withSharedVisionLock } from '../../../runtime/vision/shared-lock.js'
import { venvPythonPath } from '../../../runtime/vision/python-detect.js'

const NOW = Date.parse('2026-12-25T01:00:00.000Z')
const temps: string[] = []

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-life-'))
  temps.push(dir)
  return dir
}

function planFor(target: 'cpu' | 'cuda' | 'directml', platform = 'win32-x64'): RuntimeInstallPlan {
  const result = planRuntimeInstall({ target }, { platform })
  if (!result.ok) throw new Error(result.message)
  return result.plan
}

function nodePlatformForPlan(plan: RuntimeInstallPlan): NodeJS.Platform {
  if (plan.platform.startsWith('win32-')) return 'win32'
  if (plan.platform.startsWith('darwin-')) return 'darwin'
  return 'linux'
}

function confirmationFor(plan: RuntimeInstallPlan) {
  const result = issueRuntimeInstallConfirmation(plan, { now: NOW, ttlMs: 60_000 })
  if (!result.ok) throw new Error(result.message)
  return result.confirmation
}

function makeDirWithMarker(dir: string, marker = 'ok'): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'marker.txt')
  fs.writeFileSync(file, marker, 'utf8')
  return file
}

function pointer(
  id: string,
  target: 'cpu' | 'directml',
  plan: RuntimeInstallPlan,
  verifiedAt: string,
) {
  const dir = runtimeInstallDir(ROOT_FOR_STATE, target, id)
  return {
    installationId: id,
    target,
    directory: dir,
    python: venvPythonPath(dir, nodePlatformForPlan(plan)),
    provider: target === 'cpu' ? 'CPUExecutionProvider' : 'DmlExecutionProvider',
    engine: 'onnxruntime',
    verifiedAt,
    supportLevel: target === 'cpu' ? ('verified' as const) : ('candidate' as const),
    lockFile: plan.lock.file,
    lockSha256: plan.lock.sha256,
  }
}

let ROOT_FOR_STATE = ''

function recordFor(
  id: string,
  target: 'cpu' | 'directml',
  plan: RuntimeInstallPlan,
  status: 'verified' | 'staged',
) {
  const dir = runtimeInstallDir(ROOT_FOR_STATE, target, id)
  return {
    installationId: id,
    target,
    directory: dir,
    status,
    stage: status === 'verified' ? 'verified' : 'installing',
    startedAt: new Date(NOW - 20_000).toISOString(),
    finishedAt: status === 'verified' ? new Date(NOW - 10_000).toISOString() : null,
    lockFile: plan.lock.file,
    lockSha256: plan.lock.sha256,
  }
}

function stateWithReady(sharedRoot: string, target: 'cpu' | 'directml' = 'cpu') {
  ROOT_FOR_STATE = sharedRoot
  const plan = planFor(target)
  const id = target + '-ready-1'
  const dir = runtimeInstallDir(sharedRoot, target, id)
  makeDirWithMarker(dir, 'verified')
  const p = pointer(id, target, plan, new Date(NOW - 10_000).toISOString())
  const state = createEmptyRuntimeState(NOW - 10_000)
  state.targets[target] = {
    ready: p,
    installations: {
      [id]: recordFor(id, target, plan, 'verified'),
    },
  }
  expect(writeRuntimeInstallState(sharedRoot, state).ok).toBe(true)
  return { plan, id, dir, pointer: p, state }
}

function readState(sharedRoot: string): RuntimeInstallState {
  const read = readRuntimeInstallState(sharedRoot)
  if (!read.ok) throw new Error(read.message)
  return read.state
}

function verifySuccess() {
  return {
    ok: true as const,
    target: 'cpu' as const,
    provider: 'CPUExecutionProvider',
    actualProviders: ['CPUExecutionProvider'],
    availableProviders: ['CPUExecutionProvider'],
    ortVersion: '1.30.0',
    opencvVersion: '5.1.0.95',
    cv2Version: '5.1.0',
    numpyVersion: '2.4.6',
    outputs: [1.5, 1],
    finite: true as const,
    modelSha256: 'a'.repeat(64),
    modelBytes: 145,
    strictFallbackDisabled: true,
    limitations: [],
    durationMs: 3,
    verification: {
      scope: 'runtime-smoke' as const,
      level: 'verified' as const,
      target: 'cpu' as const,
      provider: 'CPUExecutionProvider',
      expectedProvider: 'CPUExecutionProvider',
      actualProviders: ['CPUExecutionProvider'],
      availableProviders: ['CPUExecutionProvider'],
      ortVersion: '1.30.0',
      opencvVersion: '5.1.0.95',
      cv2Version: '5.1.0',
      numpyVersion: '2.4.6',
      modelSha256: 'a'.repeat(64),
      modelBytes: 145,
      strictFallbackDisabled: true,
      limitations: [],
      verified: true as const,
    },
  }
}

function makeRunner(
  handler?: (call: {
    args: string[]
  }) => Promise<{ code: number | null; stdout: string; stderr: string }>,
  platform: NodeJS.Platform = 'win32',
): {
  run: RuntimeInstallCommandRunner
} {
  const run: RuntimeInstallCommandRunner = async (command, args) => {
    if (handler) {
      const result = await handler({ args })
      if (result.code !== 0) return result
    }
    if (args.includes('venv')) {
      const dir = args[args.length - 1]
      const python = venvPythonPath(dir, platform)
      fs.mkdirSync(path.dirname(python), { recursive: true })
      fs.writeFileSync(python, 'fake', 'utf8')
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { run }
}

function optionsFor(
  sharedRoot: string,
  plan: RuntimeInstallPlan,
  overrides: Partial<RuntimeInstallTransactionOptions> & {
    run: RuntimeInstallCommandRunner
    verify: RuntimeInstallTransactionOptions['verify']
  },
): RuntimeInstallTransactionOptions {
  return {
    sharedRoot,
    target: plan.target,
    platform: plan.platform,
    plan,
    confirmation: confirmationFor(plan),
    basePython: nodePlatformForPlan(plan) === 'win32' ? 'C:\\fake\\python.exe' : '/fake/python',
    now: () => NOW,
    ...overrides,
  }
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('managed runtime install lifecycle (task 5.11)', () => {
  it('preserves old verified pointer on failed/cancelled upgrade and keeps old id auditable after successful switch', async () => {
    const sharedRoot = tempRoot()
    const old = stateWithReady(sharedRoot, 'cpu')
    const plan = old.plan

    const failedRun = makeRunner(async (call) => {
      if (call.args.includes('pip'))
        return { code: 1, stdout: '', stderr: 'ERROR: network unavailable' }
      return { code: 0, stdout: '', stderr: '' }
    })
    const ids = ['upgrade-failed-1', 'upgrade-cancelled-2', 'upgrade-success-3']
    const failed = await installManagedRuntime(
      optionsFor(sharedRoot, plan, {
        run: failedRun.run,
        verify: (async () => verifySuccess() as never) as never,
        generateInstallationId: () => ids.shift() ?? 'unexpected',
      }),
    )
    expect(failed.ok).toBe(false)
    const afterFailure = readState(sharedRoot).targets.cpu
    expect(afterFailure?.ready?.installationId).toBe(old.id)
    expect(afterFailure?.installations?.[old.id]?.status).toBe('verified')
    expect(fs.existsSync(path.join(old.dir, 'marker.txt'))).toBe(true)

    const controller = new AbortController()
    let releaseCancel!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseCancel = resolve
    })
    let pipStarted!: () => void
    const pipStartedPromise = new Promise<void>((resolve) => {
      pipStarted = resolve
    })
    const cancelRun = makeRunner(async (call) => {
      if (call.args.includes('pip')) {
        pipStarted()
        await gate
      }
      return { code: 0, stdout: '', stderr: '' }
    })
    const cancelledRun = installManagedRuntime(
      optionsFor(sharedRoot, plan, {
        run: cancelRun.run,
        verify: (async () => verifySuccess() as never) as never,
        signal: controller.signal,
        generateInstallationId: () => ids.shift() ?? 'unexpected',
      }),
    )
    await pipStartedPromise
    controller.abort()
    releaseCancel()
    const cancelled = await cancelledRun
    expect(cancelled.ok).toBe(false)
    if (!cancelled.ok) expect(cancelled.code).toBe('vision_runtime_install_cancelled')
    const afterCancel = readState(sharedRoot).targets.cpu
    expect(afterCancel?.ready?.installationId).toBe(old.id)
    expect(afterCancel?.ready?.directory).toBe(old.dir)
    expect(afterCancel?.installations?.['upgrade-cancelled-2']?.status).toBe('cancelled')
    expect(fs.existsSync(path.join(old.dir, 'marker.txt'))).toBe(true)

    const successRun = makeRunner()
    const succeeded = await installManagedRuntime(
      optionsFor(sharedRoot, plan, {
        run: successRun.run,
        verify: (async () => verifySuccess() as never) as never,
        generateInstallationId: () => ids.shift() ?? 'unexpected',
      }),
    )
    expect(succeeded.ok).toBe(true)
    if (!succeeded.ok) return
    const afterSuccess = readState(sharedRoot).targets.cpu
    expect(afterSuccess?.ready?.installationId).toBe('upgrade-success-3')
    expect(afterSuccess?.history?.some((item) => item.installationId === old.id)).toBe(true)
    const oldPointer = afterSuccess?.history?.find((item) => item.installationId === old.id)
    expect(oldPointer?.directory).toBe(old.dir)
    expect(oldPointer?.provider).toBe('CPUExecutionProvider')
    expect(afterSuccess?.installations?.[old.id]?.status).toBe('verified')
    expect(fs.existsSync(path.join(old.dir, 'marker.txt'))).toBe(true)
    expect(fs.existsSync(runtimeInstallDir(sharedRoot, 'cpu', 'upgrade-success-3'))).toBe(true)
  })

  it('rejects removal of active, in-flight, busy-locked or unsafe targets without touching files', async () => {
    const sharedRoot = tempRoot()
    const old = stateWithReady(sharedRoot, 'cpu')
    const defaultVenv = path.join(sharedRoot, 'vision', 'venv')
    const defaultMarker = makeDirWithMarker(defaultVenv, 'default-opencv')
    const customDir = tempRoot()
    const customMarker = makeDirWithMarker(customDir, 'custom-user-venv')

    const active = await removeManagedRuntime({
      sharedRoot,
      target: 'cpu',
      activeTargets: ['cpu'],
      now: () => NOW,
    })
    expect(active.ok).toBe(false)
    if (!active.ok) expect(active.code).toBe('vision_runtime_active')
    expect(readState(sharedRoot).targets.cpu?.ready?.installationId).toBe(old.id)
    expect(fs.existsSync(path.join(old.dir, 'marker.txt'))).toBe(true)

    const inFlight = await removeManagedRuntime({
      sharedRoot,
      target: 'cpu',
      inFlightInstallations: ['cpu-ready-staged'],
      now: () => NOW,
    })
    expect(inFlight.ok).toBe(false)
    if (!inFlight.ok) expect(inFlight.code).toBe('vision_runtime_in_progress')

    const state = readState(sharedRoot)
    state.targets.cpu!.installations = {
      ...state.targets.cpu!.installations,
      'cpu-staged-2': recordFor('cpu-staged-2', 'cpu', old.plan, 'staged'),
    }
    expect(writeRuntimeInstallState(sharedRoot, state).ok).toBe(true)
    const staged = await removeManagedRuntime({ sharedRoot, target: 'cpu', now: () => NOW })
    expect(staged.ok).toBe(false)
    if (!staged.ok) expect(staged.code).toBe('vision_runtime_in_progress')

    const busyResult = await withSharedVisionLock(
      sharedRoot,
      async () =>
        await removeManagedRuntime({
          sharedRoot,
          target: 'cpu',
          installationId: old.id,
          activeTargets: [],
          lockTimeoutMs: 40,
          now: () => NOW,
        }),
      { timeoutMs: 1000 },
    )
    expect(busyResult.ok).toBe(false)
    if (!busyResult.ok) expect(busyResult.code).toBe('vision_install_busy')

    const extraField = await removeManagedRuntime({
      sharedRoot,
      target: 'cpu',
      directory: customDir,
    } as never)
    expect(extraField.ok).toBe(false)
    const customTarget = await removeManagedRuntime({
      sharedRoot,
      target: 'custom',
    } as never)
    expect(customTarget.ok).toBe(false)

    const tampered = readState(sharedRoot)
    tampered.targets.cpu!.ready = {
      ...tampered.targets.cpu!.ready!,
      directory: defaultVenv,
      python: path.join(defaultVenv, 'python.exe'),
    }
    expect(writeRuntimeInstallState(sharedRoot, tampered).ok).toBe(true)
    const unsafe = await removeManagedRuntime({
      sharedRoot,
      target: 'cpu',
      activeTargets: [],
      now: () => NOW,
    })
    expect(unsafe.ok).toBe(false)
    expect(fs.existsSync(defaultMarker)).toBe(true)
    expect(fs.existsSync(customMarker)).toBe(true)
    expect(fs.existsSync(path.join(old.dir, 'marker.txt'))).toBe(true)
  })

  it('removes only inactive managed target version dirs and updates state without touching other targets or default/custom dirs', async () => {
    const sharedRoot = tempRoot()
    const cpu = stateWithReady(sharedRoot, 'cpu')
    const cpuOldDir = runtimeInstallDir(sharedRoot, 'cpu', 'cpu-old-0')
    makeDirWithMarker(cpuOldDir, 'old')
    const cpuOldPointer = { ...cpu.pointer, installationId: 'cpu-old-0', directory: cpuOldDir }
    const state = readState(sharedRoot)
    state.targets.cpu!.history = [cpuOldPointer]
    state.targets.cpu!.installations!['cpu-old-0'] = recordFor(
      'cpu-old-0',
      'cpu',
      cpu.plan,
      'verified',
    )
    const dmlPlan = planFor('directml')
    const dmlId = 'directml-ready-1'
    const dmlDir = runtimeInstallDir(sharedRoot, 'directml', dmlId)
    makeDirWithMarker(dmlDir, 'dml')
    const dmlPointer = {
      ...pointer(dmlId, 'directml', dmlPlan, new Date(NOW - 10_000).toISOString()),
      directory: dmlDir,
      python: venvPythonPath(dmlDir, nodePlatformForPlan(dmlPlan)),
    }
    state.targets.directml = {
      ready: dmlPointer,
      installations: { [dmlId]: recordFor(dmlId, 'directml', dmlPlan, 'verified') },
    }
    expect(writeRuntimeInstallState(sharedRoot, state).ok).toBe(true)
    const defaultVenv = path.join(sharedRoot, 'vision', 'venv')
    const defaultMarker = makeDirWithMarker(defaultVenv, 'opencv')
    const customDir = tempRoot()
    const customMarker = makeDirWithMarker(customDir, 'custom')

    const removed = await removeManagedRuntime({
      sharedRoot,
      target: 'cpu',
      activeTargets: [],
      now: () => NOW,
    })
    expect(removed.ok).toBe(true)
    if (removed.ok) {
      expect(removed.target).toBe('cpu')
      expect(removed.removedInstallationIds.sort()).toEqual(['cpu-old-0', 'cpu-ready-1'])
      expect(removed.removedDirectories.sort()).toEqual([cpuOldDir, cpu.dir].sort())
    }
    expect(fs.existsSync(cpu.dir)).toBe(false)
    expect(fs.existsSync(cpuOldDir)).toBe(false)
    expect(fs.existsSync(path.join(dmlDir, 'marker.txt'))).toBe(true)
    expect(fs.existsSync(defaultMarker)).toBe(true)
    expect(fs.existsSync(customMarker)).toBe(true)
    const after = readState(sharedRoot)
    expect(after.targets.cpu?.ready).toBeUndefined()
    expect(after.targets.cpu?.history ?? []).toEqual([])
    expect(after.targets.cpu?.installations?.[cpu.id]?.status).toBe('removed')
    expect(after.targets.cpu?.installations?.['cpu-old-0']?.status).toBe('removed')
    expect(after.targets.cpu?.installations?.[cpu.id]?.removedAt).toBe(new Date(NOW).toISOString())
    expect(after.targets.directml?.ready?.installationId).toBe(dmlId)
    expect(fs.existsSync(path.join(dmlDir, 'marker.txt'))).toBe(true)
    expect(fs.existsSync(runtimeInstallLogPath(sharedRoot))).toBe(true)
    expect(fs.readFileSync(runtimeInstallLogPath(sharedRoot), 'utf8')).toContain('removed')
  })

  it('removes a single inactive installation without disturbing another referenced version and reports missing ids', async () => {
    const sharedRoot = tempRoot()
    const cpu = stateWithReady(sharedRoot, 'cpu')
    const oldId = 'cpu-old-0'
    const oldDir = runtimeInstallDir(sharedRoot, 'cpu', oldId)
    makeDirWithMarker(oldDir, 'old')
    const state = readState(sharedRoot)
    state.targets.cpu!.history = [{ ...cpu.pointer, installationId: oldId, directory: oldDir }]
    state.targets.cpu!.installations![oldId] = recordFor(oldId, 'cpu', cpu.plan, 'verified')
    expect(writeRuntimeInstallState(sharedRoot, state).ok).toBe(true)

    const removedOld = await removeManagedRuntime({
      sharedRoot,
      target: 'cpu',
      installationId: oldId,
      activeTargets: [],
      now: () => NOW,
    })
    expect(removedOld.ok).toBe(true)
    if (removedOld.ok) expect(removedOld.removedInstallationIds).toEqual([oldId])
    expect(fs.existsSync(oldDir)).toBe(false)
    expect(fs.existsSync(path.join(cpu.dir, 'marker.txt'))).toBe(true)
    const afterOld = readState(sharedRoot)
    expect(afterOld.targets.cpu?.ready?.installationId).toBe(cpu.id)
    expect(afterOld.targets.cpu?.history ?? []).toEqual([])
    expect(afterOld.targets.cpu?.installations?.[oldId]?.status).toBe('removed')

    const missing = await removeManagedRuntime({
      sharedRoot,
      target: 'cpu',
      installationId: 'does-not-exist',
      activeTargets: [],
      now: () => NOW,
    })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.code).toBe('vision_runtime_remove_not_found')
    expect(fs.existsSync(path.join(cpu.dir, 'marker.txt'))).toBe(true)
  })
})
