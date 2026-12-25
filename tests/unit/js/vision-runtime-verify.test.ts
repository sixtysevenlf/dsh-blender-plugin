import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  expectedProviderFor,
  verifyManagedRuntime,
  type RuntimeSmokeSuccess,
  type RuntimeVerifyCommandResult,
} from '../../../runtime/vision/runtime-verify.js'

const MODEL_SHA = 'a'.repeat(64)

function successBody(overrides: Partial<RuntimeSmokeSuccess> = {}): RuntimeSmokeSuccess {
  return {
    ok: true,
    target: 'cpu',
    provider: 'CPUExecutionProvider',
    actualProviders: ['CPUExecutionProvider'],
    availableProviders: ['CPUExecutionProvider'],
    ortVersion: '1.30.0',
    opencvVersion: '5.1.0.95',
    cv2Version: '5.1.0',
    numpyVersion: '2.4.6',
    finite: true,
    outputs: [1.5, 1.0],
    modelSha256: MODEL_SHA,
    modelBytes: 120,
    strictFallbackDisabled: true,
    limitations: [],
    ...overrides,
  }
}

function fakeRunner(
  impl: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => RuntimeVerifyCommandResult | Promise<RuntimeVerifyCommandResult>,
) {
  const calls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = []
  return {
    calls,
    run: (command: string, args: string[], options: Record<string, unknown> = {}) => {
      calls.push({ command, args, options })
      return impl(command, args, options)
    },
  }
}

