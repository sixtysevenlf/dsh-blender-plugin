import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readRequirementsLock } from '../../../runtime/vision/installer.js'
import {
  BASE_OPENCV_VERSION,
  MANAGED_NUMPY_VERSION,
  MANAGED_OPENCV_LICENSE,
  MANAGED_OPENCV_PACKAGE,
  MANAGED_OPENCV_VERSION,
  MANAGED_RUNTIME_TARGETS,
  RUNTIME_PLATFORMS,
  readRuntimeLock,
  resolveManagedRuntimeTarget,
  runtimeCatalog,
  validateRuntimeLock,
  type RuntimeLockFile,
} from '../../../runtime/vision/runtime-catalog.js'

const LOCKS_DIR = path.resolve('runtime/vision/runtime-locks')

function catalogEntry(target: string) {
  const entry = runtimeCatalog().find((item) => item.target === target)
  expect(entry, 'missing catalog target: ' + target).toBeTruthy()
  return entry!
}

function readLockFile(filename: string): RuntimeLockFile {
  const raw = JSON.parse(fs.readFileSync(path.join(LOCKS_DIR, filename), 'utf8')) as RuntimeLockFile
  return raw
}

function assertRequiredPackages(lock: RuntimeLockFile, entry: ReturnType<typeof catalogEntry>) {
  const direct = lock.packages.filter((pkg) => pkg.direct)
  expect(direct).toHaveLength(entry.requiredPackages.length)
  expect(direct).toHaveLength(2)
  for (const required of entry.requiredPackages) {
    const pkg = direct.find((item) => item.name === required.name)
    expect(pkg, 'missing required direct package ' + required.name).toBeTruthy()
    expect(pkg?.version).toBe(required.version)
    expect([...(pkg?.extras ?? [])].sort()).toEqual([...required.extras].sort())
    expect(pkg?.requirement).toBe(required.requirement)
  }
  const ort = direct.find((pkg) => pkg.name === entry.package)!
  expect(ort.version).toBe(entry.version)
  expect([...ort.extras].sort()).toEqual([...entry.extras].sort())
  expect(ort.license).toBe('MIT')
  const opencv = direct.find((pkg) => pkg.name === MANAGED_OPENCV_PACKAGE)!
  expect(opencv.version).toBe(MANAGED_OPENCV_VERSION)
  expect(opencv.requirement).toBe(MANAGED_OPENCV_PACKAGE + '==' + MANAGED_OPENCV_VERSION)
  expect(opencv.extras).toEqual([])
  expect(opencv.license).toBe(MANAGED_OPENCV_LICENSE)
  expect(opencv.proprietary).toBe(false)
  expect(opencv.licenseUrl).toMatch(/opencv/i)
  expect(opencv.source).toMatch(
    /^https:\/\/pypi\.org\/project\/opencv-python-headless\/5\.1\.0\.95\//,
  )
  expect(
    lock.packages.some(
      (pkg) => pkg.name === MANAGED_OPENCV_PACKAGE && pkg.version === BASE_OPENCV_VERSION,
    ),
  ).toBe(false)
  for (const platform of lock.platforms) {
    for (const pkg of direct) {
      expect(
        pkg.files.some((file) => file.platforms.includes(platform)),
        'missing wheel for ' + pkg.name + ' on ' + platform,
      ).toBe(true)
    }
  }
  const darwinOpenCv = opencv.files.filter((file) => file.platforms.includes('darwin-arm64'))
  for (const file of darwinOpenCv) {
    expect(file.filename).toContain('macosx_15_0_arm64')
  }
  for (const pkg of lock.packages) {
    for (const file of pkg.files) {
      expect(file.filename).not.toContain(BASE_OPENCV_VERSION)
      if (pkg.name === MANAGED_OPENCV_PACKAGE) {
        expect(file.filename).toContain('opencv_python_headless-' + MANAGED_OPENCV_VERSION + '-')
        expect(file.url).toMatch(/^https:\/\/files\.pythonhosted\.org\//)
      }
    }
  }
}

function assertLockIntegrity(lock: RuntimeLockFile, entry: ReturnType<typeof catalogEntry>) {
  const checked = validateRuntimeLock(lock, entry)
  if (!checked.ok) expect(checked.errors.join('; ')).toBe('')
  expect(checked.ok).toBe(true)
  expect(lock.format).toBe('dsh-vision-runtime-lock/1')
  expect(lock.schemaVersion).toBe(1)
  expect(lock.target).toBe(entry.target)
  expect(lock.provider).toBe(entry.provider)
  expect(lock.supportLevel).toBe(entry.supportLevel)
  expect(lock.packages.length).toBeGreaterThan(0)
  assertRequiredPackages(lock, entry)
  for (const pkg of lock.packages) {
    expect(pkg.version).toMatch(/^\d+(\.\d+)+/)
    expect(pkg.requirement).toBeTruthy()
    expect(pkg.license).toBeTruthy()
    expect(pkg.licenseUrl).toMatch(/^https:\/\//)
    expect(pkg.source).toMatch(/^https:\/\/(pypi\.org|pypi\.nvidia\.com)\//)
    expect(pkg.files.length).toBeGreaterThan(0)
    const covered = new Set<string>()
    for (const file of pkg.files) {
      expect(file.filename).toMatch(/\.whl$/)
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(Number.isSafeInteger(file.size) && file.size > 0).toBe(true)
      expect(file.url).toMatch(/^https:\/\/files\.pythonhosted\.org\//)
      expect(file.platforms.length).toBeGreaterThan(0)
      for (const platform of file.platforms) {
        expect(RUNTIME_PLATFORMS).toContain(platform)
        expect(lock.platforms).toContain(platform)
        covered.add(platform)
      }
    }
    for (const platform of lock.platforms) {
      expect(covered.has(platform), pkg.name + ' lacks wheel for ' + platform).toBe(true)
    }
  }
  const lockBytes = lock.packages.reduce(
    (sum, pkg) => sum + pkg.files.reduce((sub, file) => sub + file.size, 0),
    0,
  )
  expect(lock.estimatedCompressedBytes).toBe(lockBytes)
}

describe('managed runtime catalog (tasks 5.1/5.2)', () => {
  it('lists exactly the managed targets and platform eligibility', () => {
    expect([...MANAGED_RUNTIME_TARGETS]).toEqual(['cpu', 'cuda', 'directml'])
    expect(runtimeCatalog().map((item) => item.target)).toEqual(['cpu', 'cuda', 'directml'])

    const cpu = catalogEntry('cpu')
    expect(cpu.package).toBe('onnxruntime')
    expect(cpu.version).toBe('1.30.0')
    expect(cpu.extras).toEqual([])
    expect(cpu.provider).toBe('CPUExecutionProvider')
    expect(cpu.license).toBe('MIT')
    expect(cpu.opencvPackage).toBe(MANAGED_OPENCV_PACKAGE)
    expect(cpu.opencvVersion).toBe(MANAGED_OPENCV_VERSION)
    expect(cpu.opencvLicense).toBe('Apache-2.0')
    expect(cpu.opencvLicenseUrl).toMatch(/opencv/i)
    expect(cpu.selfContained).toBe(true)
    expect(cpu.requiredPackages.map((item) => item.name)).toEqual([
      'onnxruntime',
      MANAGED_OPENCV_PACKAGE,
    ])
    expect(cpu.requiredPackages.find((item) => item.name === 'onnxruntime')?.requirement).toBe(
      'onnxruntime==1.30.0',
    )
    expect(
      cpu.requiredPackages.find((item) => item.name === MANAGED_OPENCV_PACKAGE)?.requirement,
    ).toBe('opencv-python-headless==5.1.0.95')
    expect(cpu.supportLevel).toBe('verified')
    expect([...cpu.platforms].sort()).toEqual(
      ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'].sort(),
    )
    expect(cpu.platforms).not.toContain('darwin-x64')
    expect(cpu.locks).toEqual([{ platform: '*', file: 'cpu.json' }])
    expect(cpu.prerequisites.join(' ')).toContain('5.1.0.95')
    expect(cpu.prerequisites.join(' ')).toContain('NumPy')
    expect(cpu.prerequisites.join(' ')).toMatch(/macOS 15\+/)
    expect(cpu.minimumMacOsMajor).toBe(15)

    const cuda = catalogEntry('cuda')
    expect(cuda.package).toBe('onnxruntime-gpu')
    expect(cuda.version).toBe('1.30.0')
    expect(cuda.extras).toEqual(['cuda', 'cudnn'])
    expect(cuda.provider).toBe('CUDAExecutionProvider')
    expect(cuda.license).toBe('MIT')
    expect(cuda.opencvVersion).toBe(MANAGED_OPENCV_VERSION)
    expect(cuda.requiredPackages.map((item) => item.name)).toEqual([
      'onnxruntime-gpu',
      MANAGED_OPENCV_PACKAGE,
    ])
    expect(cuda.requiredPackages[0].requirement).toBe('onnxruntime-gpu[cuda,cudnn]==1.30.0')
    expect(cuda.supportLevel).toBe('verified')
    expect([...cuda.platforms].sort()).toEqual(['linux-x64', 'win32-x64'])
    expect(cuda.locks.map((item) => item.file).sort()).toEqual([
      'cuda-linux-x86_64.json',
      'cuda-windows-x64.json',
    ])
    expect(cuda.includesProprietary).toBe(true)
    expect(cuda.prerequisites.join(' ')).toMatch(/CUDA 13/)
    expect(cuda.prerequisites.join(' ')).toMatch(/cuDNN 9/)
    expect(cuda.prerequisites.join(' ')).toContain('5.1.0.95')
    expect(cuda.estimatedCompressedBytes).toBeGreaterThan(500_000_000)
    expect(cuda.prerequisites.join(' ').toLowerCase()).toContain('driver')

    const directml = catalogEntry('directml')
    expect(directml.package).toBe('onnxruntime-directml')
    expect(directml.version).toBe('1.24.4')
    expect(directml.extras).toEqual([])
    expect(directml.provider).toBe('DmlExecutionProvider')
    expect(directml.license).toBe('MIT')
    expect(directml.opencvVersion).toBe(MANAGED_OPENCV_VERSION)
    expect(directml.requiredPackages.map((item) => item.name)).toEqual([
      'onnxruntime-directml',
      MANAGED_OPENCV_PACKAGE,
    ])
    expect(directml.requiredPackages[0].requirement).toBe('onnxruntime-directml==1.24.4')
    expect(directml.supportLevel).toBe('candidate')
    expect([...directml.platforms]).toEqual(['win32-x64'])
    expect(directml.locks).toEqual([{ platform: '*', file: 'directml-windows-x64.json' }])
    expect(directml.includesProprietary).toBe(true)
    expect(JSON.stringify(directml)).toMatch(/AMD|DirectML/)
    expect(JSON.stringify(directml).toLowerCase()).toContain('unverified')
    expect(directml.prerequisites.join(' ')).toContain('5.1.0.95')
  })

  it('keeps lock files complete, hashed, official-source, self-contained and consistent with the catalog', () => {
    const cpu = catalogEntry('cpu')
    const cpuLock = readRuntimeLock('cpu.json')
    assertLockIntegrity(cpuLock, cpu)
    expect([...cpuLock.platforms].sort()).toEqual([
      'darwin-arm64',
      'linux-arm64',
      'linux-x64',
      'win32-arm64',
      'win32-x64',
    ])
    const opencv = cpuLock.packages.find((pkg) => pkg.name === MANAGED_OPENCV_PACKAGE)!
    expect(opencv.direct).toBe(true)
    expect(opencv.version).toBe('5.1.0.95')
    const winArm = opencv.files.find((file) => file.platforms.includes('win32-arm64'))
    expect(winArm).toMatchObject({
      filename: 'opencv_python_headless-5.1.0.95-cp37-abi3-win_arm64.whl',
      size: 15_631_616,
      sha256: 'a508c7c30815ccb5990d15427daf1397e33c850d8aab6efc3a5eaff035bebc80',
    })
    expect(winArm?.url).toMatch(/^https:\/\/files\.pythonhosted\.org\//)
    const macOpenCv = opencv.files.find((file) => file.platforms.includes('darwin-arm64'))
    expect(macOpenCv?.filename).toContain('macosx_15_0_arm64')
    const onnxruntime = cpuLock.packages.find((pkg) => pkg.name === 'onnxruntime')!
    expect(
      onnxruntime.files.some(
        (file) => file.platforms.includes('win32-arm64') && file.filename.includes('win_arm64'),
      ),
    ).toBe(true)
    expect(cpuLock.estimatedCompressedBytes).toBe(
      cpuLock.packages.reduce(
        (sum, pkg) => sum + pkg.files.reduce((sub, file) => sub + file.size, 0),
        0,
      ),
    )
    expect(cpu.estimatedCompressedBytes).toBe(cpuLock.estimatedCompressedBytes)
    const numpy = cpuLock.packages.find((pkg) => pkg.name === 'numpy')!
    expect(numpy.version).toBe(MANAGED_NUMPY_VERSION)
    expect(numpy.direct).toBe(false)
    expect(
      readRequirementsLock().packages.some(
        (pkg) => pkg.name === MANAGED_OPENCV_PACKAGE && pkg.version === BASE_OPENCV_VERSION,
      ),
    ).toBe(true)

    for (const [target, filename, platform, byteValue] of [
      ['cuda', 'cuda-windows-x64.json', 'win32-x64', 1_696_046_546],
      ['cuda', 'cuda-linux-x86_64.json', 'linux-x64', 2_106_130_916],
      ['directml', 'directml-windows-x64.json', 'win32-x64', 167_556_356],
    ] as const) {
      const entry = catalogEntry(target)
      const lock = readLockFile(filename)
      assertLockIntegrity(lock, entry)
      expect(lock.platforms).toEqual([platform])
      expect(lock.estimatedCompressedBytes).toBe(byteValue)
      const opencvPkg = lock.packages.find((pkg) => pkg.name === MANAGED_OPENCV_PACKAGE)!
      expect(opencvPkg.direct).toBe(true)
      expect(opencvPkg.version).toBe('5.1.0.95')
      expect(opencvPkg.files.every((file) => file.platforms.includes(platform))).toBe(true)
      for (const pkg of lock.packages) {
        if (target === 'cuda' && pkg.name.startsWith('nvidia-')) {
          expect(pkg.proprietary).toBe(true)
          expect(pkg.license).not.toBe('MIT')
          expect(pkg.licenseUrl).toMatch(/nvidia/i)
        }
        for (const file of pkg.files) {
          expect(file.platforms).toEqual([platform])
          expect(file.url).toMatch(/^https:\/\/files\.pythonhosted\.org\//)
        }
      }
      const ort = lock.packages.find((pkg) => pkg.name === entry.package)!
      expect(ort.files.every((file) => file.filename.includes('onnxruntime'))).toBe(true)
      expect(
        ['cp311', 'cp312', 'cp313'].every((tag) =>
          ort.files.some(
            (file) => file.filename.includes(tag + '-' + tag) || file.filename.includes(tag + '-c'),
          ),
        ),
      ).toBe(true)
    }
  })

  it('rejects unknown platforms/targets and non-managed runtimes, and gates macOS 15+', () => {
    expect(resolveManagedRuntimeTarget('cpu', 'linux-x64').ok).toBe(true)
    expect(resolveManagedRuntimeTarget('cpu', 'darwin-arm64', { osVersion: '15.0' }).ok).toBe(true)
    const mac14 = resolveManagedRuntimeTarget('cpu', 'darwin-arm64', { osVersion: '14.6' })
    expect(mac14.ok).toBe(false)
    if (!mac14.ok) expect(mac14.code).toBe('vision_runtime_unsupported')
    expect(resolveManagedRuntimeTarget('cuda', 'win32-x64').ok).toBe(true)
    expect(resolveManagedRuntimeTarget('directml', 'win32-x64').ok).toBe(true)
    for (const [target, platform] of [
      ['cpu', 'darwin-x64'],
      ['cuda', 'darwin-arm64'],
      ['cuda', 'linux-arm64'],
      ['directml', 'linux-x64'],
      ['rocm', 'linux-x64'],
      ['migraphx', 'linux-x64'],
      ['openvino', 'linux-x64'],
      ['tensorrt', 'linux-x64'],
      ['qnn', 'win32-x64'],
      ['coreml', 'darwin-arm64'],
      ['metal', 'darwin-arm64'],
    ] as const) {
      const resolved = resolveManagedRuntimeTarget(target, platform)
      expect(resolved.ok).toBe(false)
      if (!resolved.ok) expect(resolved.code).toBe('vision_runtime_unsupported')
    }
    const resolved = resolveManagedRuntimeTarget('cuda', 'win32-x64')
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.entry.target).toBe('cuda')
      expect(resolved.lock.target).toBe('cuda')
      expect(resolved.lock.platforms).toEqual(['win32-x64'])
    }
  })

  it('validateRuntimeLock rejects incomplete, old-pin, mismatched-platform or widened lock data', () => {
    const cpu = catalogEntry('cpu')
    const lock = readRuntimeLock('cpu.json')
    const expectRejected = (value: RuntimeLockFile) => {
      expect(validateRuntimeLock(value, cpu).ok).toBe(false)
    }
    const missingHash: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    missingHash.packages[0].files[0].sha256 = 'abc'
    expectRejected(missingHash)

    const badSource: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    badSource.packages[0].files[0].url = 'https://example.com/model.whl'
    expectRejected(badSource)

    const badTarget: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    badTarget.target = 'cuda'
    expectRejected(badTarget)

    const missingLicense: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    missingLicense.packages[0].license = ''
    expectRejected(missingLicense)

    const missingOpenCv: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    missingOpenCv.packages = missingOpenCv.packages.filter(
      (pkg) => pkg.name !== MANAGED_OPENCV_PACKAGE,
    )
    expectRejected(missingOpenCv)

    const oldPin: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    const oldCv = oldPin.packages.find((pkg) => pkg.name === MANAGED_OPENCV_PACKAGE)!
    oldCv.version = '5.0.0.93'
    oldCv.requirement = 'opencv-python-headless==5.0.0.93'
    expectRejected(oldPin)

    const wrongOpenCvHash: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    wrongOpenCvHash.packages.find((pkg) => pkg.name === MANAGED_OPENCV_PACKAGE)!.files[0].sha256 =
      'not-a-sha'
    expectRejected(wrongOpenCvHash)
    const wrongLicense: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    wrongLicense.packages.find((pkg) => pkg.name === MANAGED_OPENCV_PACKAGE)!.license = 'MIT'
    expectRejected(wrongLicense)

    const extraDirect: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    const extra = JSON.parse(JSON.stringify(extraDirect.packages[0]))
    extra.name = 'evil'
    extra.version = '1.0.0'
    extra.requirement = 'evil==1.0.0'
    extra.direct = true
    extraDirect.packages.push(extra)
    expectRejected(extraDirect)

    const wrongPlatform: RuntimeLockFile = JSON.parse(JSON.stringify(lock))
    const macFile = wrongPlatform.packages
      .find((pkg) => pkg.name === MANAGED_OPENCV_PACKAGE)!
      .files.find((file) => file.platforms.includes('darwin-arm64'))!
    macFile.filename = 'opencv_python_headless-5.1.0.95-cp37-abi3-macosx_14_0_arm64.whl'
    expectRejected(wrongPlatform)
  })
})
