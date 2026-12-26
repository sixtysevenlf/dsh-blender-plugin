import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createEmptyRuntimeState,
  publishReadyPointer,
  readRuntimeInstallState,
  runtimeInstallStatePath,
  upsertInstallationRecord,
  validateRuntimeInstallState,
  writeRuntimeInstallState,
} from '../../../runtime/vision/runtime-state.js'
import {
  auditRuntimeDistributionAssets,
  auditRuntimeNotices,
  RUNTIME_NOTICES_RELATIVE_PATH,
} from '../../../runtime/vision/runtime-notices.js'

const roots: string[] = []
function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-branch-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('runtime install state validation/error branches', () => {
  it('rejects malformed state/pointer/installation records', () => {
    const base = { schemaVersion: 1, updatedAt: '2026-01-01T00:00:00Z' }
    expect(validateRuntimeInstallState(null).ok).toBe(false)
    expect(validateRuntimeInstallState({ ...base, targets: [] }).ok).toBe(false)
    expect(validateRuntimeInstallState({ ...base, targets: { cpu: 'bad' } }).ok).toBe(false)
    expect(validateRuntimeInstallState({ ...base, targets: { cpu: { ready: 42 } } }).ok).toBe(false)
    expect(
      validateRuntimeInstallState({
        ...base,
        targets: {
          cpu: {
            ready: {
              installationId: 'id',
              directory: '/d',
              python: '/p',
              provider: 'CPUExecutionProvider',
              engine: 'onnxruntime',
              verifiedAt: '2026-01-01T00:00:00Z',
              target: 'cuda',
              supportLevel: 'bad',
            },
          },
        },
      }).ok,
    ).toBe(false)
    expect(
      validateRuntimeInstallState({
        ...base,
        targets: {
          cpu: {
            ready: {
              installationId: 'a/b',
              directory: '/d',
              python: '/p',
              provider: 'CPUExecutionProvider',
              engine: 'onnxruntime',
              verifiedAt: '2026-01-01T00:00:00Z',
              ortVersion: '',
            },
            history: [
              {
                installationId: 'h1',
                directory: '/d',
                python: '/p',
                provider: 'CPUExecutionProvider',
                engine: 'onnxruntime',
                verifiedAt: '2026-01-01T00:00:00Z',
              },
            ],
          },
        },
      }).ok,
    ).toBe(false)
    expect(
      validateRuntimeInstallState({
        ...base,
        targets: { cpu: { history: 'bad', installations: [] } },
      }).ok,
    ).toBe(false)
    expect(
      validateRuntimeInstallState({
        ...base,
        targets: {
          cpu: {
            installations: {
              inst1: 'bad',
              inst2: {
                installationId: 'other',
                target: 'cpu',
                status: 'bad',
                directory: '/d',
                stage: 's',
                startedAt: 't',
                finishedAt: 5,
                ortVersion: '',
              },
            },
          },
        },
      }).ok,
    ).toBe(false)
  })

  it('handles unreadable/invalid state files, unwritable roots, and invalid records', () => {
    const root = tempRoot()
    const file = runtimeInstallStatePath(root)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{bad json', 'utf8')
    expect(readRuntimeInstallState(root).ok).toBe(false)
    fs.rmSync(file)
    fs.mkdirSync(file)
    const unreadable = readRuntimeInstallState(root)
    expect(unreadable.ok).toBe(false)
    fs.rmSync(file, { recursive: true })

    const fileRoot = path.join(root, 'not-a-dir')
    fs.writeFileSync(fileRoot, 'x')
    expect(writeRuntimeInstallState(fileRoot, createEmptyRuntimeState()).ok).toBe(false)

    const state = createEmptyRuntimeState('2026-01-01T00:00:00Z')
    expect(() =>
      publishReadyPointer(state, {
        installationId: 'id',
        directory: '/d',
        python: '/p',
        provider: 'CPUExecutionProvider',
        engine: 'onnxruntime',
        verifiedAt: '2026-01-01T00:00:00Z',
        target: 'rocm',
      } as never),
    ).toThrow()
    expect(() =>
      upsertInstallationRecord(state, {
        installationId: 'id',
        target: 'rocm',
        directory: '/d',
        status: 'staged',
        stage: 'staging',
        startedAt: 't',
      } as never),
    ).toThrow()
  })
})

describe('runtime notices audit branch coverage', () => {
  it('reports missing/invalid required notice details', () => {
    const base = fs.readFileSync(path.resolve(RUNTIME_NOTICES_RELATIVE_PATH), 'utf8')
    expect(auditRuntimeNotices('').ok).toBe(false)
    const mutations = [
      base.replaceAll(
        'https://pypi.org/project/opencv-python-headless/5.1.0.95/',
        'https://example.com',
      ),
      base.replaceAll('Self-contained managed venv', 'managed venv'),
      base.replaceAll('locked NumPy ', 'NumPy '),
      base.replaceAll('Direct OpenCV package', 'Direct OpenCV package [proprietary]'),
      base.replaceAll('sustained engineering', 'component'),
      base.replaceAll('candidate', 'status').replaceAll('unverified', 'status'),
      base.replaceAll('1.30.0', '1.0.0'),
      base + '\nall components are MIT; legally approved; verified on AMD',
    ]
    for (const text of mutations) {
      const result = auditRuntimeNotices(text)
      expect(result.ok).toBe(false)
    }
    const exe = auditRuntimeDistributionAssets(['runtime/vision/tool.exe'])
    expect(exe.ok).toBe(false)
    if (!exe.ok) expect(exe.violations[0]).toContain('tool.exe')
  })
})