describe('managed runtime verifier (task 5.5)', () => {
  it('maps targets to expected providers and rejects unsupported targets', async () => {
    expect(expectedProviderFor('cpu')).toBe('CPUExecutionProvider')
    expect(expectedProviderFor('cuda')).toBe('CUDAExecutionProvider')
    expect(expectedProviderFor('directml')).toBe('DmlExecutionProvider')
    const runner = fakeRunner(() => ({ exitCode: 0, stdout: '{}', stderr: '' }))
    const bad = await verifyManagedRuntime({
      target: 'rocm',
      python: 'C:/rt/python.exe',
      runner: runner.run,
    })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.code).toBe('vision_runtime_unsupported')
    expect(runner.calls).toHaveLength(0)
  })

  it('runs generated tiny ONNX smoke in the target interpreter and accepts real CPU output', async () => {
    const runner = fakeRunner(() => ({
      exitCode: 0,
      stdout: JSON.stringify(successBody()),
      stderr: 'ignored progress',
    }))
    const result = await verifyManagedRuntime({
      target: 'cpu',
      python: 'C:/rt/runtimes/cpu/1/python.exe',
      runner: runner.run,
      env: {
        PATH: 'C:/Windows/System32',
        SYSTEMROOT: 'C:/Windows',
        OPENAI_API_KEY: 'sk-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
      },
      timeoutMs: 5000,
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.provider).toBe('CPUExecutionProvider')
      expect(result.verification.scope).toBe('runtime-smoke')
      expect(result.outputs).toEqual([1.5, 1.0])
      expect(result.modelSha256).toBe(MODEL_SHA)
      expect(result.opencvVersion).toBe('5.1.0.95')
      expect(result.numpyVersion).toBe('2.4.6')
      expect(result.verification.opencvVersion).toBe('5.1.0.95')
      expect(result.verification.numpyVersion).toBe('2.4.6')
    }
    expect(runner.calls).toHaveLength(1)
    const call = runner.calls[0]
    expect(call.command).toBe('C:/rt/runtimes/cpu/1/python.exe')
    expect(call.args).toContain('-B')
    expect(call.args.some((arg) => arg.endsWith('runtime_smoke.py'))).toBe(true)
    expect(call.args).toContain('--target')
    expect(call.args[call.args.indexOf('--target') + 1]).toBe('cpu')
    expect(call.args[call.args.indexOf('--expected-opencv-version') + 1]).toBe('5.1.0.95')
    expect(call.args[call.args.indexOf('--expected-numpy-version') + 1]).toBe('2.4.6')
    expect(call.args[call.args.indexOf('--expected-ort-version') + 1]).toBe('1.30.0')
    expect(call.options.timeoutMs).toBe(5000)
    const env = call.options.env as Record<string, string>
    expect(env.PATH).toBe('C:/Windows/System32')
    expect(env.SYSTEMROOT).toBe('C:/Windows')
    expect(JSON.stringify(env)).not.toContain('sk-secret')
    expect(JSON.stringify(env)).not.toContain('aws-secret')
    expect(call.args.join(' ')).not.toMatch(/\.onnx/i)
  })

  it('passes target-specific ORT expected versions derived from catalog/lock and accepts DirectML 1.24.4', async () => {
    const runner = fakeRunner(() => ({
      exitCode: 0,
      stdout: JSON.stringify(
        successBody({
          target: 'directml',
          provider: 'DmlExecutionProvider',
          actualProviders: ['DmlExecutionProvider'],
          availableProviders: ['DmlExecutionProvider'],
          ortVersion: '1.24.4',
        }),
      ),
      stderr: '',
    }))
    const result = await verifyManagedRuntime({
      target: 'directml',
      python: 'C:/rt/runtimes/directml/1/python.exe',
      runner: runner.run,
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.ortVersion).toBe('1.24.4')
      expect(result.verification.ortVersion).toBe('1.24.4')
      expect(result.provider).toBe('DmlExecutionProvider')
      expect(result.opencvVersion).toBe('5.1.0.95')
      expect(result.numpyVersion).toBe('2.4.6')
    }
    expect(runner.calls).toHaveLength(1)
    const args = runner.calls[0].args
    expect(args[args.indexOf('--target') + 1]).toBe('directml')
    expect(args[args.indexOf('--expected-opencv-version') + 1]).toBe('5.1.0.95')
    expect(args[args.indexOf('--expected-numpy-version') + 1]).toBe('2.4.6')
    expect(args[args.indexOf('--expected-ort-version') + 1]).toBe('1.24.4')
  })

  it('rejects ORT version from another target for CPU/CUDA/DirectML', async () => {
    for (const [target, body, expectedVersion] of [
      ['cpu', successBody({ ortVersion: '1.24.4' }), '1.30.0'],
      [
        'cuda',
        successBody({
          target: 'cuda',
          provider: 'CUDAExecutionProvider',
          actualProviders: ['CUDAExecutionProvider'],
          availableProviders: ['CUDAExecutionProvider'],
          ortVersion: '1.24.4',
        }),
        '1.30.0',
      ],
      [
        'directml',
        successBody({
          target: 'directml',
          provider: 'DmlExecutionProvider',
          actualProviders: ['DmlExecutionProvider'],
          availableProviders: ['DmlExecutionProvider'],
          ortVersion: '1.30.0',
        }),
        '1.24.4',
      ],
    ] as const) {
      const result = await verifyManagedRuntime({
        target,
        python: 'C:/rt/python.exe',
        runner: fakeRunner(() => ({ exitCode: 0, stdout: JSON.stringify(body), stderr: '' })).run,
      })
      expect(result.ok, target).toBe(false)
      if (!result.ok) {
        expect(result.details.reason).toBe('version_mismatch')
        expect(result.details.field).toBe('ortVersion')
        expect(result.details.expectedVersion).toBe(expectedVersion)
        expect(result.details.actualVersion).toBe(body.ortVersion)
      }
    }
  })

  it('preserves target expected/actual version diagnostics from smoke failures', async () => {
    const result = await verifyManagedRuntime({
      target: 'directml',
      python: 'C:/rt/python.exe',
      runner: fakeRunner(() => ({
        exitCode: 0,
        stdout: JSON.stringify({
          ok: false,
          code: 'vision_runtime_verify_failed',
          stage: 'verify',
          target: 'directml',
          message: 'managed runtime smoke failed: ort_version_mismatch',
          details: {
            reason: 'ort_version_mismatch',
            field: 'ortVersion',
            expectedVersion: '1.24.4',
            actualVersion: '1.30.0',
            message: 'ortVersion mismatch',
          },
        }),
        stderr: '',
      })).run,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('vision_runtime_verify_failed')
      expect(result.details.reason).toBe('ort_version_mismatch')
      expect(result.details.field).toBe('ortVersion')
      expect(result.details.expectedVersion).toBe('1.24.4')
      expect(result.details.actualVersion).toBe('1.30.0')
    }
  })

  it('rejects CPU session success for CUDA/DirectML and never treats advertised lists as verified', async () => {
    const cpuForCuda = await verifyManagedRuntime({
      target: 'cuda',
      python: 'C:/rt/python.exe',
      runner: fakeRunner(() => ({
        exitCode: 0,
        stdout: JSON.stringify(
          successBody({
            target: 'cuda',
            actualProviders: ['CPUExecutionProvider'],
            availableProviders: ['CPUExecutionProvider', 'CUDAExecutionProvider'],
          }),
        ),
        stderr: '',
      })).run,
    })
    expect(cpuForCuda.ok).toBe(false)
    if (!cpuForCuda.ok) {
      expect(cpuForCuda.code).toBe('vision_runtime_verify_failed')
      expect(cpuForCuda.details.expectedProvider).toBe('CUDAExecutionProvider')
      expect(cpuForCuda.details.actualProviders).toEqual(['CPUExecutionProvider'])
      expect(cpuForCuda.details.reason).toBe('provider_mismatch')
    }
    const dmlForCuda = await verifyManagedRuntime({
      target: 'directml',
      python: 'C:/rt/python.exe',
      runner: fakeRunner(() => ({
        exitCode: 0,
        stdout: JSON.stringify(
          successBody({
            target: 'directml',
            provider: 'CPUExecutionProvider',
            actualProviders: ['CPUExecutionProvider'],
          }),
        ),
        stderr: '',
      })).run,
    })
    expect(dmlForCuda.ok).toBe(false)
    if (!dmlForCuda.ok) expect(dmlForCuda.details.reason).toBe('provider_mismatch')
  })

  it('fails on missing native libs, non-json/exit errors, nonfinite output or malformed metadata', async () => {
    const native = await verifyManagedRuntime({
      target: 'cuda',
      python: 'C:/rt/python.exe',
      runner: fakeRunner(() => ({
        exitCode: 0,
        stdout: JSON.stringify({
          ok: false,
          code: 'vision_runtime_verify_failed',
          target: 'cuda',
          details: {
            reason: 'session_failed',
            message: 'libcudnn missing SECRET_TOKEN=ghp_secret',
          },
        }),
        stderr: '',
      })).run,
    })
    expect(native.ok).toBe(false)
    if (!native.ok) {
      expect(native.code).toBe('vision_runtime_verify_failed')
      expect(native.details.reason).toBe('session_failed')
      expect(JSON.stringify(native)).not.toContain('SECRET_TOKEN')
      expect(JSON.stringify(native)).not.toContain('ghp_secret')
    }

    for (const [body, expectedReason] of [
      [successBody({ finite: false }), 'nonfinite_output'],
      [successBody({ outputs: [Number.NaN, 1] }), 'nonfinite_output'],
      [successBody({ modelSha256: 'short' }), 'invalid_smoke_result'],
      [successBody({ opencvVersion: '' }), 'invalid_smoke_result'],
      [successBody({ numpyVersion: undefined as unknown as string }), 'invalid_smoke_result'],
      [successBody({ ortVersion: '' }), 'invalid_smoke_result'],
      [successBody({ opencvVersion: '5.0.0.93' }), 'version_mismatch'],
      [successBody({ numpyVersion: '2.3.0' }), 'version_mismatch'],
      [successBody({ ortVersion: '1.29.0' }), 'version_mismatch'],
      [
        successBody({
          target: 'cuda',
          actualProviders: ['CUDAExecutionProvider'],
          provider: 'CUDAExecutionProvider',
        }),
        'target_mismatch',
      ],
    ] as const) {
      const result = await verifyManagedRuntime({
        target: 'cpu',
        python: 'C:/rt/python.exe',
        runner: fakeRunner(() => ({ exitCode: 0, stdout: JSON.stringify(body), stderr: '' })).run,
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.details.reason).toBe(expectedReason)
    }

    const nonzero = await verifyManagedRuntime({
      target: 'cpu',
      python: 'C:/rt/python.exe',
      runner: fakeRunner(() => ({
        exitCode: 7,
        stdout: JSON.stringify(successBody()),
        stderr: 'crash',
      })).run,
    })
    expect(nonzero.ok).toBe(false)
    if (!nonzero.ok) expect(nonzero.details.reason).toBe('smoke_exit_nonzero')

    const garbage = await verifyManagedRuntime({
      target: 'cpu',
      python: 'C:/rt/python.exe',
      runner: fakeRunner(() => ({ exitCode: 0, stdout: 'not-json', stderr: '' })).run,
    })
    expect(garbage.ok).toBe(false)

    for (const reason of [
      'cv2_import_failed',
      'preprocess_failed',
      'opencv_version_missing',
      'numpy_version_mismatch',
    ]) {
      const failed = await verifyManagedRuntime({
        target: 'cpu',
        python: 'C:/rt/python.exe',
        runner: fakeRunner(() => ({
          exitCode: 0,
          stdout: JSON.stringify({
            ok: false,
            code: 'vision_runtime_verify_failed',
            stage: 'verify',
            target: 'cpu',
            message: 'managed runtime smoke failed: ' + reason,
            details: { reason },
          }),
          stderr: '',
        })).run,
      })
      expect(failed.ok, reason).toBe(false)
      if (!failed.ok) {
        expect(failed.code).toBe('vision_runtime_verify_failed')
        expect(failed.details.reason).toBe(reason)
      }
    }

    const missingRunner = await verifyManagedRuntime({
      target: 'cpu',
      python: 'C:/rt/python.exe',
      runner: fakeRunner(() => {
        throw new Error('spawn failed TOKEN=abc')
      }).run,
    })
    expect(missingRunner.ok).toBe(false)
    if (!missingRunner.ok) {
      expect(missingRunner.code).toBe('vision_runtime_verify_failed')
      expect(JSON.stringify(missingRunner)).not.toContain('TOKEN=abc')
    }
    expect(fs.existsSync(path.resolve('runtime/vision/worker/smoke.onnx'))).toBe(false)
  })
})
