import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { validateVisionModelEvidence } from '../../../scripts/check-vision-model-evidence.mjs'
import { PKG_ROOT } from '../../helpers/pkg'

const temporary: string[] = []

function tempJson(value: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-evidence-'))
  temporary.push(dir)
  const file = path.join(dir, 'evidence.json')
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
  return file
}

afterEach(() => {
  while (temporary.length) fs.rmSync(temporary.pop() as string, { recursive: true, force: true })
})

function baseUnverified(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'mobilenet-v2',
    version: '1.0.0',
    task: 'classification',
    adapter: { id: 'classification.topk', version: 1 },
    format: 'onnx',
    source: 'https://example.com/models/mobilenetv2.onnx',
    license: 'Apache-2.0',
    sha256: null,
    status: 'unverified',
    verifications: [],
    ...overrides,
  }
}

function environment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    os: 'win32',
    arch: 'x64',
    backend: 'opencv',
    engine: 'opencv.dnn',
    target: 'cpu',
    device: 'cpu',
    provider: null,
    dtype: 'float32',
    opencv: '5.0.0',
    onnxruntime: null,
    ...overrides,
  }
}

function reference(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runtime: 'onnxruntime',
    version: '1.30.0',
    tolerance: { top1Score: 1e-4 },
    actualDeviation: { top1Score: 2e-5 },
    inputSummary: 'fixed 224x224 RGB test image sha256:abc',
    resultSummary: 'top1 class 285 score 0.91',
    ...overrides,
  }
}

function baseVerified(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return baseUnverified({
    sha256: 'a'.repeat(64),
    status: 'verified',
    verifications: [{ environment: environment(), reference: reference() }],
    ...overrides,
  })
}

function document(models: Record<string, unknown>[]): Record<string, unknown> {
  return { schemaVersion: 1, models }
}

function errorsOf(value: unknown): string[] {
  const result = validateVisionModelEvidence(value) as { ok: boolean; errors: string[] }
  expect(result.ok).toBe(false)
  return result.errors
}

