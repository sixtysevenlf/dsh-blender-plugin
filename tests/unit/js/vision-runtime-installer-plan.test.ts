import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  issueRuntimeInstallConfirmation,
  planRuntimeInstall,
  validateRuntimeInstallPlan,
  verifyRuntimeInstallConfirmation,
} from '../../../runtime/vision/runtime-installer.js'
import {
  createEmptyRuntimeState,
  publishReadyPointer,
  readRuntimeInstallState,
  runtimeInstallStatePath,
  validateRuntimeInstallState,
  writeRuntimeInstallState,
  type RuntimeVerifiedPointer,
} from '../../../runtime/vision/runtime-state.js'

const dirs: string[] = []
function tempDir(prefix = 'dsh-runtime-plan-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function pointer(
  sharedRoot: string,
  overrides: Partial<RuntimeVerifiedPointer> = {},
): RuntimeVerifiedPointer {
  const installationId = overrides.installationId ?? 'cpu-20261225-1'
  const directory = path.join(sharedRoot, 'vision', 'runtimes', 'cpu', installationId)
  return {
    installationId,
    target: 'cpu',
    directory,
    python: path.join(
      directory,
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
    ),
    provider: 'CPUExecutionProvider',
    engine: 'onnxruntime',
    verifiedAt: '2026-12-25T00:00:00.000Z',
    supportLevel: 'verified',
    ortVersion: '1.30.0',
    modelSha256: 'a'.repeat(64),
    modelBytes: 145,
    lockFile: 'cpu.json',
    lockSha256: 'b'.repeat(64),
    ...overrides,
  }
}

