import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// This suite tests install transactions, not the OS process-start probe. Keep
// lock identity deterministic so cold PowerShell/WMI startup on Windows CI
// cannot race the production probe's five-second timeout.
const LOCK_PROCESS_STARTED_AT = vi.hoisted(() => 1_700_000_000_000)

vi.mock('../../../runtime/capabilities/process-supervisor.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../runtime/capabilities/process-supervisor.js')>()
  return { ...actual, readProcessStartedAt: () => LOCK_PROCESS_STARTED_AT }
})

import {
  issueRuntimeInstallConfirmation,
  planRuntimeInstall,
  type RuntimeInstallPlan,
} from '../../../runtime/vision/runtime-installer.js'
import {
  createEmptyRuntimeState,
  readRuntimeInstallState,
  writeRuntimeInstallState,
} from '../../../runtime/vision/runtime-state.js'
import {
  installManagedRuntime,
  runtimeInstallDir,
  runtimeInstallEnv,
  runtimeInstallLogPath,
  redactRuntimeInstallText,
  type RuntimeInstallCommandOptions,
  type RuntimeInstallCommandResult,
  type RuntimeInstallCommandRunner,
  type RuntimeInstallTransactionOptions,
} from '../../../runtime/vision/runtime-installer.js'
import { sharedLockPath } from '../../../runtime/vision/shared-lock.js'
import { venvPythonPath } from '../../../runtime/vision/python-detect.js'

const NOW = Date.parse('2026-12-25T00:00:00.000Z')
const temps: string[] = []

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-tx-'))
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

function confirmFor(plan: RuntimeInstallPlan, now = NOW) {
  const result = issueRuntimeInstallConfirmation(plan, { now, ttlMs: 60_000 })
  if (!result.ok) throw new Error(result.message)
  return result.confirmation
}

function okStub(): RuntimeInstallCommandResult {
  return { code: 0, stdout: '', stderr: '' }
}

function verifySuccess(provider: string, overrides: Record<string, unknown> = {}) {
  const defaultOrtVersion = provider === 'DmlExecutionProvider' ? '1.24.4' : '1.30.0'
  const ortVersion = 'ortVersion' in overrides ? overrides.ortVersion : defaultOrtVersion
  const opencvVersion = 'opencvVersion' in overrides ? overrides.opencvVersion : '5.1.0.95'
  const cv2Version = 'cv2Version' in overrides ? overrides.cv2Version : '5.1.0'
  const numpyVersion = 'numpyVersion' in overrides ? overrides.numpyVersion : '2.4.6'
  const verificationOverrides =
    overrides.verification && typeof overrides.verification === 'object'
      ? (overrides.verification as Record<string, unknown>)
      : {}
  return {
    ok: true as const,
    target: 'cpu' as const,
    provider,
    actualProviders: [provider],
    availableProviders: [provider, 'CPUExecutionProvider'],
    ortVersion,
    opencvVersion,
    cv2Version,
    numpyVersion,
    outputs: [1.5, 1],
    finite: true as const,
    modelSha256: 'a'.repeat(64),
    modelBytes: 145,
    strictFallbackDisabled: true,
    limitations: [],
    durationMs: 7,
    ...overrides,
    verification: {
      scope: 'runtime-smoke' as const,
      level: 'verified' as const,
      target: 'cpu' as const,
      provider,
      expectedProvider: provider,
      actualProviders: [provider],
      availableProviders: [provider, 'CPUExecutionProvider'],
      ortVersion,
      opencvVersion,
      cv2Version,
      numpyVersion,
      modelSha256: 'a'.repeat(64),
      modelBytes: 145,
      strictFallbackDisabled: true,
      limitations: [],
      verified: true as const,
      ...verificationOverrides,
    },
  }
}

function writeFakeVenv(installDir: string, platform: NodeJS.Platform = 'win32'): string {
  const python = venvPythonPath(installDir, platform)
  fs.mkdirSync(path.dirname(python), { recursive: true })
  fs.writeFileSync(python, 'fake-python', 'utf8')
  return python
}

interface Call {
  command: string
  args: string[]
  options: RuntimeInstallCommandOptions
}