describe('vision model evidence schema', () => {
  it('accepts an empty skeleton and an unverified record', () => {
    expect(validateVisionModelEvidence({ schemaVersion: 1, models: [] })).toMatchObject({
      ok: true,
      errors: [],
    })
    expect(validateVisionModelEvidence(document([baseUnverified()]))).toMatchObject({
      ok: true,
      errors: [],
    })
  })

  it('accepts a complete verified record and scoped ORT records', () => {
    const ort = baseVerified({
      id: 'mobilenet-v2-ort',
      verifications: [
        {
          environment: environment({
            backend: 'onnxruntime',
            engine: 'onnxruntime',
            target: null,
            device: 'gpu:0',
            provider: 'CUDAExecutionProvider',
            onnxruntime: '1.30.0',
          }),
          reference: reference(),
        },
      ],
    })
    expect(validateVisionModelEvidence(document([baseVerified(), ort]))).toMatchObject({
      ok: true,
      errors: [],
    })
  })

  it('rejects missing required fields, unknown fields and invalid identifiers', () => {
    const missing = { ...baseUnverified() } as Record<string, unknown>
    delete missing.task
    expect(errorsOf(document([missing])).join('\n')).toContain('task')
    expect(errorsOf({ schemaVersion: 2, models: [] }).join('\n')).toContain('schemaVersion')
    expect(errorsOf({ schemaVersion: 1, models: [], extra: true }).join('\n')).toContain('extra')
    expect(errorsOf(document([baseUnverified({ extra: true })])).join('\n')).toContain('extra')
    expect(errorsOf(document([baseUnverified({ id: '../escape' })])).join('\n')).toContain('id')
    expect(errorsOf(document([baseUnverified({ status: 'maybe' })])).join('\n')).toContain('status')
  })

  it('rejects duplicate model ids', () => {
    const result = errorsOf(
      document([baseUnverified(), baseUnverified({ version: '2.0.0' })]),
    ).join('\n')
    expect(result).toContain('duplicate')
  })

  it('rejects malformed or missing hashes', () => {
    expect(errorsOf(document([baseVerified({ sha256: 'not-a-sha' })])).join('\n')).toContain(
      'sha256',
    )
    expect(errorsOf(document([baseVerified({ sha256: null })])).join('\n')).toContain('sha256')
    expect(errorsOf(document([baseVerified({ sha256: 'A'.repeat(64) })])).join('\n')).toContain(
      'sha256',
    )
  })

  it('rejects verified records missing environment or tolerance evidence', () => {
    const noVerification = baseVerified({ verifications: [] })
    expect(errorsOf(document([noVerification])).join('\n')).toContain('verification')

    const missingEnvironment = baseVerified({
      verifications: [{ environment: { os: 'win32' }, reference: reference() }],
    })
    expect(errorsOf(document([missingEnvironment])).join('\n')).toContain('environment')

    const missingTolerance = baseVerified({
      verifications: [{ environment: environment(), reference: reference({ tolerance: {} }) }],
    })
    expect(errorsOf(document([missingTolerance])).join('\n')).toContain('tolerance')

    const missingReference = baseVerified({
      verifications: [
        {
          environment: environment(),
          reference: reference({ runtime: '' }),
        },
      ],
    })
    expect(errorsOf(document([missingReference])).join('\n')).toContain('reference')
  })

  it('rejects pseudo evidence whose deviation exceeds tolerance or violates provider rules', () => {
    const overTolerance = baseVerified({
      verifications: [
        {
          environment: environment(),
          reference: reference({
            tolerance: { top1Score: 1e-4 },
            actualDeviation: { top1Score: 2e-4 },
          }),
        },
      ],
    })
    expect(errorsOf(document([overTolerance])).join('\n')).toContain('actualDeviation')

    const missingDeviation = baseVerified({
      verifications: [
        {
          environment: environment(),
          reference: reference({
            tolerance: { top1Score: 1e-4 },
            actualDeviation: {},
          }),
        },
      ],
    })
    expect(errorsOf(document([missingDeviation])).join('\n')).toContain('actualDeviation')

    const opencvWithProvider = baseVerified({
      verifications: [
        {
          environment: environment({ provider: 'CPUExecutionProvider' }),
          reference: reference(),
        },
      ],
    })
    expect(errorsOf(document([opencvWithProvider])).join('\n')).toContain('provider')

    const ortWithoutProvider = baseVerified({
      verifications: [
        {
          environment: environment({
            backend: 'onnxruntime',
            engine: 'onnxruntime',
            target: null,
            provider: null,
            onnxruntime: '1.30.0',
          }),
          reference: reference(),
        },
      ],
    })
    expect(errorsOf(document([ortWithoutProvider])).join('\n')).toContain('provider')
  })
})

describe('check-vision-model-evidence CLI', () => {
  const script = path.join(PKG_ROOT, 'scripts/check-vision-model-evidence.mjs')

  it('validates the checked-in evidence and fails --require-verified without verified records', () => {
    const plain = spawnSync(process.execPath, [script], { cwd: PKG_ROOT, encoding: 'utf8' })
    expect(plain.status, plain.stderr).toBe(0)
    const required = spawnSync(
      process.execPath,
      [script, '--file', tempJson(document([baseUnverified()])), '--require-verified'],
      { cwd: PKG_ROOT, encoding: 'utf8' },
    )
    expect(required.status).not.toBe(0)
    expect(required.stderr).toContain('verified')
  })

  it('passes --require-verified with a valid verified record and fails invalid files', () => {
    const valid = spawnSync(
      process.execPath,
      [script, '--file', tempJson(document([baseVerified()])), '--require-verified'],
      { cwd: PKG_ROOT, encoding: 'utf8' },
    )
    expect(valid.status, valid.stderr).toBe(0)

    const invalid = spawnSync(
      process.execPath,
      [script, '--file', tempJson(document([baseVerified({ sha256: 'bad' })]))],
      { cwd: PKG_ROOT, encoding: 'utf8' },
    )
    expect(invalid.status).not.toBe(0)
    expect(invalid.stderr).toContain('sha256')
  })
})
