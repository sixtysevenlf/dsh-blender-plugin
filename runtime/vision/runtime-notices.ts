/**
 * Auditable third-party runtime notices + distribution asset guard (task 5.4).
 *
 * Notices are generated from the fixed runtime catalog and lock files so every
 * managed target's exact versions, official sources, license links, proprietary
 * components and manual-review marker stay in sync. This is not legal advice
 * and does not replace human review before release.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  readRuntimeLock,
  runtimeCatalog,
  type ManagedRuntimeEntry,
  type RuntimeLockFile,
  type RuntimeLockPackage,
} from './runtime-catalog.js'

export const RUNTIME_NOTICES_RELATIVE_PATH = 'runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md'
export const MANUAL_REVIEW_MARKER_ZH = '人工复核'
export const MANUAL_REVIEW_MARKER_EN = 'MANUAL REVIEW REQUIRED'
export const CUDA_EULA_URL = 'https://docs.nvidia.com/cuda/eula/index.html'
export const CUDNN_EULA_URL =
  'https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html'

const TARGET_LABELS: Record<string, string> = {
  cpu: 'CPU',
  cuda: 'CUDA (Windows x64 / Linux x86_64 NVIDIA)',
  directml: 'DirectML (Windows x64 AMD/DX12 candidate)',
}

function locksFor(entry: ManagedRuntimeEntry): RuntimeLockFile[] {
  return entry.locks.map((ref) => readRuntimeLock(ref.file))
}

function allPackages(locks: readonly RuntimeLockFile[]): RuntimeLockPackage[] {
  const byKey = new Map<string, RuntimeLockPackage>()
  for (const lock of locks) {
    for (const pkg of lock.packages) {
      const key = pkg.name + '@' + pkg.version
      if (!byKey.has(key)) byKey.set(key, pkg)
    }
  }
  return [...byKey.values()].sort((left, right) => {
    if (left.direct !== right.direct) return left.direct ? -1 : 1
    return left.name.localeCompare(right.name)
  })
}

function pushRuntimeNoticesHeader(lines: string[]): void {
  lines.push('# Third-Party Runtime Notices / 第三方运行时通知')
  lines.push('')
  lines.push(
    '> ' +
      MANUAL_REVIEW_MARKER_ZH +
      '（' +
      MANUAL_REVIEW_MARKER_EN +
      '）：本文件由固定 runtime catalog / lock 自动生成，发布前必须人工复核许可、版本、链接与商标/条款表述；它不是最终法律结论，也不代替用户接受任何第三方条款。',
  )
  lines.push(
    '> Manual review required: generated from the pinned runtime catalog/locks; verify licenses, versions and links before release. This is not a legal conclusion and does not accept third-party terms on behalf of the user.',
  )
  lines.push('')
  lines.push(
    'The plugin package ships only code, JSON locks, documentation and notice metadata — no ONNX Runtime/NVIDIA/DirectML wheels, native DLLs, GPU drivers or model weights.',
  )
  lines.push('')
}

function pushTargetOverview(
  entry: ManagedRuntimeEntry,
  packages: readonly RuntimeLockPackage[],
  totalBytes: number,
  lines: string[],
): void {
  lines.push('## ' + (TARGET_LABELS[entry.target] ?? entry.target))
  lines.push('')
  lines.push('- Target: `' + entry.target + '`')
  lines.push('- Support level: `' + entry.supportLevel + '`')
  lines.push('- Provider: `' + entry.provider + '`')
  const opencv = packages.find((pkg) => pkg.name === entry.opencvPackage)
  lines.push(
    '- Direct ORT package: `' +
      entry.package +
      (entry.extras.length ? '[' + entry.extras.join(',') + ']' : '') +
      '==' +
      entry.version +
      '`',
  )
  lines.push('- Direct ORT license: ' + entry.license + ' — ' + entry.licenseUrl)
  lines.push(
    '- Direct OpenCV package (required top-level, self-contained): `' +
      entry.opencvPackage +
      '==' +
      entry.opencvVersion +
      '` — license: ' +
      entry.opencvLicense +
      ' — ' +
      entry.opencvLicenseUrl +
      ' — source: ' +
      (opencv?.source ?? 'missing'),
  )
  const numpy = packages.find((pkg) => pkg.name === 'numpy')
  lines.push(
    '- Self-contained managed venv: cv2 `' +
      entry.opencvPackage +
      '==' +
      entry.opencvVersion +
      '` + locked NumPy ' +
      (numpy?.version ?? 'missing') +
      ' + target ORT `' +
      entry.package +
      '==' +
      entry.version +
      '`',
  )
  lines.push('- Lock files: ' + entry.locks.map((ref) => '`' + ref.file + '`').join(', '))
  lines.push(
    '- Locked compressed download (largest platform lock): ' +
      String(totalBytes) +
      ' bytes (~' +
      (totalBytes / (1024 * 1024 * 1024)).toFixed(2) +
      ' GiB)',
  )
  lines.push('- Platforms: ' + entry.platforms.join(', '))
  lines.push('- Includes proprietary components: ' + String(entry.includesProprietary))
  if (entry.proprietaryComponents.length) {
    lines.push('- Proprietary components: ' + entry.proprietaryComponents.join('; '))
  }
  lines.push('- Prerequisites / boundaries:')
  for (const item of entry.prerequisites) lines.push('  - ' + item)
  lines.push('')
}

function pushPackageList(packages: readonly RuntimeLockPackage[], lines: string[]): void {
  lines.push('### Packages and wheel licenses')
  lines.push('')
  for (const pkg of packages) {
    const marker = pkg.direct ? ' (direct)' : ''
    const prop = pkg.proprietary ? ' [proprietary]' : ''
    lines.push(
      '- `' +
        pkg.requirement +
        '`' +
        marker +
        prop +
        ' — license: ' +
        pkg.license +
        ' — ' +
        pkg.licenseUrl +
        ' — source: ' +
        pkg.source,
    )
  }
  lines.push('')
}

function pushCpuLicenseTerms(entry: ManagedRuntimeEntry, lines: string[]): void {
  lines.push(
    '- ONNX Runtime (`onnxruntime==' +
      entry.version +
      '`) is MIT-licensed. `opencv-python-headless==' +
      entry.opencvVersion +
      '` is a separate direct package under Apache-2.0 (OpenCV license: ' +
      entry.opencvLicenseUrl +
      '); NumPy and the remaining transitive Python dependencies keep their own licenses listed above (numpy BSD-3-Clause, flatbuffers Apache-2.0, packaging Apache-2.0 OR BSD-2-Clause, protobuf BSD-3-Clause).',
  )
  lines.push(
    '- Self-contained managed venv includes cv2 ' +
      entry.opencvVersion +
      '/NumPy/target ORT; no GPU driver, CUDA, cuDNN or proprietary runtime component is part of the CPU target.',
  )
}

function pushCudaLicenseTerms(entry: ManagedRuntimeEntry, lines: string[]): void {
  lines.push(
    '- ONNX Runtime (`onnxruntime-gpu[cuda,cudnn]==' +
      entry.version +
      '`) is MIT-licensed, while `opencv-python-headless==' +
      entry.opencvVersion +
      '` is a separate direct package under Apache-2.0 (' +
      entry.opencvLicenseUrl +
      '); the NVIDIA CUDA/cuDNN runtime libraries are separate proprietary components under their own terms and are not MIT.',
  )
  lines.push('- NVIDIA CUDA Toolkit EULA: ' + CUDA_EULA_URL)
  lines.push('- NVIDIA cuDNN SLA/EULA: ' + CUDNN_EULA_URL)
  lines.push(
    '- cuDNN metadata note: nvidia-cudnn-cu13 package metadata has no SPDX declared (SPDX metadata is empty / no SPDX declared); this notice does not invent an SPDX identifier and points to the NVIDIA cuDNN SLA/EULA instead.',
  )
  lines.push(
    '- CUDA 13.x / cuDNN 9.x compatibility and the matching NVIDIA driver are user prerequisites; the plugin does not bundle, download or install GPU drivers or TensorRT SDK, and does not accept NVIDIA terms for the user.',
  )
  lines.push(
    '- Supported only on Windows x64 and Linux x86_64 with compatible NVIDIA hardware; no AMD/Intel/ARM GPU promise is made.',
  )
}

function pushDirectMlLicenseTerms(entry: ManagedRuntimeEntry, lines: string[]): void {
  lines.push(
    '- ONNX Runtime (`onnxruntime-directml==' +
      entry.version +
      '`) is MIT-licensed, while `opencv-python-headless==' +
      entry.opencvVersion +
      '` is a separate direct package under Apache-2.0 (' +
      entry.opencvLicenseUrl +
      '). The bundled DirectML.dll / sustained engineering component is a Microsoft proprietary component under Microsoft terms; it is not covered by ONNX Runtime MIT.',
  )
  lines.push(
    '- Support level is candidate only: AMD/DX12 hardware validation is unverified; the installable experimental candidate must not be shown as ready/verified for AMD hardware until real AMD hardware evidence exists.',
  )
  lines.push(
    '- Windows x64 with DirectX 12 is required; no ROCm/MIGraphX/OpenVINO/TensorRT/QNN/Apple GPU managed target is offered.',
  )
}

function pushTargetLicenseTerms(entry: ManagedRuntimeEntry, lines: string[]): void {
  lines.push('### Target-specific license terms / 条款说明')
  lines.push('')
  if (entry.target === 'cpu') {
    pushCpuLicenseTerms(entry, lines)
  } else if (entry.target === 'cuda') {
    pushCudaLicenseTerms(entry, lines)
  } else {
    pushDirectMlLicenseTerms(entry, lines)
  }
}

function pushManualReviewChecklist(lines: string[]): void {
  lines.push('## Manual review checklist / 人工复核项')
  lines.push('')
  lines.push(
    '- [ ] Verify every version, official source URL, wheel hash and license link against the lock files.',
  )
  lines.push(
    '- [ ] Confirm NVIDIA/CUDA/cuDNN and DirectML proprietary terms are not described as MIT and cuDNN has no invented SPDX identifier.',
  )
  lines.push(
    '- [ ] Confirm no wheel, DLL, driver or model weight is published in the npm/extension artifact.',
  )
  lines.push(
    '- [ ] Confirm DirectML remains candidate/unverified on AMD until real AMD evidence is recorded.',
  )
  lines.push('')
}

export function renderRuntimeNotices(): string {
  const lines: string[] = []
  pushRuntimeNoticesHeader(lines)
  for (const entry of runtimeCatalog()) {
    const locks = locksFor(entry)
    const packages = allPackages(locks)
    const totalBytes = Math.max(...locks.map((lock) => lock.estimatedCompressedBytes))
    pushTargetOverview(entry, packages, totalBytes, lines)
    pushPackageList(packages, lines)
    pushTargetLicenseTerms(entry, lines)
    lines.push('')
  }
  pushManualReviewChecklist(lines)
  return lines.join('\n')
}

export function auditRuntimeNotices(text: string): { ok: boolean; errors: string[] } {
  const errors: string[] = []
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, errors: ['notices text is empty'] }
  }
  if (!text.includes(MANUAL_REVIEW_MARKER_ZH) || !text.includes(MANUAL_REVIEW_MARKER_EN)) {
    errors.push('manual review marker missing')
  }
  const sections = new Map<string, string>()
  const parts = text.split(/^## /m)
  for (const part of parts) {
    for (const entry of runtimeCatalog()) {
      const title = TARGET_LABELS[entry.target] ?? entry.target
      if (part.startsWith(title + '\n')) sections.set(entry.target, part)
    }
  }
  if (/opencv-python-headless==5\.0\.0\.93/.test(text)) {
    errors.push('notice must not pin base OpenCV 5.0.0.93')
  }
  for (const entry of runtimeCatalog()) {
    const locks = locksFor(entry)
    const packages = allPackages(locks)
    const requirement =
      entry.package +
      (entry.extras.length ? '[' + entry.extras.join(',') + ']' : '') +
      '==' +
      entry.version
    if (!text.includes(requirement)) errors.push('missing direct requirement: ' + requirement)
    if (!text.includes(entry.licenseUrl))
      errors.push('missing direct license URL for ' + entry.target)
    const section = sections.get(entry.target) ?? ''
    if (!section) errors.push('missing target section: ' + entry.target)
    const opencvRequirement = entry.opencvPackage + '==' + entry.opencvVersion
    if (!section.includes(opencvRequirement)) {
      errors.push(
        'missing required OpenCV direct package for ' + entry.target + ': ' + opencvRequirement,
      )
    }
    if (!section.includes(entry.opencvLicense)) {
      errors.push('missing OpenCV license for ' + entry.target + ': ' + entry.opencvLicense)
    }
    if (!section.includes(entry.opencvLicenseUrl)) {
      errors.push('missing OpenCV license URL for ' + entry.target)
    }
    if (
      !section.includes(
        'https://pypi.org/project/opencv-python-headless/' + entry.opencvVersion + '/',
      )
    ) {
      errors.push('missing OpenCV official source for ' + entry.target)
    }
    if (!section.includes('Self-contained managed venv')) {
      errors.push('missing self-contained managed venv statement for ' + entry.target)
    }
    const numpyPkg = packages.find((pkg) => pkg.name === 'numpy')
    if (numpyPkg && !section.includes('locked NumPy ' + numpyPkg.version)) {
      errors.push('missing locked NumPy version for ' + entry.target + ': ' + numpyPkg.version)
    }
    const opencvLine = section.split(/\r?\n/).find((line) => line.includes('Direct OpenCV package'))
    if (opencvLine && opencvLine.includes('[proprietary]')) {
      errors.push('OpenCV must not be marked proprietary for ' + entry.target)
    }
    for (const pkg of packages) {
      if (!text.includes(pkg.name)) errors.push('missing package: ' + pkg.name)
      if (!text.includes(pkg.version)) errors.push('missing version for ' + pkg.name)
      if (!text.includes(pkg.licenseUrl)) errors.push('missing license URL for ' + pkg.name)
    }
    if (entry.target === 'cpu') {
      if (!text.includes('MIT')) errors.push('CPU missing MIT statement')
    } else if (entry.target === 'cuda') {
      if (!text.includes(CUDA_EULA_URL)) errors.push('CUDA EULA link missing')
      if (!text.includes(CUDNN_EULA_URL)) errors.push('cuDNN EULA/SLA link missing')
      if (!/CUDA 13/.test(text)) errors.push('CUDA 13 prerequisite missing')
      if (!/cuDNN 9/.test(text)) errors.push('cuDNN 9 prerequisite missing')
      if (!/no SPDX declared|SPDX metadata (is )?(empty|blank)|未声明 SPDX/i.test(text)) {
        errors.push('cuDNN empty SPDX statement missing')
      }
      const cudnnLine = text.split(/\r?\n/).find((line) => line.includes('nvidia-cudnn-cu13'))
      if (cudnnLine && /\bMIT\b/.test(cudnnLine)) {
        errors.push('cuDNN package must not be labeled MIT')
      }
    } else if (entry.target === 'directml') {
      if (!text.includes('DirectML.dll')) errors.push('DirectML component missing')
      if (!/sustained engineering/i.test(text))
        errors.push('DirectML sustained engineering note missing')
      if (!/AMD/i.test(text)) errors.push('DirectML AMD scope missing')
      if (!/candidate|unverified/i.test(text))
        errors.push('DirectML candidate/unverified note missing')
    }
  }
  if (!text.includes('onnxruntime') || !text.includes('1.30.0')) {
    errors.push('onnxruntime 1.30.0 missing')
  }
  if (/all components are MIT|整套[^\n]*MIT/i.test(text))
    errors.push('notice collapses all components to MIT')
  if (/\blegally approved|法律结论：已通过|\bverified on AMD/i.test(text)) {
    errors.push('notice overstates legal/hardware verification')
  }
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors }
}

const FORBIDDEN_ASSET =
  /\.(whl|dll|so|dylib|onnx|tflite|pb|pt|pth|safetensors|sys|ko|cubin|fatbin)$/i

export function auditRuntimeDistributionAssets(files: readonly string[]): {
  ok: boolean
  violations: string[]
} {
  const violations: string[] = []
  for (const file of files) {
    const normalized = String(file).replaceAll('\\', '/')
    if (FORBIDDEN_ASSET.test(normalized)) {
      violations.push('forbidden runtime binary/weight in distribution: ' + normalized)
    } else if (/^runtime\/vision\/.*\.exe$/i.test(normalized)) {
      violations.push('forbidden executable in runtime/vision: ' + normalized)
    }
  }
  return violations.length === 0 ? { ok: true, violations: [] } : { ok: false, violations }
}

export function runtimeNoticesPath(): string {
  const candidates = [
    fileURLToPath(new URL('./assets/THIRD_PARTY_RUNTIME_NOTICES.md', import.meta.url)),
    fileURLToPath(
      new URL('../../../runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md', import.meta.url),
    ),
  ]
  const found = candidates.find((candidate) => fs.existsSync(candidate))
  return found ?? path.resolve(RUNTIME_NOTICES_RELATIVE_PATH)
}
