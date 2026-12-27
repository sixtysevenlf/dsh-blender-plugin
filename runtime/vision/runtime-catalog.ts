/**
 * Pure-data managed ONNX Runtime catalog (task 5.2).
 *
 * Managed targets are the only runtimes the plugin may install for a human
 * owner: cpu (official onnxruntime 1.30.0 wheels), cuda (onnxruntime-gpu with
 * cuda/cudnn extras, Windows/Linux x64 only) and directml (Windows x64 AMD/DX12
 * experimental candidate, onnxruntime-directml 1.24.4). Self-provided runtimes
 * are never whitelisted or managed by this catalog.
 *
 * No wheel/binary/weight is bundled or downloaded here; lock files only carry
 * fixed public metadata, hashes, sizes, licenses and official artifact URLs.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const RUNTIME_LOCK_FORMAT = 'dsh-vision-runtime-lock/1' as const
export const RUNTIME_LOCK_SCHEMA_VERSION = 1 as const
export const MANAGED_OPENCV_PACKAGE = 'opencv-python-headless' as const
export const MANAGED_OPENCV_VERSION = '5.1.0.95' as const
export const MANAGED_OPENCV_LICENSE = 'Apache-2.0' as const
export const MANAGED_OPENCV_LICENSE_URL =
  'https://github.com/opencv/opencv/blob/5.x/LICENSE' as const
export const MANAGED_NUMPY_VERSION = '2.4.6' as const
export const BASE_OPENCV_VERSION = '5.0.0.93' as const
export const MANAGED_MACOS_MIN_MAJOR = 15 as const

export type ManagedRuntimeTarget = 'cpu' | 'cuda' | 'directml'
export type RuntimePlatform =
  'win32-x64' | 'win32-arm64' | 'linux-x64' | 'linux-arm64' | 'darwin-arm64'

export const MANAGED_RUNTIME_TARGETS: readonly ManagedRuntimeTarget[] = ['cpu', 'cuda', 'directml']
export const RUNTIME_PLATFORMS: readonly RuntimePlatform[] = [
  'win32-x64',
  'win32-arm64',
  'linux-x64',
  'linux-arm64',
  'darwin-arm64',
]

export interface RuntimeLockRef {
  platform: RuntimePlatform | '*'
  file: string
}

export interface RuntimeRequiredPackage {
  name: string
  version: string
  extras: readonly string[]
  requirement: string
}

export interface ManagedRuntimeEntry {
  target: ManagedRuntimeTarget
  package: 'onnxruntime' | 'onnxruntime-gpu' | 'onnxruntime-directml'
  version: string
  extras: readonly string[]
  provider: 'CPUExecutionProvider' | 'CUDAExecutionProvider' | 'DmlExecutionProvider'
  license: 'MIT'
  licenseUrl: string
  /** Managed ORT venvs are self-contained with their own OpenCV 5.1.0.95. */
  opencvPackage: typeof MANAGED_OPENCV_PACKAGE
  opencvVersion: typeof MANAGED_OPENCV_VERSION
  opencvLicense: typeof MANAGED_OPENCV_LICENSE
  opencvLicenseUrl: string
  selfContained: true
  requiredPackages: readonly RuntimeRequiredPackage[]
  /** CPU macOS arm64 qualification requires macOS >= 15 (OpenCV wheel tag). */
  minimumMacOsMajor?: number
  supportLevel: 'verified' | 'candidate'
  platforms: readonly RuntimePlatform[]
  locks: readonly RuntimeLockRef[]
  estimatedCompressedBytes: number
  includesProprietary: boolean
  proprietaryComponents: readonly string[]
  prerequisites: readonly string[]
}

export interface RuntimeLockFileEntry {
  filename: string
  sha256: string
  size: number
  kind: 'wheel'
  pythonTag: string
  abiTag: string
  platforms: RuntimePlatform[]
  url: string
}