describe('managed runtime state and install plan/confirmation (tasks 5.7/5.8)', () => {
  it('defines a versioned state and atomic verified ready pointer model', () => {
    const empty = createEmptyRuntimeState('2026-12-25T00:00:00.000Z')
    expect(empty).toEqual({ schemaVersion: 1, updatedAt: '2026-12-25T00:00:00.000Z', targets: {} })
    expect(validateRuntimeInstallState(empty).ok).toBe(true)
    expect(validateRuntimeInstallState({ schemaVersion: 2, targets: {} }).ok).toBe(false)
    expect(validateRuntimeInstallState({ schemaVersion: 1, targets: { rocm: {} } }).ok).toBe(false)

    const shared = tempDir('dsh-runtime-state-shared-')
    const first = pointer(shared, { installationId: 'cpu-1' })
    const next = pointer(shared, {
      installationId: 'cpu-2',
      verifiedAt: '2026-12-26T00:00:00.000Z',
    })
    let state = publishReadyPointer(empty, first)
    expect(state.targets.cpu?.ready?.installationId).toBe('cpu-1')
    state = publishReadyPointer(state, next)
    expect(state.targets.cpu?.ready?.installationId).toBe('cpu-2')
    expect(state.targets.cpu?.history?.map((item) => item.installationId)).toEqual(['cpu-1'])
    expect(state.targets.cpu?.installations?.['cpu-2']?.status).toBe('verified')
    const saved = writeRuntimeInstallState(shared, state)
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(fs.existsSync(runtimeInstallStatePath(shared))).toBe(true)
      expect(readRuntimeInstallState(shared).ok).toBe(true)
    }
    const raw = JSON.parse(fs.readFileSync(runtimeInstallStatePath(shared), 'utf8'))
    expect(raw.schemaVersion).toBe(1)
    expect(raw.targets.cpu.ready.installationId).toBe('cpu-2')
    expect(fs.existsSync(path.join(shared, 'vision', 'runtime-install.log'))).toBe(false)

    // Saving shared runtime state never writes/changes profile runtime.json.
    const home = tempDir('dsh-runtime-state-home-')
    const profileDir = path.join(home, 'vision')
    fs.mkdirSync(profileDir, { recursive: true })
    const runtimeJson = path.join(profileDir, 'runtime.json')
    fs.writeFileSync(
      runtimeJson,
      JSON.stringify({ version: 1, revision: 3, features: { dnn: false } }),
    )
    const before = fs.readFileSync(runtimeJson)
    const homeSnapshot = fs.readdirSync(home).sort()
    const shared2 = tempDir('dsh-runtime-state-shared-')
    const result = writeRuntimeInstallState(
      shared2,
      publishReadyPointer(createEmptyRuntimeState(), pointer(shared2)),
    )
    expect(result.ok).toBe(true)
    expect(fs.readFileSync(runtimeJson)).toEqual(before)
    expect(fs.readdirSync(home).sort()).toEqual(homeSnapshot)
    expect(fs.existsSync(path.join(home, 'vision', 'runtime-install-state.json'))).toBe(false)
  })

  it('plans only from fixed catalog/lock/current platform and rejects arbitrary input', () => {
    const ok = planRuntimeInstall({ target: 'cuda' }, { platform: 'win32-x64' })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    const plan = ok.plan
    expect(plan.schemaVersion).toBe(1)
    expect(plan.target).toBe('cuda')
    expect(plan.platform).toBe('win32-x64')
    expect(plan.provider).toBe('CUDAExecutionProvider')
    expect(plan.supportLevel).toBe('verified')
    expect(plan.package).toEqual({
      name: 'onnxruntime-gpu',
      version: '1.30.0',
      extras: ['cuda', 'cudnn'],
      requirement: 'onnxruntime-gpu[cuda,cudnn]==1.30.0',
    })
    expect(plan.lock).toEqual({
      file: 'cuda-windows-x64.json',
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(plan.planDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(plan.includesProprietary).toBe(true)
    expect(plan.prerequisites.join(' ')).toMatch(/CUDA 13/)
    expect(plan.packages.some((pkg) => pkg.name === 'onnxruntime-gpu' && pkg.direct)).toBe(true)
    for (const pkg of plan.packages) {
      expect(pkg.license).toBeTruthy()
      expect(pkg.licenseUrl).toMatch(/^https:\/\//)
      expect(pkg.wheels.length).toBeGreaterThan(0)
      for (const wheel of pkg.wheels) {
        expect(wheel.sha256).toMatch(/^[a-f0-9]{64}$/)
        expect(wheel.url).toMatch(/^https:\/\/files\.pythonhosted\.org\//)
      }
      for (const wheel of pkg.wheels) {
        expect(wheel.url).not.toContain('?')
      }
    }
    expect(
      plan.packages.flatMap((pkg) => pkg.wheels).every((wheel) => wheel.filename.endsWith('.whl')),
    ).toBe(true)
    const directs = plan.packages.filter((pkg) => pkg.direct)
    expect(directs.map((pkg) => pkg.name).sort()).toEqual([
      'onnxruntime-gpu',
      'opencv-python-headless',
    ])
    const direct = directs.find((pkg) => pkg.name === 'onnxruntime-gpu')!
    expect(
      direct.wheels.some((w) => w.filename.includes('win_amd64') && w.filename.includes('cp311')),
    ).toBe(true)
    expect(direct.wheels.every((w) => w.filename.includes('win_amd64'))).toBe(true)
    expect(plan.packages.find((pkg) => pkg.name === 'numpy')?.version).toBe('2.4.6')
    expect(JSON.stringify(plan)).not.toContain('5.0.0.93')
    expect(plan.estimatedCompressedBytes).toBe(
      plan.packages.reduce(
        (sum, pkg) => sum + pkg.wheels.reduce((sub, wheel) => sub + wheel.size, 0),
        0,
      ),
    )
    expect(validateRuntimeInstallPlan(plan).ok).toBe(true)

    const cpu = planRuntimeInstall(
      { target: 'cpu' },
      { platform: 'darwin-arm64', osVersion: '15.0' },
    )
    expect(cpu.ok).toBe(true)
    if (cpu.ok) {
      expect(cpu.plan.platform).toBe('darwin-arm64')
      expect(cpu.plan.package.name).toBe('onnxruntime')
      const cpuDirects = cpu.plan.packages.filter((pkg) => pkg.direct)
      expect(cpuDirects.map((pkg) => pkg.name).sort()).toEqual([
        'onnxruntime',
        'opencv-python-headless',
      ])
      expect(
        cpuDirects
          .find((pkg) => pkg.name === 'onnxruntime')
          ?.wheels.some((w) => w.filename.includes('arm64')),
      ).toBe(true)
      expect(
        cpuDirects
          .find((pkg) => pkg.name === 'opencv-python-headless')
          ?.wheels.some((w) => w.filename.includes('macosx_15_0_arm64')),
      ).toBe(true)
    }
    const cpuArm = planRuntimeInstall({ target: 'cpu' }, { platform: 'win32-arm64' })
    expect(cpuArm.ok).toBe(true)
    if (cpuArm.ok) {
      const armDirects = cpuArm.plan.packages.filter((pkg) => pkg.direct)
      expect(armDirects.map((pkg) => pkg.name).sort()).toEqual([
        'onnxruntime',
        'opencv-python-headless',
      ])
      expect(
        armDirects
          .find((pkg) => pkg.name === 'onnxruntime')
          ?.wheels.some((w) => w.filename.includes('win_arm64')),
      ).toBe(true)
      expect(
        armDirects
          .find((pkg) => pkg.name === 'opencv-python-headless')
          ?.wheels.some((w) => w.filename.includes('win_arm64')),
      ).toBe(true)
    }
    const mac14 = planRuntimeInstall(
      { target: 'cpu' },
      { platform: 'darwin-arm64', osVersion: '14.6' },
    )
    expect(mac14.ok).toBe(false)
    if (!mac14.ok) expect(mac14.code).toBe('vision_runtime_unsupported')
    const directml = planRuntimeInstall({ target: 'directml' }, { platform: 'win32-x64' })
    expect(directml.ok).toBe(true)
    if (directml.ok) {
      expect(directml.plan.supportLevel).toBe('candidate')
      expect(directml.plan.package.version).toBe('1.24.4')
    }

    const badInputs: Array<[unknown, string]> = [
      [{ target: 'cuda', package: 'evil' }, 'vision_runtime_plan_invalid'],
      [{ target: 'cuda', url: 'https://evil.invalid/x.whl' }, 'vision_runtime_plan_invalid'],
      [{ target: 'cuda', path: 'C:/evil' }, 'vision_runtime_plan_invalid'],
      [{ target: 'cuda', command: 'pip install evil' }, 'vision_runtime_plan_invalid'],
      [{ target: 'cuda', pipArgs: ['install', 'evil'] }, 'vision_runtime_plan_invalid'],
      [{ target: 'rocm' }, 'vision_runtime_unsupported'],
      [{ target: 123 }, 'vision_runtime_plan_invalid'],
      ['cuda', 'vision_runtime_plan_invalid'],
    ]
    for (const [input, code] of badInputs) {
      const result = planRuntimeInstall(input, { platform: 'win32-x64' })
      expect(result.ok, JSON.stringify(input)).toBe(false)
      if (!result.ok) expect(result.code).toBe(code)
    }
    const wrongPlatform = planRuntimeInstall({ target: 'cuda' }, { platform: 'darwin-arm64' })
    expect(wrongPlatform.ok).toBe(false)
    if (!wrongPlatform.ok) expect(wrongPlatform.code).toBe('vision_runtime_unsupported')
    const noPlatform = planRuntimeInstall({ target: 'cpu' }, { platform: 'darwin-x64' })
    expect(noPlatform.ok).toBe(false)
    if (!noPlatform.ok) expect(noPlatform.code).toBe('vision_runtime_unsupported')

    // Plan path is side-effect free: no runtime state/config/plan file is created.
    const shared = tempDir('dsh-runtime-plan-sideeffect-')
    expect(fs.readdirSync(shared)).toEqual([])
    expect(planRuntimeInstall({ target: 'cuda', url: 'x' }, { platform: 'win32-x64' }).ok).toBe(
      false,
    )
    expect(fs.readdirSync(shared)).toEqual([])
  })

  it('binds confirmation token to target, plan digest and expiry and rejects tampering', () => {
    const planned = planRuntimeInstall({ target: 'cuda' }, { platform: 'win32-x64' })
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    const plan = planned.plan
    const now = Date.parse('2026-12-25T00:00:00.000Z')
    const issued = issueRuntimeInstallConfirmation(plan, { now, ttlMs: 60_000 })
    expect(issued.ok).toBe(true)
    if (!issued.ok) return
    const confirmation = issued.confirmation
    expect(confirmation.target).toBe('cuda')
    expect(confirmation.planDigest).toBe(plan.planDigest)
    expect(confirmation.issuedAt).toBe('2026-12-25T00:00:00.000Z')
    expect(confirmation.expiresAt).toBe('2026-12-25T00:01:00.000Z')
    expect(confirmation.token).toBeTruthy()
    expect(JSON.stringify(confirmation)).not.toMatch(/pip install|https:\/\/files/)

    const valid = verifyRuntimeInstallConfirmation(confirmation.token, plan, { now: now + 30_000 })
    expect(valid.ok).toBe(true)
    const expired = verifyRuntimeInstallConfirmation(confirmation.token, plan, {
      now: now + 60_001,
    })
    expect(expired.ok).toBe(false)
    if (!expired.ok) expect(expired.code).toBe('vision_runtime_confirm_expired')

    const tamperedPlan = JSON.parse(JSON.stringify(plan))
    tamperedPlan.packages[0].version = '9.9.9'
    const rejectedPlan = verifyRuntimeInstallConfirmation(confirmation.token, tamperedPlan, {
      now: now + 1000,
    })
    expect(rejectedPlan.ok).toBe(false)
    if (!rejectedPlan.ok) expect(rejectedPlan.code).toBe('vision_runtime_plan_invalid')

    const otherPlan = planRuntimeInstall({ target: 'cpu' }, { platform: 'win32-x64' })
    expect(otherPlan.ok).toBe(true)
    if (otherPlan.ok) {
      const wrongTarget = verifyRuntimeInstallConfirmation(confirmation.token, otherPlan.plan, {
        now: now + 1000,
      })
      expect(wrongTarget.ok).toBe(false)
      if (!wrongTarget.ok) expect(wrongTarget.code).toBe('vision_runtime_confirm_invalid')
    }
    for (const badToken of [
      'not-a-token',
      confirmation.token + 'x',
      confirmation.token.split('.')[0] + '.' + 'A'.repeat(43),
      'eyJ2IjoxLCJ0YXJnZXQiOiJjdWRhIn0.' + 'A'.repeat(43),
    ]) {
      const result = verifyRuntimeInstallConfirmation(badToken, plan, { now: now + 1000 })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.code).toBe('vision_runtime_confirm_invalid')
    }
    const wrongDigest = issueRuntimeInstallConfirmation(plan, { now, ttlMs: 60_000 })
    expect(wrongDigest.ok).toBe(true)
  })

  it('rejects tampered plans and malformed state without writing files or auto-applying config', () => {
    const planned = planRuntimeInstall({ target: 'directml' }, { platform: 'win32-x64' })
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    const tampered: any = JSON.parse(JSON.stringify(planned.plan))
    tampered.packages[0].wheels[0].url = 'https://evil.example/x.whl'
    expect(validateRuntimeInstallPlan(tampered).ok).toBe(false)
    const extra: any = JSON.parse(JSON.stringify(planned.plan))
    extra.command = 'pip install evil'
    expect(validateRuntimeInstallPlan(extra).ok).toBe(false)
    const badDigest: any = JSON.parse(JSON.stringify(planned.plan))
    badDigest.planDigest = '0'.repeat(64)
    expect(validateRuntimeInstallPlan(badDigest).ok).toBe(false)
    expect(validateRuntimeInstallPlan({ target: 'rocm' }).ok).toBe(false)
    const wrongTarget: any = JSON.parse(JSON.stringify(planned.plan))
    wrongTarget.target = 'cuda'
    expect(validateRuntimeInstallPlan(wrongTarget).ok).toBe(false)

    const shared = tempDir('dsh-runtime-plan-state-shared-')
    fs.mkdirSync(path.join(shared, 'vision'), { recursive: true })
    fs.writeFileSync(
      runtimeInstallStatePath(shared),
      JSON.stringify({ schemaVersion: 99, targets: {} }),
    )
    const read = readRuntimeInstallState(shared)
    expect(read.ok).toBe(false)
    if (!read.ok) expect(read.code).toBe('vision_runtime_state_invalid')
    expect(
      validateRuntimeInstallState({
        schemaVersion: 1,
        targets: { cpu: { ready: { installationId: 1 } } },
      }).ok,
    ).toBe(false)
  })
})
