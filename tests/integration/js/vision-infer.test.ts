import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createVisionDispatch, deriveDnnStatus } from '../../../runtime/vision/dispatch.js'
import {
  type DnnConfigValues,
  createRuntimeConfigStore,
  writeRuntimeSnapshot,
} from '../../../runtime/vision/runtime-config.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { createPlanDispatch, type PlanDispatchDeps } from '../../../runtime/core/plan-dispatch.js'
import { HOST_LOCAL, READ_ONLY } from '../../../src/tools/op/read-only.js'

const DEFAULT_VALUES: DnnConfigValues = {
  dnn: false,
  python: '',
  venv: '',
  model: '',
  backend: 'opencv',
  device: 'cpu',
}

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function rec(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>
}

function validInferResult(): Record<string, unknown> {
  return {
    task: 'object_detection',
    model: {
      id: 'yolo26n',
      version: '8.4.0',
      format: 'onnx',
      adapter: { id: 'detect.yolo_end2end', version: 1 },
    },
    result: {
      detections: [{ class: 1, label: 'bicycle', confidence: 0.9, xyxy: [1, 2, 30, 40] }],
      count: 1,
      counters: { raw_candidates: 300, above_conf: 1, after_nms: 1 },
      nmsApplied: false,
      nmsSource: 'model',
    },
    execution: {
      backend: 'opencv',
      engine: 'opencv.dnn',
      target: 'cpu',
      device: 'cpu',
      provider: null,
      dtype: 'float32',
    },
    verification: { level: 'unverified', scope: 'execution only' },
    warnings: [],
    receipt: {
      revision: 1,
      elapsedMs: 3,
      rawOutput: { elements: 1800, bytes: 7200 },
      limits: { rawElements: 16777216, rawBytes: 67108864 },
    },
  }
}