export interface RuntimeLockPackage {
  name: string
  version: string
  requirement: string
  direct: boolean
  extras: string[]
  license: string
  licenseUrl: string
  proprietary: boolean
  source: string
  files: RuntimeLockFileEntry[]
}

export interface RuntimeLockFile {
  format: typeof RUNTIME_LOCK_FORMAT
  schemaVersion: typeof RUNTIME_LOCK_SCHEMA_VERSION
  target: ManagedRuntimeTarget
  supportLevel: 'verified' | 'candidate'
  provider: ManagedRuntimeEntry['provider']
  platforms: RuntimePlatform[]
  prerequisites: string[]
  includesProprietary: boolean
  estimatedCompressedBytes: number
  packages: RuntimeLockPackage[]
}

const ORT_LICENSE_URL = 'https://github.com/microsoft/onnxruntime/blob/main/LICENSE'

const CATALOG: readonly ManagedRuntimeEntry[] = [
  {
    target: 'cpu',
    package: 'onnxruntime',
    version: '1.30.0',
    extras: [],
    provider: 'CPUExecutionProvider',
    license: 'MIT',
    licenseUrl: ORT_LICENSE_URL,
    opencvPackage: MANAGED_OPENCV_PACKAGE,
    opencvVersion: MANAGED_OPENCV_VERSION,
    opencvLicense: MANAGED_OPENCV_LICENSE,
    opencvLicenseUrl: MANAGED_OPENCV_LICENSE_URL,
    selfContained: true,
    requiredPackages: [
      { name: 'onnxruntime', version: '1.30.0', extras: [], requirement: 'onnxruntime==1.30.0' },
      {
        name: MANAGED_OPENCV_PACKAGE,
        version: MANAGED_OPENCV_VERSION,
        extras: [],
        requirement: MANAGED_OPENCV_PACKAGE + '==' + MANAGED_OPENCV_VERSION,
      },
    ],
    minimumMacOsMajor: MANAGED_MACOS_MIN_MAJOR,
    supportLevel: 'verified',
    platforms: ['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'darwin-arm64'],
    locks: [{ platform: '*', file: 'cpu.json' }],
    estimatedCompressedBytes: 688_186_042,
    includesProprietary: false,
    proprietaryComponents: [],
    prerequisites: [
      'Self-contained managed venv: onnxruntime 1.30.0 + opencv-python-headless 5.1.0.95 + locked NumPy 2.4.6 official wheels; no GPU/driver required',
      'Supported Python 3.11-3.13; macOS 15+ arm64 only (macOS 14 and older are unsupported; no macOS x64 wheel)',
    ],
  },
  {
    target: 'cuda',
    package: 'onnxruntime-gpu',
    version: '1.30.0',
    extras: ['cuda', 'cudnn'],
    provider: 'CUDAExecutionProvider',
    license: 'MIT',
    licenseUrl: ORT_LICENSE_URL,
    opencvPackage: MANAGED_OPENCV_PACKAGE,
    opencvVersion: MANAGED_OPENCV_VERSION,
    opencvLicense: MANAGED_OPENCV_LICENSE,
    opencvLicenseUrl: MANAGED_OPENCV_LICENSE_URL,
    selfContained: true,
    requiredPackages: [
      {
        name: 'onnxruntime-gpu',
        version: '1.30.0',
        extras: ['cuda', 'cudnn'],
        requirement: 'onnxruntime-gpu[cuda,cudnn]==1.30.0',
      },
      {
        name: MANAGED_OPENCV_PACKAGE,
        version: MANAGED_OPENCV_VERSION,
        extras: [],
        requirement: MANAGED_OPENCV_PACKAGE + '==' + MANAGED_OPENCV_VERSION,
      },
    ],
    supportLevel: 'verified',
    platforms: ['win32-x64', 'linux-x64'],
    locks: [
      { platform: 'win32-x64', file: 'cuda-windows-x64.json' },
      { platform: 'linux-x64', file: 'cuda-linux-x86_64.json' },
    ],
    estimatedCompressedBytes: 2_106_130_916,
    includesProprietary: true,
    proprietaryComponents: [
      'NVIDIA CUDA runtime/nvrtc/cufft/curand/cuBLAS/nvjitlink libraries (independent NVIDIA licenses)',
      'NVIDIA cuDNN 9.x (nvidia-cudnn-cu13; independent NVIDIA license, no SPDX declared)',
    ],
    prerequisites: [
      'Self-contained managed venv: onnxruntime-gpu 1.30.0 + opencv-python-headless 5.1.0.95 + locked NumPy 2.4.6 official wheels',
      'NVIDIA CUDA 13.x runtime libraries via locked nvidia-* wheels',
      'cuDNN 9.x compatible (nvidia-cudnn-cu13 locked)',
      'NVIDIA driver matching CUDA 13.x (R580+ branch; verify against NVIDIA compatibility table)',
      'Does not include the GPU driver or TensorRT SDK',
    ],
  },
  {
    target: 'directml',
    package: 'onnxruntime-directml',
    version: '1.24.4',
    extras: [],
    provider: 'DmlExecutionProvider',
    license: 'MIT',
    licenseUrl: ORT_LICENSE_URL,
    opencvPackage: MANAGED_OPENCV_PACKAGE,
    opencvVersion: MANAGED_OPENCV_VERSION,
    opencvLicense: MANAGED_OPENCV_LICENSE,
    opencvLicenseUrl: MANAGED_OPENCV_LICENSE_URL,
    selfContained: true,
    requiredPackages: [
      {
        name: 'onnxruntime-directml',
        version: '1.24.4',
        extras: [],
        requirement: 'onnxruntime-directml==1.24.4',
      },
      {
        name: MANAGED_OPENCV_PACKAGE,
        version: MANAGED_OPENCV_VERSION,
        extras: [],
        requirement: MANAGED_OPENCV_PACKAGE + '==' + MANAGED_OPENCV_VERSION,
      },
    ],
    supportLevel: 'candidate',
    platforms: ['win32-x64'],
    locks: [{ platform: '*', file: 'directml-windows-x64.json' }],
    estimatedCompressedBytes: 167_556_356,
    includesProprietary: true,
    proprietaryComponents: [
      'DirectML.dll / sustained engineering component (Microsoft proprietary)',
    ],
    prerequisites: [
      'Self-contained managed venv: onnxruntime-directml 1.24.4 + opencv-python-headless 5.1.0.95 + locked NumPy 2.4.6 official wheels',
      'Windows x64 AMD/DX12 candidate; unverified on AMD hardware (candidate, not ready/verified)',
      'Includes DirectML.dll / sustained engineering component via onnxruntime-directml 1.24.4',
      'Requires Windows 10 1903+ with a DX12 capable GPU; no AMD validation record yet',
    ],
  },
]

const LOCK_NAMES = new Set(CATALOG.flatMap((entry) => entry.locks.map((lock) => lock.file)))

export function runtimeCatalog(): readonly ManagedRuntimeEntry[] {
  return CATALOG
}

function lockPath(filename: string): string {
  if (!LOCK_NAMES.has(filename)) {
    throw new Error('unknown runtime lock file: ' + filename)
  }
  const candidates = [
    fileURLToPath(new URL('./runtime-locks/' + filename, import.meta.url)),
    fileURLToPath(new URL('../../../runtime/vision/runtime-locks/' + filename, import.meta.url)),
  ]
  const found = candidates.find((candidate) => fs.existsSync(candidate))
  if (!found) throw new Error('runtime lock file not found: ' + filename)
  return found
}

export function readRuntimeLock(filename: string): RuntimeLockFile {
  const raw: unknown = JSON.parse(fs.readFileSync(lockPath(filename), 'utf8'))
  return raw as RuntimeLockFile
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const SHA256 = /^[a-f0-9]{64}$/
const OFFICIAL_FILE_URL = /^https:\/\/(files\.pythonhosted\.org|pypi\.nvidia\.com)\//
const OFFICIAL_SOURCE = /^https:\/\/(pypi\.org|pypi\.nvidia\.com)\//
const VERSION = /^\d+(\.\d+)+/

function validateLockPlatforms(
  rec: Record<string, unknown>,
  entry: ManagedRuntimeEntry,
  errors: string[],
): unknown[] {
  const platforms = Array.isArray(rec.platforms) ? rec.platforms : []
  if (platforms.length === 0) errors.push('platforms must be non-empty')
  for (const platform of platforms) {
    if (!RUNTIME_PLATFORMS.includes(platform as RuntimePlatform)) {
      errors.push('unsupported platform: ' + String(platform))
    } else if (!entry.platforms.includes(platform as RuntimePlatform)) {
      errors.push('platform not allowed for target: ' + String(platform))
    }
  }
  for (const ref of entry.locks) {
    if (ref.platform !== '*' && !platforms.includes(ref.platform)) {
      // A lock per platform only carries that platform.
    }
  }
  if (Array.isArray(rec.prerequisites) === false || (rec.prerequisites as unknown[]).length === 0) {
    errors.push('prerequisites must be non-empty')
  }
  return platforms
}

function validateLockPackageFields(pkg: RuntimeLockPackage, errors: string[]): void {
  if (typeof pkg.name !== 'string' || !pkg.name) errors.push('package name missing')
  if (typeof pkg.version !== 'string' || !VERSION.test(pkg.version)) {
    errors.push('package version invalid: ' + String(pkg.name))
  }
  if (typeof pkg.requirement !== 'string' || !pkg.requirement.includes('==' + pkg.version)) {
    errors.push('package requirement must pin exact version: ' + String(pkg.name))
  }
  if (typeof pkg.license !== 'string' || !pkg.license.trim()) {
    errors.push('package license missing: ' + String(pkg.name))
  }
  if (typeof pkg.licenseUrl !== 'string' || !/^https:\/\//.test(pkg.licenseUrl)) {
    errors.push('package licenseUrl invalid: ' + String(pkg.name))
  }
  if (typeof pkg.source !== 'string' || !OFFICIAL_SOURCE.test(pkg.source)) {
    errors.push('package source must be official: ' + String(pkg.name))
  }
  if (typeof pkg.proprietary !== 'boolean')
    errors.push('package proprietary flag invalid: ' + String(pkg.name))
  if (Array.isArray(pkg.extras) === false)
    errors.push('package extras invalid: ' + String(pkg.name))
}

function validateDirectPackage(
  pkg: RuntimeLockPackage,
  expectedDirects: Map<string, RuntimeRequiredPackage>,
  foundDirects: Map<string, RuntimeLockPackage>,
  errors: string[],
): number {
  if (pkg.direct !== true) return 0
  const expected = expectedDirects.get(pkg.name)
  if (!expected) {
    errors.push('unexpected direct package: ' + pkg.name)
    return 1
  }
  foundDirects.set(pkg.name, pkg)
  if (pkg.version !== expected.version) {
    errors.push('direct package version mismatch: ' + pkg.name)
  }
  const expectedExtras = [...expected.extras].sort()
  const actualExtras = Array.isArray(pkg.extras) ? [...pkg.extras].sort() : []
  if (JSON.stringify(expectedExtras) !== JSON.stringify(actualExtras)) {
    errors.push('direct package extras mismatch: ' + pkg.name)
  }
  if (pkg.requirement !== expected.requirement) {
    errors.push('direct package requirement mismatch: ' + pkg.name)
  }
  if (pkg.name === MANAGED_OPENCV_PACKAGE) {
    if (pkg.license !== MANAGED_OPENCV_LICENSE) {
      errors.push('opencv-python-headless license must be Apache-2.0')
    }
    if (pkg.proprietary !== false) {
      errors.push('opencv-python-headless must not be proprietary')
    }
    if (pkg.licenseUrl !== MANAGED_OPENCV_LICENSE_URL) {
      errors.push('opencv-python-headless licenseUrl mismatch')
    }
  } else if (pkg.license !== 'MIT') {
    errors.push('direct ORT package license must be MIT: ' + pkg.name)
  }
  return 1
}

function validateManagedOpenCvPackage(pkg: RuntimeLockPackage, errors: string[]): void {
  if (pkg.name !== MANAGED_OPENCV_PACKAGE) return
  if (pkg.version !== MANAGED_OPENCV_VERSION) {
    errors.push(
      'managed OpenCV must be pinned to ' + MANAGED_OPENCV_VERSION + ': ' + String(pkg.version),
    )
  }
  if (pkg.requirement !== MANAGED_OPENCV_PACKAGE + '==' + MANAGED_OPENCV_VERSION) {
    errors.push('managed OpenCV requirement mismatch')
  }
  if (pkg.license !== MANAGED_OPENCV_LICENSE) {
    errors.push('managed OpenCV license must be Apache-2.0')
  }
  if (pkg.proprietary !== false) errors.push('managed OpenCV must not be proprietary')
}

function validateNvidiaPackage(
  entry: ManagedRuntimeEntry,
  pkg: RuntimeLockPackage,
  errors: string[],
): void {
  if (entry.target !== 'cuda' || !pkg.name.toLowerCase().startsWith('nvidia-')) return
  if (pkg.proprietary !== true)
    errors.push('NVIDIA package must be marked proprietary: ' + pkg.name)
  if (pkg.license === 'MIT') errors.push('NVIDIA package must not be labeled MIT: ' + pkg.name)
}

function validateWheelFile(
  file: RuntimeLockFileEntry,
  pkg: RuntimeLockPackage,
  entry: ManagedRuntimeEntry,
  platforms: unknown[],
  coveredPlatforms: Set<string>,
  errors: string[],
): number {
  if (typeof file.filename !== 'string' || !file.filename.endsWith('.whl')) {
    errors.push('wheel filename invalid')
  }
  if (typeof file.sha256 !== 'string' || !SHA256.test(file.sha256)) {
    errors.push('wheel sha256 invalid: ' + String(file.filename))
  }
  let size = 0
  if (typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size <= 0) {
    errors.push('wheel size invalid: ' + String(file.filename))
  } else {
    size = file.size
  }
  if (file.kind !== 'wheel') errors.push('wheel kind must be wheel')
  if (typeof file.url !== 'string' || !OFFICIAL_FILE_URL.test(file.url)) {
    errors.push('wheel url must be official: ' + String(file.filename))
  }
  if (pkg.name === MANAGED_OPENCV_PACKAGE) {
    if (
      typeof file.filename === 'string' &&
      !file.filename.startsWith(
        MANAGED_OPENCV_PACKAGE.replace(/-/g, '_') + '-' + MANAGED_OPENCV_VERSION + '-',
      )
    ) {
      errors.push('managed OpenCV wheel filename/version mismatch: ' + file.filename)
    }
    if (typeof file.filename === 'string' && file.filename.includes('5.0.0.93')) {
      errors.push('managed OpenCV lock must not contain base 5.0.0.93 wheel')
    }
  }
  if (!Array.isArray(file.platforms) || file.platforms.length === 0) {
    errors.push('wheel platforms missing: ' + String(file.filename))
  } else {
    for (const platform of file.platforms) {
      if (!RUNTIME_PLATFORMS.includes(platform)) {
        errors.push('wheel platform invalid: ' + String(file.filename))
      } else if (!entry.platforms.includes(platform)) {
        errors.push('wheel platform not allowed for target: ' + String(file.filename))
      } else if (!platforms.includes(platform)) {
        errors.push('wheel platform not in lock platforms: ' + String(file.filename))
      } else {
        coveredPlatforms.add(platform)
      }
      if (
        pkg.name === MANAGED_OPENCV_PACKAGE &&
        platform === 'darwin-arm64' &&
        typeof file.filename === 'string' &&
        !file.filename.includes('macosx_15_0_arm64')
      ) {
        errors.push('managed OpenCV macOS arm64 wheel must be macosx_15_0_arm64')
      }
    }
  }
  return size
}

function validateLockPackage(
  pkg: RuntimeLockPackage,
  entry: ManagedRuntimeEntry,
  platforms: unknown[],
  expectedDirects: Map<string, RuntimeRequiredPackage>,
  foundDirects: Map<string, RuntimeLockPackage>,
  errors: string[],
): { totalBytes: number; directCount: number } {
  validateLockPackageFields(pkg, errors)
  const directCount = validateDirectPackage(pkg, expectedDirects, foundDirects, errors)
  validateManagedOpenCvPackage(pkg, errors)
  validateNvidiaPackage(entry, pkg, errors)
  const files = Array.isArray(pkg.files) ? pkg.files : []
  if (files.length === 0) errors.push('package has no wheel files: ' + String(pkg.name))
  const coveredPlatforms = new Set<string>()
  let totalBytes = 0
  for (const rawFile of files) {
    if (!isRecord(rawFile)) {
      errors.push('wheel file must be an object')
      continue
    }
    const file = rawFile as unknown as RuntimeLockFileEntry
    totalBytes += validateWheelFile(file, pkg, entry, platforms, coveredPlatforms, errors)
  }
  for (const platform of platforms) {
    if (!coveredPlatforms.has(String(platform))) {
      errors.push('package ' + String(pkg.name) + ' has no wheel for platform ' + String(platform))
    }
  }
  return { totalBytes, directCount }
}

export function validateRuntimeLock(
  lock: RuntimeLockFile,
  entry: ManagedRuntimeEntry,
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const rec = lock as unknown as Record<string, unknown>
  if (!isRecord(rec)) return { ok: false, errors: ['lock must be an object'] }
  if (rec.format !== RUNTIME_LOCK_FORMAT) errors.push('format must be ' + RUNTIME_LOCK_FORMAT)
  if (rec.schemaVersion !== RUNTIME_LOCK_SCHEMA_VERSION) errors.push('schemaVersion must be 1')
  if (rec.target !== entry.target) errors.push('target does not match catalog entry')
  if (rec.provider !== entry.provider) errors.push('provider does not match catalog entry')
  if (rec.supportLevel !== entry.supportLevel)
    errors.push('supportLevel does not match catalog entry')
  const platforms = validateLockPlatforms(rec, entry, errors)
  const packages = Array.isArray(rec.packages) ? rec.packages : []
  if (packages.length === 0) errors.push('packages must be non-empty')
  const expectedDirects = new Map(entry.requiredPackages.map((item) => [item.name, item]))
  const foundDirects = new Map<string, RuntimeLockPackage>()
  let totalBytes = 0
  let directCount = 0
  for (const rawPkg of packages) {
    if (!isRecord(rawPkg)) {
      errors.push('package must be an object')
      continue
    }
    const pkg = rawPkg as unknown as RuntimeLockPackage
    const checked = validateLockPackage(
      pkg,
      entry,
      platforms,
      expectedDirects,
      foundDirects,
      errors,
    )
    totalBytes += checked.totalBytes
    directCount += checked.directCount
  }
  for (const expected of entry.requiredPackages) {
    if (!foundDirects.has(expected.name)) {
      errors.push('missing required direct package: ' + expected.name)
    }
  }
  if (directCount !== entry.requiredPackages.length) {
    errors.push(
      'lock must contain exactly ' +
        String(entry.requiredPackages.length) +
        ' required direct packages',
    )
  }
  if (rec.estimatedCompressedBytes !== totalBytes) {
    errors.push('estimatedCompressedBytes must equal sum of locked wheel sizes')
  }
  if (rec.includesProprietary !== entry.includesProprietary) {
    errors.push('includesProprietary does not match catalog entry')
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}

export type ResolveRuntimeResult =
  | { ok: true; entry: ManagedRuntimeEntry; lock: RuntimeLockFile }
  | { ok: false; code: 'vision_runtime_unsupported' | 'vision_runtime_invalid'; message: string }

export function parseMacOsMajor(version: unknown): number | null {
  const match = String(version ?? '')
    .trim()
    .match(/^(\d+)(?:\.|$)/)
  if (!match) return null
  const major = Number(match[1])
  return Number.isSafeInteger(major) && major >= 0 ? major : null
}

export function macOsVersionSatisfiesMinimum(version: unknown): boolean {
  const major = parseMacOsMajor(version)
  return major !== null && major >= MANAGED_MACOS_MIN_MAJOR
}

export function minimumMacOsMajorForPlatform(platform: string): number | null {
  return platform === 'darwin-arm64' ? MANAGED_MACOS_MIN_MAJOR : null
}

export function resolveManagedRuntimeTarget(
  target: string,
  platform: string,
  options: { osVersion?: string } = {},
): ResolveRuntimeResult {
  const entry = CATALOG.find((item) => item.target === target)
  if (!entry) {
    return {
      ok: false,
      code: 'vision_runtime_unsupported',
      message: entryUnsupportedMessage(target, platform),
    }
  }
  if (
    !RUNTIME_PLATFORMS.includes(platform as RuntimePlatform) ||
    !entry.platforms.includes(platform as RuntimePlatform)
  ) {
    return {
      ok: false,
      code: 'vision_runtime_unsupported',
      message: entryUnsupportedMessage(target, platform),
    }
  }
  if (platform === 'darwin-arm64' && options.osVersion !== undefined) {
    if (!macOsVersionSatisfiesMinimum(options.osVersion)) {
      return {
        ok: false,
        code: 'vision_runtime_unsupported',
        message:
          'managed runtime target requires macOS ' +
          String(MANAGED_MACOS_MIN_MAJOR) +
          '+ arm64 (opencv-python-headless 5.1.0.95 wheel is macosx_15_0_arm64); got macOS ' +
          String(options.osVersion || 'unknown') +
          '; use the default OpenCV CPU path or a self-provided vision.venv/runtime',
      }
    }
  }
  const ref = entry.locks.find((item) => item.platform === platform || item.platform === '*')
  if (!ref) {
    return {
      ok: false,
      code: 'vision_runtime_unsupported',
      message: entryUnsupportedMessage(target, platform),
    }
  }
  let lock: RuntimeLockFile
  try {
    lock = readRuntimeLock(ref.file)
  } catch (error) {
    return {
      ok: false,
      code: 'vision_runtime_invalid',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  if (!lock.platforms.includes(platform as RuntimePlatform)) {
    return {
      ok: false,
      code: 'vision_runtime_invalid',
      message: 'runtime lock ' + ref.file + ' does not declare platform ' + platform,
    }
  }
  const checked = validateRuntimeLock(lock, entry)
  if (!checked.ok) {
    return {
      ok: false,
      code: 'vision_runtime_invalid',
      message: 'runtime lock is invalid: ' + checked.errors[0],
    }
  }
  return { ok: true, entry, lock }
}

function entryUnsupportedMessage(target: string, platform: string): string {
  return (
    'managed runtime target ' +
    JSON.stringify(target) +
    ' is not supported on platform ' +
    JSON.stringify(platform) +
    '; use the default OpenCV CPU path or a self-provided vision.venv/runtime'
  )
}
