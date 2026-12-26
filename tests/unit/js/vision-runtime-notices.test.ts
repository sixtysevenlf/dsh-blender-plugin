import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  auditRuntimeDistributionAssets,
  auditRuntimeNotices,
  renderRuntimeNotices,
  RUNTIME_NOTICES_RELATIVE_PATH,
} from '../../../runtime/vision/runtime-notices.js'
import { readRuntimeLock } from '../../../runtime/vision/runtime-catalog.js'

const NOTICES_PATH = path.resolve(RUNTIME_NOTICES_RELATIVE_PATH)

function lockText(filename: string): string {
  return JSON.stringify(readRuntimeLock(filename))
}

describe('managed runtime third-party notices and distribution guard (task 5.3)', () => {
  it('renders a deterministic notice file matching the checked-in asset and catalog locks', () => {
    expect(fs.existsSync(NOTICES_PATH)).toBe(true)
    const asset = fs.readFileSync(NOTICES_PATH, 'utf8')
    expect(renderRuntimeNotices().trim()).toBe(asset.trim())
    const checked = auditRuntimeNotices(asset)
    if (!checked.ok) expect(checked.errors.join('; ')).toBe('')
    expect(checked.ok).toBe(true)
  })

  it('separates ORT MIT from NVIDIA/CUDA/cuDNN terms and does not invent cuDNN SPDX', () => {
    const text = fs.readFileSync(NOTICES_PATH, 'utf8')
    expect(text).toContain('onnxruntime')
    expect(text).toContain('1.30.0')
    expect(text).toContain('MIT')
    expect(text).toContain('https://github.com/microsoft/onnxruntime/blob/main/LICENSE')
    expect(text).toContain('onnxruntime-gpu[cuda,cudnn]==1.30.0')
    expect(text).toContain('CUDA 13')
    expect(text).toContain('cuDNN 9')
    expect(text).toMatch(/NVIDIA/i)
    expect(text).toMatch(/CUDA Toolkit EULA|docs\.nvidia\.com\/cuda\/eula/)
    expect(text).toMatch(/cuDNN.*(EULA|SLA)|docs\.nvidia\.com\/deeplearning\/cudnn/)
    expect(text).toMatch(/no SPDX declared|SPDX metadata (is )?(empty|blank)|未声明 SPDX/i)
    expect(text.split('\n').find((line) => line.includes('nvidia-cudnn-cu13'))).not.toMatch(
      /\bMIT\b/i,
    )
    expect(text).not.toMatch(/all components are MIT|整套.*MIT/i)
    expect(text).toContain('onnxruntime-directml==1.24.4')
    expect(text).toContain('DirectML.dll')
    expect(text).toMatch(/sustained engineering/i)
    expect(text).toMatch(/AMD/i)
    expect(text).toMatch(/candidate|unverified/i)
    expect(text).toMatch(/人工复核|MANUAL REVIEW REQUIRED/)
    expect(text).toContain('opencv-python-headless==5.1.0.95')
    expect(text).toContain('Apache-2.0')
    expect(text).toContain('https://github.com/opencv/opencv/blob/5.x/LICENSE')
    expect(text).toContain('https://pypi.org/project/opencv-python-headless/5.1.0.95/')
    expect(
      text
        .split('\n')
        .filter((line) => line.includes('opencv-python-headless==5.1.0.95'))
        .every((line) => !line.includes('[proprietary]')),
    ).toBe(true)
    expect(text).not.toContain('5.0.0.93')
    expect(text).toMatch(
      /self-contained managed venv: onnxruntime 1\.30\.0 \+ opencv-python-headless 5\.1\.0\.95 \+ locked NumPy 2\.4\.6/i,
    )
    const cuda = readRuntimeLock('cuda-windows-x64.json')
    const nvidia = cuda.packages.filter((pkg) => pkg.name.startsWith('nvidia-'))
    expect(nvidia.length).toBeGreaterThan(0)
    for (const pkg of nvidia) {
      expect(text).toContain(pkg.name)
      expect(text).toContain(pkg.version)
      expect(text).toContain(pkg.licenseUrl)
    }
    expect(text).toContain('DirectML.dll')
    expect(lockText('directml-windows-x64.json')).toContain('candidate')
    expect(text).not.toMatch(/\blegally approved|法律结论：已通过|\bverified on AMD/i)
  })

  it('fails notice audit when a target/license/manual-review marker is missing or cuDNN SPDX is fabricated', () => {
    const base = fs.readFileSync(NOTICES_PATH, 'utf8')
    expect(auditRuntimeNotices(base.replaceAll('人工复核', '省略')).ok).toBe(false)
    expect(auditRuntimeNotices(base.replace(/onnxruntime-directml/g, 'removed')).ok).toBe(false)
    expect(
      auditRuntimeNotices(
        base
          .replace(/no SPDX declared/gi, 'SPDX: MIT')
          .replace(/SPDX metadata (is )?(empty|blank)/gi, 'SPDX: MIT'),
      ).ok,
    ).toBe(false)
    expect(
      auditRuntimeNotices(base.replace(/docs\.nvidia\.com\/cuda\/eula/gi, 'https://example.com'))
        .ok,
    ).toBe(false)
    expect(
      auditRuntimeNotices(
        base.replace(/https:\/\/github\.com\/microsoft\/onnxruntime\/blob\/main\/LICENSE/g, ''),
      ).ok,
    ).toBe(false)
    expect(
      auditRuntimeNotices(
        base.replaceAll('opencv-python-headless==5.1.0.95', 'opencv-python-headless==5.0.0.93'),
      ).ok,
    ).toBe(false)
    expect(
      auditRuntimeNotices(
        base.replaceAll('https://github.com/opencv/opencv/blob/5.x/LICENSE', 'https://example.com'),
      ).ok,
    ).toBe(false)
    expect(auditRuntimeNotices(base.replaceAll('Apache-2.0', 'MIT')).ok).toBe(false)
  })

  it('distribution asset audit rejects wheels, native runtime libraries, drivers and model weights', () => {
    const allowed = [
      'lib/runtime/vision/runtime-catalog.js',
      'runtime/vision/runtime-locks/cpu.json',
      RUNTIME_NOTICES_RELATIVE_PATH,
      'runtime/vision/worker/probe.py',
      'vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe',
      'blender/addon/dsh_blender_bridge.zip',
    ]
    const ok = auditRuntimeDistributionAssets(allowed)
    if (!ok.ok) expect(ok.violations.join('; ')).toBe('')
    expect(ok.ok).toBe(true)

    for (const bad of [
      'runtime/vision/cache/onnxruntime-1.30.0-cp311-cp311-win_amd64.whl',
      'runtime/vision/vendor/onnxruntime.dll',
      'runtime/vision/vendor/libonnxruntime.so',
      'runtime/vision/vendor/libonnxruntime.dylib',
      'runtime/vision/models/model.onnx',
      'runtime/vision/models/model.tflite',
      'runtime/vision/models/model.pb',
      'runtime/vision/models/model.pt',
      'runtime/vision/models/model.safetensors',
      'runtime/vision/vendor/nvcuda.dll',
      'runtime/vision/vendor/nvml.sys',
      'runtime/vision/vendor/nvidia.ko',
      'runtime/vision/vendor/kernel.cubin',
    ]) {
      const result = auditRuntimeDistributionAssets([...allowed, bad])
      expect(result.ok, bad).toBe(false)
      expect(result.violations.length).toBeGreaterThan(0)
    }
  })
})