function makeRunner(
  handler?: (
    call: Call,
    base: RuntimeInstallCommandRunner,
  ) => Promise<RuntimeInstallCommandResult> | RuntimeInstallCommandResult,
  platform: NodeJS.Platform = 'win32',
): { calls: Call[]; run: RuntimeInstallCommandRunner } {
  const calls: Call[] = []
  const base: RuntimeInstallCommandRunner = async (command, args, _options) => {
    if (args.includes('venv')) {
      const dir = args[args.length - 1]
      writeFakeVenv(dir, platform)
      return okStub()
    }
    return okStub()
  }
  const run: RuntimeInstallCommandRunner = async (command, args, options) => {
    const call: Call = { command, args: [...args], options }
    calls.push(call)
    if (handler) return await handler(call, base)
    return await base(command, args, options)
  }
  return { calls, run }
}

function transaction(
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
    confirmation: confirmFor(plan),
    basePython: nodePlatformForPlan(plan) === 'win32' ? 'C:\\fake\\python.exe' : '/fake/python',
    now: () => NOW,
    ...overrides,
  }
}

function stateAt(sharedRoot: string) {
  const read = readRuntimeInstallState(sharedRoot)
  if (!read.ok) throw new Error(read.message)
  return read.state
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('managed runtime install transaction (task 5.9)', () => {
  it('runs fixed-version hashed pip, verifies before publishing, and leaves profile config untouched', async () => {
    const sharedRoot = tempRoot()
    const profileRoot = tempRoot()
    const profileRuntimeFile = path.join(profileRoot, 'vision', 'runtime.json')
    fs.mkdirSync(path.dirname(profileRuntimeFile), { recursive: true })
    fs.writeFileSync(profileRuntimeFile, '{"revision":7,"active":"opencv"}\n', 'utf8')
    const plan = planFor('cpu')
    const { calls, run } = makeRunner()
    let requirementsAtPip = ''
    let stateDuringVerify: ReturnType<typeof readRuntimeInstallState> | null = null
    let verifiedArgs: Record<string, unknown> | null = null
    const verify = async (args: Record<string, unknown>) => {
      verifiedArgs = args
      stateDuringVerify = readRuntimeInstallState(sharedRoot)
      return verifySuccess(plan.provider) as never
    }
    const result = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: async (command, args, options) => {
          if (args.includes('pip')) {
            const reqIndex = args.indexOf('-r')
            requirementsAtPip = fs.readFileSync(args[reqIndex + 1], 'utf8')
          }
          return await run(command, args, options)
        },
        verify: verify as never,
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const installationId = result.installationId
    const directory = runtimeInstallDir(sharedRoot, 'cpu', installationId)
    const python = venvPythonPath(directory, nodePlatformForPlan(plan))
    expect(result.directory).toBe(directory)
    expect(result.python).toBe(python)
    expect(result.provider).toBe('CPUExecutionProvider')
    expect(fs.existsSync(python)).toBe(true)
    expect(verifiedArgs).toMatchObject({
      target: 'cpu',
      python,
      expectedProvider: 'CPUExecutionProvider',
    })
    const during = stateDuringVerify as ReturnType<typeof readRuntimeInstallState> | null
    expect(during?.ok).toBe(true)
    if (during?.ok) {
      const entry = during.state.targets.cpu
      expect(entry?.ready).toBeUndefined()
      expect(entry?.installations?.[installationId]?.status).toBe('staged')
    }
    expect(fs.readFileSync(profileRuntimeFile, 'utf8')).toBe('{"revision":7,"active":"opencv"}\n')
    expect(fs.existsSync(path.join(profileRoot, 'vision', 'runtime-install-state.json'))).toBe(
      false,
    )

    const venvCall = calls.find((call) => call.args.includes('venv'))
    expect(venvCall).toBeTruthy()
    expect(venvCall?.args.slice(0, 2)).toEqual(['-m', 'venv'])
    const pipCall = calls.find((call) => call.args.includes('pip'))
    expect(pipCall).toBeTruthy()
    expect(pipCall?.args).toContain('--only-binary=:all:')
    expect(pipCall?.args).toContain('--require-hashes')
    expect(pipCall?.args).toContain('--isolated')
    expect(pipCall?.args).toContain('--index-url')
    expect(pipCall?.args[pipCall.args.indexOf('--index-url') + 1]).toBe('https://pypi.org/simple')
    expect(pipCall?.args).not.toContain('--trusted-host')
    for (const pkg of plan.packages) {
      const expectedReq = pkg.direct ? pkg.requirement : pkg.name + '==' + pkg.version
      const line = requirementsAtPip
        .split('\n')
        .find((entry) => entry.startsWith(expectedReq + ' '))
      expect(line, 'requirements missing ' + pkg.name).toBeTruthy()
      for (const wheel of pkg.wheels) {
        expect(requirementsAtPip).toContain('--hash=sha256:' + wheel.sha256)
      }
    }
    expect(requirementsAtPip).toMatch(/^opencv-python-headless==5\.1\.0\.95 --hash=sha256:/m)
    expect(requirementsAtPip).toMatch(/^numpy==2\.4\.6 --hash=sha256:/m)
    expect(requirementsAtPip).toMatch(/^onnxruntime==1\.30\.0 --hash=sha256:/m)
    expect(requirementsAtPip).not.toContain('5.0.0.93')
    expect(requirementsAtPip).not.toMatch(/https?:\/\//)
    expect(requirementsAtPip).not.toContain('--trusted-host')

    const persisted = stateAt(sharedRoot)
    const entry = persisted.targets.cpu
    expect(entry?.ready?.installationId).toBe(installationId)
    expect(entry?.ready?.target).toBe('cpu')
    expect(entry?.ready?.provider).toBe('CPUExecutionProvider')
    expect(entry?.ready?.engine).toBe('onnxruntime')
    expect(entry?.ready?.directory).toBe(directory)
    expect(entry?.ready?.python).toBe(python)
    expect(entry?.ready?.lockFile).toBe(plan.lock.file)
    expect(entry?.ready?.lockSha256).toBe(plan.lock.sha256)
    expect(entry?.ready?.opencvVersion).toBe('5.1.0.95')
    expect(entry?.ready?.numpyVersion).toBe('2.4.6')
    expect(entry?.ready?.ortVersion).toBe('1.30.0')
    expect(entry?.ready?.packages).toMatchObject({
      onnxruntime: '1.30.0',
      'opencv-python-headless': '5.1.0.95',
      numpy: '2.4.6',
    })
    expect(entry?.ready?.verification).toMatchObject({
      opencvVersion: '5.1.0.95',
      numpyVersion: '2.4.6',
      ortVersion: '1.30.0',
      scope: 'runtime-smoke',
      verified: true,
    })
    expect(entry?.installations?.[installationId]).toMatchObject({
      opencvVersion: '5.1.0.95',
      numpyVersion: '2.4.6',
      ortVersion: '1.30.0',
    })
    expect(entry?.installations?.[installationId]?.status).toBe('verified')
    expect(entry?.installations?.[installationId]?.finishedAt).toBe(new Date(NOW).toISOString())
    expect(fs.existsSync(sharedLockPath(sharedRoot))).toBe(false)
    expect(
      fs
        .readdirSync(path.dirname(runtimeInstallLogPath(sharedRoot)))
        .some((name) => name.includes('.tmp')),
    ).toBe(false)
    const log = fs.readFileSync(runtimeInstallLogPath(sharedRoot), 'utf8')
    expect(log).toContain(installationId)
    expect(log).toContain('verified')
    expect(result.logPath).toBe(runtimeInstallLogPath(sharedRoot))
    expect(result.progress.map((item) => item.stage)).toEqual(
      expect.arrayContaining(['staging', 'creating_venv', 'installing', 'verifying', 'verified']),
    )
  })

  it('reuses the existing shared install.lock: busy while held, waits after release, and keeps state consistent', async () => {
    const sharedRoot = tempRoot()
    const plan = planFor('cpu')
    let releasePip!: () => void
    const pipGate = new Promise<void>((resolve) => {
      releasePip = resolve
    })
    let firstPipStarted!: () => void
    const firstPipStartedPromise = new Promise<void>((resolve) => {
      firstPipStarted = resolve
    })
    const first = makeRunner(async (call) => {
      if (call.args.includes('pip')) {
        firstPipStarted()
        await pipGate
      }
      if (call.args.includes('venv')) writeFakeVenv(call.args[call.args.length - 1])
      return okStub()
    })
    const firstRun = installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: first.run,
        verify: (async () => verifySuccess('CPUExecutionProvider') as never) as never,
      }),
    )
    await firstPipStartedPromise
    expect(fs.existsSync(sharedLockPath(sharedRoot))).toBe(true)
    expect(JSON.parse(fs.readFileSync(sharedLockPath(sharedRoot), 'utf8'))).toMatchObject({
      pid: process.pid,
      processStartedAt: LOCK_PROCESS_STARTED_AT,
    })

    const busy = makeRunner()
    const busyResult = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: busy.run,
        verify: (async () => verifySuccess('CPUExecutionProvider') as never) as never,
        lockTimeoutMs: 40,
      }),
    )
    expect(busyResult.ok).toBe(false)
    if (!busyResult.ok) expect(busyResult.code).toBe('vision_install_busy')
    expect(busy.calls.length).toBe(0)

    const waiting = makeRunner()
    const waitingRun = installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: waiting.run,
        verify: (async () => verifySuccess('CPUExecutionProvider') as never) as never,
        lockTimeoutMs: 5000,
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(waiting.calls.length).toBe(0)
    releasePip()
    const [firstResult, waitingResult] = await Promise.all([firstRun, waitingRun])
    expect(firstResult.ok).toBe(true)
    expect(waitingResult.ok).toBe(true)
    if (!firstResult.ok || !waitingResult.ok) return
    expect(waitingResult.installationId).not.toBe(firstResult.installationId)
    expect(first.calls.some((call) => call.args.includes('pip'))).toBe(true)
    expect(waiting.calls.some((call) => call.args.includes('pip'))).toBe(true)
    const state = stateAt(sharedRoot)
    expect(state.targets.cpu?.ready?.installationId).toBe(waitingResult.installationId)
    expect(
      state.targets.cpu?.history?.some(
        (item) => item.installationId === firstResult.installationId,
      ),
    ).toBe(true)
    expect(fs.existsSync(runtimeInstallDir(sharedRoot, 'cpu', firstResult.installationId))).toBe(
      true,
    )
    expect(fs.existsSync(sharedLockPath(sharedRoot))).toBe(false)
  })

  it('rejects invalid, expired or mismatched confirmations without spawning or filesystem side effects', async () => {
    const sharedRoot = tempRoot()
    const plan = planFor('cpu')
    const confirmation = confirmFor(plan)
    const { calls, run } = makeRunner()
    const verify = async () => verifySuccess('CPUExecutionProvider') as never
    const tampered = { ...confirmation, token: confirmation.token.slice(0, -2) + 'xx' }
    const invalid = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run,
        verify: verify as never,
        confirmation: tampered,
      }),
    )
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.code).toBe('vision_runtime_confirm_invalid')
    const expired = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run,
        verify: verify as never,
        confirmation: confirmFor(plan, NOW - 120_000),
      }),
    )
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.code).toBe('vision_runtime_confirm_expired')
    const mismatched = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run,
        verify: verify as never,
        plan,
        target: 'directml',
      }),
    )
    expect(mismatched.ok).toBe(false)
    if (!mismatched.ok)
      expect(['vision_runtime_plan_invalid', 'vision_runtime_confirm_invalid']).toContain(
        mismatched.code,
      )
    const unsupported = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run,
        verify: verify as never,
        target: 'directml',
        platform: 'linux-x64',
        plan: undefined as never,
      }),
    )
    expect(unsupported.ok).toBe(false)
    expect(calls.length).toBe(0)
    expect(fs.existsSync(path.join(sharedRoot, 'vision'))).toBe(false)
  })

  it('treats pip hash/missing-wheel failures as failed transaction, preserves old verified, cleans staging and retries with a new id', async () => {
    const sharedRoot = tempRoot()
    const plan = planFor('cpu')
    const oldDir = runtimeInstallDir(sharedRoot, 'cpu', 'old-verified-1')
    fs.mkdirSync(oldDir, { recursive: true })
    fs.writeFileSync(path.join(oldDir, 'marker.txt'), 'old-ok', 'utf8')
    const oldPointer = {
      installationId: 'old-verified-1',
      target: 'cpu' as const,
      directory: oldDir,
      python: path.join(oldDir, 'python.exe'),
      provider: 'CPUExecutionProvider',
      engine: 'onnxruntime',
      verifiedAt: new Date(NOW - 10_000).toISOString(),
      supportLevel: 'verified' as const,
      lockFile: plan.lock.file,
      lockSha256: plan.lock.sha256,
    }
    const initial = createEmptyRuntimeState(NOW - 10_000)
    initial.targets.cpu = {
      ready: oldPointer,
      installations: {
        'old-verified-1': {
          installationId: 'old-verified-1',
          target: 'cpu',
          directory: oldDir,
          status: 'verified',
          stage: 'verified',
          startedAt: oldPointer.verifiedAt,
          finishedAt: oldPointer.verifiedAt,
          lockFile: plan.lock.file,
          lockSha256: plan.lock.sha256,
        },
      },
    }
    expect(writeRuntimeInstallState(sharedRoot, initial).ok).toBe(true)

    const ids = ['new-failed-1', 'new-ok-2']
    const failedRunner = makeRunner(async (call) => {
      if (call.args.includes('venv')) {
        writeFakeVenv(call.args[call.args.length - 1])
        return okStub()
      }
      if (call.args.includes('pip')) {
        return {
          code: 1,
          stdout:
            'Looking in indexes: https://pypi.org/simple\nAuthorization: Bearer pip-secret-token',
          stderr:
            'ERROR: Hash mismatch for onnxruntime-1.30.0-cp311-cp311-win_amd64.whl\n' +
            'ERROR: Could not find a version that satisfies the requirement missing-wheel\n' +
            'TOKEN=super-secret-value',
        }
      }
      return okStub()
    })
    let verifyCalls = 0
    const failed = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: failedRunner.run,
        verify: (async () => {
          verifyCalls += 1
          return verifySuccess('CPUExecutionProvider') as never
        }) as never,
        env: {
          ...process.env,
          DSH_TOKEN: 'super-secret-value',
          OPENAI_API_KEY: 'api-key-XYZ',
          PIP_INDEX_URL: 'https://evil.example/simple',
        },
        generateInstallationId: () => ids.shift() ?? 'unexpected',
      }),
    )
    expect(failed.ok).toBe(false)
    if (!failed.ok) {
      expect(failed.code).toBe('vision_runtime_install_failed')
      expect(failed.message).not.toContain('super-secret-value')
      expect(failed.message).not.toContain('pip-secret-token')
      expect(failed.installationId).toBe('new-failed-1')
    }
    expect(verifyCalls).toBe(0)
    expect(fs.existsSync(runtimeInstallDir(sharedRoot, 'cpu', 'new-failed-1'))).toBe(false)
    expect(fs.existsSync(path.join(oldDir, 'marker.txt'))).toBe(true)
    const afterFailure = stateAt(sharedRoot).targets.cpu
    expect(afterFailure?.ready?.installationId).toBe('old-verified-1')
    expect(afterFailure?.history ?? []).toEqual([])
    expect(afterFailure?.installations?.['new-failed-1']?.status).toBe('failed')
    expect(afterFailure?.installations?.['new-failed-1']?.error?.message).not.toContain(
      'super-secret-value',
    )
    const logAfterFailure = fs.readFileSync(runtimeInstallLogPath(sharedRoot), 'utf8')
    expect(logAfterFailure).not.toContain('super-secret-value')
    expect(logAfterFailure).not.toContain('pip-secret-token')
    expect(logAfterFailure).not.toContain('TOKEN=super-secret-value')
    expect(logAfterFailure).toContain('[redacted]')
    expect(fs.existsSync(sharedLockPath(sharedRoot))).toBe(false)

    const successRunner = makeRunner()
    const succeeded = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: successRunner.run,
        verify: (async () => verifySuccess('CPUExecutionProvider') as never) as never,
        generateInstallationId: () => ids.shift() ?? 'unexpected',
      }),
    )
    expect(succeeded.ok).toBe(true)
    if (!succeeded.ok) return
    expect(succeeded.installationId).toBe('new-ok-2')
    const afterSuccess = stateAt(sharedRoot).targets.cpu
    expect(afterSuccess?.ready?.installationId).toBe('new-ok-2')
    expect(afterSuccess?.history?.some((item) => item.installationId === 'old-verified-1')).toBe(
      true,
    )
    expect(fs.existsSync(path.join(oldDir, 'marker.txt'))).toBe(true)
    expect(afterSuccess?.installations?.['old-verified-1']?.status).toBe('verified')
  })

  it('persists self-contained versions for win32-arm64 and fails closed when verifier versions are missing or mismatched', async () => {
    const sharedRoot = tempRoot()
    const plan = planFor('cpu', 'win32-arm64')
    const { calls, run } = makeRunner()
    let requirementsText = ''
    const ok = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: async (command, args, options) => {
          if (args.includes('pip'))
            requirementsText = fs.readFileSync(args[args.indexOf('-r') + 1], 'utf8')
          return await run(command, args, options)
        },
        verify: (async () => verifySuccess('CPUExecutionProvider') as never) as never,
      }),
    )
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    const ort = plan.packages.find((pkg) => pkg.name === 'onnxruntime')!
    const opencv = plan.packages.find((pkg) => pkg.name === 'opencv-python-headless')!
    for (const pkg of [ort, opencv]) {
      const wheel = pkg.wheels.find((item) => item.filename.includes('win_arm64'))!
      expect(wheel).toBeTruthy()
      expect(requirementsText).toContain('--hash=sha256:' + wheel.sha256)
    }
    expect(requirementsText).toMatch(/^opencv-python-headless==5\.1\.0\.95 --hash=sha256:/m)
    expect(requirementsText).toMatch(/^numpy==2\.4\.6 --hash=sha256:/m)
    const saved = stateAt(sharedRoot).targets.cpu!
    expect(saved.ready?.opencvVersion).toBe('5.1.0.95')
    expect(saved.ready?.numpyVersion).toBe('2.4.6')
    expect(saved.ready?.packages?.['opencv-python-headless']).toBe('5.1.0.95')
    expect(calls.some((call) => call.args.includes('pip'))).toBe(true)

    for (const overrides of [
      { opencvVersion: undefined },
      { numpyVersion: undefined },
      { opencvVersion: '' },
      { numpyVersion: '' },
      { ortVersion: '' },
      { opencvVersion: '5.0.0.93' },
      { numpyVersion: '2.3.0' },
      { ortVersion: '1.29.0' },
      { verification: { opencvVersion: '5.0.0.93' } },
      { verification: { numpyVersion: '2.3.0' } },
      { verification: { ortVersion: '1.29.0' } },
    ] as const) {
      const failureRoot = tempRoot()
      const oldDir = runtimeInstallDir(failureRoot, 'cpu', 'old-verified-1')
      fs.mkdirSync(oldDir, { recursive: true })
      const oldPointer = {
        installationId: 'old-verified-1',
        target: 'cpu' as const,
        directory: oldDir,
        python: path.join(oldDir, 'python.exe'),
        provider: 'CPUExecutionProvider',
        engine: 'onnxruntime',
        verifiedAt: new Date(NOW - 10_000).toISOString(),
        opencvVersion: '5.1.0.95',
        numpyVersion: '2.4.6',
        ortVersion: '1.30.0',
      }
      const initial = createEmptyRuntimeState(NOW - 10_000)
      initial.targets.cpu = {
        ready: oldPointer,
        installations: {
          'old-verified-1': {
            installationId: 'old-verified-1',
            target: 'cpu',
            directory: oldDir,
            status: 'verified',
            stage: 'verified',
            startedAt: oldPointer.verifiedAt,
            finishedAt: oldPointer.verifiedAt,
            lockFile: plan.lock.file,
            lockSha256: plan.lock.sha256,
            opencvVersion: '5.1.0.95',
            numpyVersion: '2.4.6',
            ortVersion: '1.30.0',
          },
        },
      }
      expect(writeRuntimeInstallState(failureRoot, initial).ok).toBe(true)
      const planCpu = planFor('cpu', 'win32-x64')
      const badRunner = makeRunner()
      const failed = await installManagedRuntime(
        transaction(failureRoot, planCpu, {
          run: badRunner.run,
          verify: (async () =>
            verifySuccess('CPUExecutionProvider', overrides as never) as never) as never,
        }),
      )
      expect(failed.ok, JSON.stringify(overrides)).toBe(false)
      if (!failed.ok) expect(failed.code).toBe('vision_runtime_verify_failed')
      const state = stateAt(failureRoot).targets.cpu
      expect(state?.ready?.installationId).toBe('old-verified-1')
      expect(state?.installations?.['old-verified-1']?.opencvVersion).toBe('5.1.0.95')
      const failedRecord = Object.values(state?.installations ?? {}).find(
        (item) => item.status === 'failed',
      )
      expect(failedRecord).toBeTruthy()
      expect(
        fs.existsSync(runtimeInstallDir(failureRoot, 'cpu', String(failedRecord?.installationId))),
      ).toBe(false)
      expect(fs.existsSync(sharedLockPath(failureRoot))).toBe(false)
    }
  })

  it('cancels in-flight processes, and rejects verifier failures or provider mismatches without publishing ready', async () => {
    const sharedRoot = tempRoot()
    const plan = planFor('cpu')
    let releaseCancel!: () => void
    const cancelGate = new Promise<void>((resolve) => {
      releaseCancel = resolve
    })
    let pipStarted!: () => void
    const pipStartedPromise = new Promise<void>((resolve) => {
      pipStarted = resolve
    })
    const cancelRunner = makeRunner(async (call) => {
      if (call.args.includes('pip')) {
        pipStarted()
        await cancelGate
      }
      if (call.args.includes('venv')) writeFakeVenv(call.args[call.args.length - 1])
      return okStub()
    })
    const controller = new AbortController()
    const cancelledRun = installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: cancelRunner.run,
        verify: (async () => verifySuccess('CPUExecutionProvider') as never) as never,
        signal: controller.signal,
      }),
    )
    await pipStartedPromise
    controller.abort()
    releaseCancel()
    const cancelled = await cancelledRun
    expect(cancelled.ok).toBe(false)
    if (!cancelled.ok) {
      expect(cancelled.code).toBe('vision_runtime_install_cancelled')
      expect(cancelled.installationId).toBeTruthy()
    }
    const pipCall = cancelRunner.calls.find((call) => call.args.includes('pip'))
    expect(pipCall?.options.signal.aborted).toBe(true)
    const cancelledId = cancelled.ok ? '' : cancelled.installationId
    expect(cancelledId).toBeTruthy()
    expect(fs.existsSync(runtimeInstallDir(sharedRoot, 'cpu', String(cancelledId)))).toBe(false)
    const afterCancel = stateAt(sharedRoot).targets.cpu
    expect(afterCancel?.ready).toBeUndefined()
    expect(afterCancel?.installations?.[String(cancelledId)]?.status).toBe('cancelled')
    expect(fs.existsSync(sharedLockPath(sharedRoot))).toBe(false)

    const verifyFailureRunner = makeRunner()
    const verifyFailure = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: verifyFailureRunner.run,
        verify: (async () => ({
          ok: false,
          code: 'vision_runtime_verify_failed',
          stage: 'verify',
          target: 'cpu',
          message: 'expected CUDAExecutionProvider but session used CPUExecutionProvider',
          details: {
            target: 'cpu',
            expectedProvider: 'CPUExecutionProvider',
            actualProviders: ['CPUExecutionProvider'],
            reason: 'provider_mismatch',
            message: 'Authorization: Bearer verify-secret-token',
          },
          durationMs: 2,
        })) as never,
      }),
    )
    expect(verifyFailure.ok).toBe(false)
    if (!verifyFailure.ok) {
      expect(verifyFailure.code).toBe('vision_runtime_verify_failed')
      expect(verifyFailure.message).not.toContain('verify-secret-token')
    }
    const verifyFailureId = verifyFailure.ok ? '' : verifyFailure.installationId
    expect(verifyFailureId).toBeTruthy()
    expect(fs.existsSync(runtimeInstallDir(sharedRoot, 'cpu', String(verifyFailureId)))).toBe(false)
    expect(stateAt(sharedRoot).targets.cpu?.ready).toBeUndefined()
    expect(stateAt(sharedRoot).targets.cpu?.installations?.[String(verifyFailureId)]?.status).toBe(
      'failed',
    )
    expect(fs.readFileSync(runtimeInstallLogPath(sharedRoot), 'utf8')).not.toContain(
      'verify-secret-token',
    )

    const mismatchRunner = makeRunner()
    const mismatch = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run: mismatchRunner.run,
        verify: (async () => verifySuccess('DmlExecutionProvider') as never) as never,
      }),
    )
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.code).toBe('vision_runtime_verify_failed')
    expect(stateAt(sharedRoot).targets.cpu?.ready).toBeUndefined()
    expect(fs.existsSync(sharedLockPath(sharedRoot))).toBe(false)
  })

  it('redacts logs, progress and child environment while preserving fixed official source fields', async () => {
    const sharedRoot = tempRoot()
    const plan = planFor('directml')
    const events: unknown[] = []
    const { calls, run } = makeRunner(async (call) => {
      if (call.args.includes('venv')) {
        writeFakeVenv(call.args[call.args.length - 1])
        return okStub()
      }
      return okStub()
    })
    const result = await installManagedRuntime(
      transaction(sharedRoot, plan, {
        run,
        verify: (async () => verifySuccess('DmlExecutionProvider') as never) as never,
        env: {
          ...process.env,
          DSH_TOKEN: 'env-secret-token',
          OPENAI_API_KEY: 'env-api-key',
          HTTPS_PROXY: 'http://user:pass@proxy.example:8080',
        },
        onProgress: (event) => events.push(event),
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const venvCall = calls.find((call) => call.args.includes('venv'))
    expect(venvCall).toBeTruthy()
    const childEnv = venvCall?.options.env ?? {}
    expect(childEnv.DSH_TOKEN).toBeUndefined()
    expect(childEnv.OPENAI_API_KEY).toBeUndefined()
    expect(childEnv.PIP_INDEX_URL).toBeUndefined()
    expect(childEnv.PATH).toBeDefined()
    expect(JSON.stringify(events)).not.toContain('env-secret-token')
    expect(JSON.stringify(events)).not.toContain('env-api-key')
    const text = redactRuntimeInstallText(
      'Authorization: Bearer abc.def\nhttps://user:pass@example.com/x\nTOKEN=abc\nAPI_KEY=xyz\nOPENAI_API_KEY=xyz',
      { DSH_TOKEN: 'env-secret-token', OPENAI_API_KEY: 'env-api-key' },
    )
    expect(text).not.toContain('abc.def')
    expect(text).not.toContain('user:pass')
    expect(text).not.toContain('TOKEN=abc')
    expect(text).not.toContain('API_KEY=xyz')
    expect(text).toContain('[redacted]')
    const sanitizedEnv = runtimeInstallEnv({
      PATH: 'C:\\Windows',
      DSH_TOKEN: 'env-secret-token',
      PIP_INDEX_URL: 'https://evil.example/simple',
      PYTHONUTF8: '1',
    })
    expect(sanitizedEnv.PATH).toBe('C:\\Windows')
    expect(sanitizedEnv.PYTHONUTF8).toBe('1')
    expect(sanitizedEnv.DSH_TOKEN).toBeUndefined()
    expect(sanitizedEnv.PIP_INDEX_URL).toBeUndefined()
    const pointer = stateAt(sharedRoot).targets.directml?.ready
    expect(pointer?.supportLevel).toBe('candidate')
    expect(pointer?.provider).toBe('DmlExecutionProvider')
    expect(pointer?.verification).toMatchObject({ scope: 'runtime-smoke', target: 'directml' })
  })
})
