import { describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import { createData } from '../../../src/surfaces/web/data.js'
import { bindDnn, DnnConfigSection } from '../../../src/surfaces/web/settings/dnn.js'
import { bindDnnCore } from '../../../src/surfaces/web/settings/dnn-core.js'
import { bindDnnFields } from '../../../src/surfaces/web/settings/dnn-fields.js'
import { bindDnnModals } from '../../../src/surfaces/web/settings/dnn-modals.js'
import { bindShell } from '../../../src/surfaces/web/settings/shell.js'
import {
  bindDnnRuntime,
  DnnRuntimePaths,
  runtimePathsModel,
} from '../../../src/surfaces/web/settings/dnn-runtime.js'

interface FakeElement {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function makeReact(seeds: unknown[] = []): {
  react: ReactLike
  created: FakeElement[]
  effects: Array<() => unknown>
} {
  let stateIndex = 0
  const created: FakeElement[] = []
  const effects: Array<() => unknown> = []
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      created.push(element)
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
    useState: (initial: unknown) => {
      const index = stateIndex++
      const value =
        index < seeds.length
          ? seeds[index]
          : typeof initial === 'function'
            ? (initial as () => unknown)()
            : initial
      return [value, () => {}]
    },
    useEffect: (fn: () => unknown) => {
      effects.push(fn)
    },
    useRef: (value: unknown) => ({ current: value }),
  }
  return { react: react as unknown as ReactLike, created, effects }
}

function textOf(value: unknown): string {
  const parts: string[] = []
  const walk = (item: unknown): void => {
    if (item === null || item === undefined) return
    if (typeof item === 'string' || typeof item === 'number') {
      parts.push(String(item))
      return
    }
    if (Array.isArray(item)) {
      item.forEach(walk)
      return
    }
    if (typeof item === 'object' && 'children' in item) {
      walk((item as FakeElement).children)
    }
  }
  walk(value)
  return parts.join(' ')
}

const catalog = {
  schemaVersion: 1,
  entries: [
    {
      target: 'cpu',
      package: 'onnxruntime',
      version: '1.30.0',
      provider: 'CPUExecutionProvider',
      supportLevel: 'verified',
      prerequisites: ['no GPU required'],
    },
    {
      target: 'cuda',
      package: 'onnxruntime-gpu',
      version: '1.30.0',
      provider: 'CUDAExecutionProvider',
      supportLevel: 'verified',
      prerequisites: ['NVIDIA CUDA 13.x + cuDNN 9.x'],
    },
    {
      target: 'directml',
      package: 'onnxruntime-directml',
      version: '1.24.4',
      provider: 'DmlExecutionProvider',
      supportLevel: 'candidate',
      prerequisites: ['Windows x64 AMD/DX12 candidate; unverified on AMD hardware'],
    },
  ],
}

describe('DNN settings three-path UI (task 6.3)', () => {
  it('shows default OpenCV CPU available without install plus managed targets and custom path', () => {
    const model = runtimePathsModel(null, { runtimeCatalog: catalog })
    expect(model.defaultPath.title).toContain('默认 OpenCV CPU')
    expect(model.defaultPath.available).toBe(true)
    expect(model.defaultPath.installRequired).toBe(false)
    expect(model.defaultPath.description).toMatch(/无需安装|不需要安装|直接可用/)
    expect(model.managedPath.targets.map((target) => target.target)).toEqual([
      'cpu',
      'cuda',
      'directml',
    ])
    const dml = model.managedPath.targets.find((target) => target.target === 'directml')!
    expect(dml.supportLevel).toBe('candidate')
    expect(dml.readyGreen).toBe(false)
    expect(dml.statusLabel).toMatch(/候选|待.*验证/)
    expect(textOf(model.intro)).toMatch(/默认 OpenCV CPU|三/)
    expect(model.byoPath.title).toMatch(/自备/)
    expect(model.byoPath.description).toMatch(/vision\.venv|高级/)
    expect(model.hardwareRecommendation).toMatch(/仅建议|不自动/)
  })

  it('recommends hardware but never auto-installs or marks candidate/pending as ready green', () => {
    const runtimeStatus = {
      schemaVersion: 1,
      targets: [
        {
          target: 'cpu',
          supportLevel: 'verified',
          ready: {
            installationId: 'cpu-1',
            provider: 'CPUExecutionProvider',
            verifiedAt: '2026-01-01T00:00:00Z',
          },
          history: [],
          installations: [],
        },
        {
          target: 'cuda',
          supportLevel: 'verified',
          ready: null,
          history: [],
          installations: [],
        },
        {
          target: 'directml',
          supportLevel: 'candidate',
          ready: {
            installationId: 'dml-1',
            provider: 'DmlExecutionProvider',
            verifiedAt: '2026-01-01T00:00:00Z',
          },
          history: [],
          installations: [],
        },
      ],
      jobs: {
        cuda: {
          jobId: 'job-cuda',
          target: 'cuda',
          status: 'running',
          stage: 'installing',
          progress: [],
        },
      },
    }
    const noGpu = runtimePathsModel(null, {
      runtimeCatalog: catalog,
      runtimeStatus,
      hardware: { gpu: false },
    })
    expect(noGpu.hardwareRecommendation).toMatch(/仅建议/)
    expect(noGpu.hardwareRecommendation).toMatch(/未检测到|CPU/)
    expect(noGpu.managedPath.targets.find((target) => target.target === 'cpu')!.readyGreen).toBe(
      true,
    )
    expect(noGpu.managedPath.targets.find((target) => target.target === 'cuda')!.readyGreen).toBe(
      false,
    )
    expect(
      noGpu.managedPath.targets.find((target) => target.target === 'cuda')!.statusLabel,
    ).toMatch(/安装|验证|未就绪/)
    const dml = noGpu.managedPath.targets.find((target) => target.target === 'directml')!
    expect(dml.readyGreen).toBe(false)
    expect(dml.statusLabel).toMatch(/候选|待.*验证/)

    const amd = runtimePathsModel(null, {
      runtimeCatalog: catalog,
      runtimeStatus,
      hardware: { gpu: true, vendor: 'AMD' },
    })
    expect(amd.hardwareRecommendation).toMatch(/DirectML|AMD/i)
    expect(amd.hardwareRecommendation).toMatch(/候选|未验证|仅建议/)
    const nvidia = runtimePathsModel(null, {
      runtimeCatalog: catalog,
      runtimeStatus,
      hardware: { gpu: true, vendor: 'NVIDIA' },
    })
    expect(nvidia.hardwareRecommendation).toMatch(/CUDA/i)
    expect(nvidia.hardwareRecommendation).toMatch(/仅建议/)
    expect(noGpu.managedPath.autoInstalled).toBe(false)
    expect(noGpu.managedPath.autoSelected).toBe(false)
  })

  it('renders all three paths as clickable/visible entries and preserves legacy apply/probe/rollback controls', () => {
    const { react, created } = makeReact()
    bindDnnRuntime(react)
    const view = DnnRuntimePaths({
      status: null,
      runtimeCatalog: catalog,
      runtimeStatus: null,
      hardware: { gpu: false },
    }) as unknown as FakeElement
    const text = textOf(view)
    expect(text).toContain('默认 OpenCV CPU')
    expect(text).toContain('托管 ONNX Runtime')
    expect(text).toContain('自备')
    expect(text).toContain('DirectML')
    expect(text).toContain('候选')
    expect(text).toMatch(/仅建议/)
    expect(text).toMatch(/不自动安装|不会自动安装|无需安装/)

    const data = createData()
    data.setPresenceRpc(async () => ({ ok: true, value: {} }))
    bindShell(react)
    bindDnnCore(react, data)
    bindDnnFields(react)
    bindDnnModals(react)
    bindDnn(react, data)
    const section = DnnConfigSection() as unknown as FakeElement
    const sectionText = textOf(section)
    expect(sectionText).toContain('保存并应用')
    expect(sectionText).toContain('检测可用性')
    expect(sectionText).toContain('回滚上一版')
    expect(created.length).toBeGreaterThan(0)
  })
})
