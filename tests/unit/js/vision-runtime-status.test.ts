import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  type DnnConfigValues,
  DEFAULT_DNN_VALUES,
  createRuntimeConfigStore,
  writeRuntimeSnapshot,
} from '../../../runtime/vision/runtime-config.js'
import { createVisionDispatch, deriveDnnStatus } from '../../../runtime/vision/dispatch.js'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function rec(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>
}

function harness(values: Partial<DnnConfigValues>, shared?: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-status-home-'))
  const sharedRoot = shared ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-status-shared-'))
  dirs.push(home, sharedRoot)
  const full: DnnConfigValues = { ...DEFAULT_DNN_VALUES, dnn: true, ...values }
  writeRuntimeSnapshot(home, {
    version: 1,
    revision: 1,
    updatedAt: 'x',
    values: full,
  })
  const store = createRuntimeConfigStore({ homeDir: home, env: {} })
  store.reconcile({ workerRunning: false })
  const dispatch = createVisionDispatch({
    homeDir: home,
    sharedRoot,
    store,
    cwd: () => home,
    modelCacheTtlMs: 0,
  })
  return { home, sharedRoot, store, dispatch }
}

function readyState(sharedRoot: string, target = 'cpu'): void {
  const file = path.join(sharedRoot, 'vision', 'runtime-install-state.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      targets: {
        [target]: {
          ready: {
            installationId: 'managed-' + target + '-1',
            directory: path.join(sharedRoot, 'vision', 'runtimes', target, '1'),
            python: path.join(sharedRoot, 'vision', 'runtimes', target, '1', 'python.exe'),
            provider: target === 'cpu' ? 'CPUExecutionProvider' : 'CUDAExecutionProvider',
            engine: 'onnxruntime',
            verifiedAt: '2026-01-01T00:00:00Z',
          },
        },
      },
    }),
  )
}

describe('vision_status runtime projection (tasks 4.5/4.6)', () => {
  it('projects default OpenCV CPU without claiming verified provider', async () => {
    const h = harness({ backend: 'opencv', device: 'cpu', venv: '' })
    const out = rec(await h.dispatch.handle('vision_status'))
    const dnn = rec(out.dnn)
    const runtime = rec(dnn.runtime)
    expect(runtime).toMatchObject({
      source: 'default-opencv',
      backend: 'opencv',
      engine: 'opencv.dnn',
      target: 'cpu',
      device: { requested: 'cpu', used: 'cpu' },
      provider: null,
      requestedProviders: [],
      availableProviders: [],
      evidenceStage: 'configured',
      verified: false,
      ready: true,
      profileKind: null,
    })
    expect(rec(dnn.device)).toMatchObject({ requested: 'cpu', used: 'cpu', provider: null })
  })

  it('keeps custom priority, opencv profile and unknown ORT provider verbatim', async () => {
    const ort = harness(
      {
        backend: 'onnxruntime',
        device: 'gpu',
        venv: 'C:/custom/venv',
        runtime: 'cuda',
        executionProfile: {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'UnknownExecutionProvider',
        },
      },
      undefined,
    )
    const ortStatus = rec(rec(rec(await ort.dispatch.handle('vision_status')).dnn).runtime)
    expect(ortStatus).toMatchObject({
      source: 'custom',
      backend: 'onnxruntime',
      engine: 'onnxruntime',
      target: null,
      managedTarget: 'cuda',
      device: { requested: 'gpu', used: null },
      provider: null,
      requestedProviders: ['UnknownExecutionProvider'],
      availableProviders: [],
      evidenceStage: 'configured',
      verified: false,
      profileKind: 'ort-builtin',
      ready: true,
    })

    const cv = harness({
      backend: 'opencv',
      device: 'cpu',
      venv: 'C:/custom/venv',
      executionProfile: {
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CUDA',
      },
    })
    const cvStatus = rec(rec(rec(await cv.dispatch.handle('vision_status')).dnn).runtime)
    expect(cvStatus).toMatchObject({
      source: 'custom',
      backend: 'opencv',
      engine: 'opencv.dnn',
      target: 'CUDA',
      provider: null,
      profileKind: 'opencv',
      ready: true,
    })
    expect(rec(cvStatus.device)).toMatchObject({ requested: 'cpu', used: 'CUDA' })

    const libDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plugin-lib-'))
    dirs.push(libDir)
    const lib = path.join(libDir, 'vendor.dll')
    fs.writeFileSync(lib, 'fake')
    const plugin = harness({
      backend: 'onnxruntime',
      device: 'gpu',
      venv: 'C:/custom/venv',
      executionProfile: {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: lib,
        registrationName: 'reg',
        epName: 'VendorExecutionProvider',
      },
    })
    const pluginStatus = rec(rec(rec(await plugin.dispatch.handle('vision_status')).dnn).runtime)
    expect(pluginStatus).toMatchObject({
      source: 'custom',
      profileKind: 'ort-plugin',
      requestedProviders: ['VendorExecutionProvider'],
      provider: null,
      verified: false,
      ready: true,
    })
  })

  it('reports managed runtime only when a ready pointer exists and gates on it', async () => {
    const h = harness({
      backend: 'onnxruntime',
      device: 'cpu',
      venv: '',
      runtime: 'cpu',
    })
    const notReady = rec(rec(rec(await h.dispatch.handle('vision_status')).dnn).runtime)
    expect(notReady).toMatchObject({
      source: 'managed-runtime',
      managedTarget: 'cpu',
      provider: null,
      requestedProviders: [],
      ready: false,
      reason: 'vision_runtime_not_ready',
      verified: false,
    })
    const modelsDir = path.join(h.sharedRoot, 'vision', 'models')
    fs.mkdirSync(modelsDir, { recursive: true })
    fs.writeFileSync(path.join(modelsDir, 'm.onnx'), 'fake')
    const image = path.join(h.home, 'shot.png')
    fs.writeFileSync(image, 'not-an-image')
    const blocked = rec(await h.dispatch.handle('vision_infer', { path: image, model: 'm' }))
    expect(blocked).toMatchObject({
      ok: false,
      op: 'vision_infer',
      stage: 'config',
      code: 'vision_runtime_not_ready',
    })

    readyState(h.sharedRoot, 'cpu')
    const ready = rec(rec(rec(await h.dispatch.handle('vision_status')).dnn).runtime)
    expect(ready).toMatchObject({
      source: 'managed-runtime',
      managedTarget: 'cpu',
      provider: null,
      requestedProviders: ['CPUExecutionProvider'],
      ready: true,
      verified: false,
      installationId: 'managed-cpu-1',
      managed: {
        target: 'cpu',
        installationId: 'managed-cpu-1',
        provider: 'CPUExecutionProvider',
        verifiedAt: '2026-01-01T00:00:00Z',
      },
    })
  })

  it('does not report unexecuted OpenCV profile or invalid device as ready', async () => {
    const invalid = harness({ backend: 'opencv', device: 'gpu', venv: '' })
    const status = rec(rec(rec(await invalid.dispatch.handle('vision_status')).dnn).runtime)
    expect(status).toMatchObject({
      source: 'default-opencv',
      device: { requested: 'gpu', used: null },
      provider: null,
      ready: false,
      reason: 'dnn_device_unavailable',
      verified: false,
    })
    expect(deriveDnnStatus(invalid.store).backend).toBe('opencv')
  })
})