function makeGateway(opts: { dnn?: boolean; models?: string[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vision-infer-int-'))
  dirs.push(dir)
  const values: DnnConfigValues = {
    ...DEFAULT_VALUES,
    ...(opts.dnn === undefined ? {} : { dnn: opts.dnn }),
    model: 'yolo26n',
  }
  writeRuntimeSnapshot(dir, {
    version: 1,
    revision: 1,
    updatedAt: new Date(0).toISOString(),
    values,
  })
  const store = createRuntimeConfigStore({ homeDir: dir, env: {} })
  store.reconcile({ workerRunning: false })
  const modelsDir = path.join(dir, 'vision', 'models')
  fs.mkdirSync(modelsDir, { recursive: true })
  for (const name of opts.models ?? ['yolo26n/model.onnx']) {
    const file = path.join(modelsDir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'fake-onnx')
  }
  const image = path.join(dir, 'shot.png')
  fs.writeFileSync(image, 'not-really-a-png')
  const calls: Array<{ op: string; args?: Record<string, unknown> }> = []
  const results: Record<string, unknown> = {
    infer: validInferResult(),
    detect: {
      detections: [{ class: 0, label: 'person', confidence: 0.91, xyxy: [1, 2, 30, 40] }],
      backend: 'opencv',
      device: { requested: 'cpu', used: 'cpu' },
      provider: 'cpu',
    },
  }
  const manager = {
    request: async (op: string, args?: Record<string, unknown>) => {
      calls.push({ op, args })
      return results[op] ?? {}
    },
    status: () => ({
      worker: {
        state: 'ready',
        pid: 1,
        startedAt: null,
        protocolVersion: 1,
        alive: true,
        restarts: 0,
        lastStartError: null,
        idleSince: null,
      },
      inFlight: 0,
    }),
    dnnStatus: () => deriveDnnStatus(store),
  }
  const vision = createVisionDispatch({
    homeDir: dir,
    sharedRoot: dir,
    store,
    manager: manager as never,
    cwd: () => dir,
    modelCacheTtlMs: 0,
  })
  const addonSend = vi.fn(async () => ({ result: 'LOOP {}' }))
  const deps: PlanDispatchDeps = {
    kernelBootstrap: 'K = 1',
    paths: createRuntimeEnv().paths,
    RENDER_FLAG_WSL: path.join(dir, 'render.flag'),
    RENDER_FLAG_WIN: path.join(dir, 'render-state.json'),
    RENDER_STALE_MS: 120000,
    addon: { send: addonSend } as unknown as PlanDispatchDeps['addon'],
    clearRenderFlag: vi.fn(() => true),
    loopBoard: vi.fn(async () => ({})),
    loopExport: vi.fn(async () => ({})),
    loopStart: vi.fn(async () => ({})),
    loopStatus: vi.fn(async () => null),
    loopStop: vi.fn(async () => ({})),
    planCallInner: vi.fn(async () => ({ ok: true })),
    readRenderFlag: vi.fn(() => ({ present: false, stale: false, ageMs: null, info: null })),
    visionOp: (op, payload) => vision.handle(op, payload),
  }
  const dispatch = createPlanDispatch(deps)
  return { dir, image, calls, results, dispatch, deps, addonSend, vision }
}

describe('vision_infer through existing Gateway/blender_op host-local path', () => {
  it('routes vision_infer and legacy vision_detect without addon, session or lease', async () => {
    expect(HOST_LOCAL.has('vision_infer')).toBe(true)
    expect(READ_ONLY.has('vision_infer')).toBe(true)
    expect(HOST_LOCAL.has('vision_detect')).toBe(true)
    const h = makeGateway({ dnn: true })
    const out = rec(
      await h.dispatch.planCall('vision_infer', {
        path: h.image,
        model: 'yolo26n',
        options: { conf: 0.4, maxDetections: 10 },
      }),
    )
    expect(out).toMatchObject({
      ok: true,
      op: 'vision_infer',
      configRevision: 1,
      task: 'object_detection',
      model: {
        id: 'yolo26n',
        version: '8.4.0',
        format: 'onnx',
        adapter: { id: 'detect.yolo_end2end', version: 1 },
      },
      execution: {
        backend: 'opencv',
        engine: 'opencv.dnn',
        target: 'cpu',
        device: 'cpu',
        provider: null,
        dtype: 'float32',
      },
      verification: { level: 'unverified' },
      warnings: [],
    })
    expect(rec(out.result)).toMatchObject({ nmsApplied: false, count: 1 })
    expect(h.calls[0]).toEqual({
      op: 'infer',
      args: { path: h.image, model: 'yolo26n', options: { conf: 0.4, maxDetections: 10 } },
    })
    expect(Object.keys(h.calls[0].args ?? {}).sort()).toEqual(['model', 'options', 'path'])
    expect(h.addonSend).not.toHaveBeenCalled()
    expect(h.deps.planCallInner).not.toHaveBeenCalled()

    const legacy = rec(
      await h.dispatch.planCall('vision_detect', { path: h.image, model: 'yolo26n' }),
    )
    expect(legacy).toMatchObject({
      ok: true,
      op: 'vision_detect',
      configRevision: 1,
      backend: 'opencv',
      provider: 'cpu',
      device: { requested: 'cpu', used: 'cpu' },
    })
    expect(rec(legacy).detections).toHaveLength(1)
    expect(h.calls[1]).toMatchObject({ op: 'detect' })
    expect(h.addonSend).not.toHaveBeenCalled()
    for (const forbidden of [
      'handle',
      'loadedHandle',
      'runtimeResolution',
      'runner',
      'blender',
      'lease',
      'session',
    ]) {
      expect(out).not.toHaveProperty(forbidden)
      expect(legacy).not.toHaveProperty(forbidden)
    }
  })

  it('needs no modeling prerequisite and preserves DNN gate errors without internal leaks', async () => {
    const h = makeGateway({ dnn: false })
    const out = rec(
      await h.dispatch.planCall('vision_infer', {
        path: h.image,
        model: 'yolo26n',
      }),
    )
    expect(out).toMatchObject({
      ok: false,
      op: 'vision_infer',
      stage: 'config',
      code: 'dnn_disabled',
      retryable: false,
    })
    expect(h.addonSend).not.toHaveBeenCalled()
    expect(h.deps.planCallInner).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(0)
    for (const forbidden of [
      'handle',
      'loadedHandle',
      'runtimeResolution',
      'runner',
      'blender',
      'lease',
      'session',
    ]) {
      expect(out).not.toHaveProperty(forbidden)
    }

    const enabled = makeGateway({ dnn: true })
    enabled.results.infer = { malformed: true }
    const malformed = rec(
      await enabled.dispatch.planCall('vision_infer', { path: enabled.image, model: 'yolo26n' }),
    )
    expect(malformed).toMatchObject({
      ok: false,
      op: 'vision_infer',
      stage: 'vision',
      code: 'vision_worker_failed',
    })
    expect(malformed).not.toHaveProperty('handle')
    expect(malformed).not.toHaveProperty('loadedHandle')
    expect(malformed).not.toHaveProperty('runtimeResolution')
  })
})
