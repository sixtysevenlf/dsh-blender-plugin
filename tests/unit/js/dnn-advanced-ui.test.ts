import { describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import {
  DnnAdvancedPanel,
  advancedApplyBlockReason,
  advancedRuntimeDiagnostics,
  bindDnnAdvanced,
  buildExecutionProfileDraft,
  executionProfileFromJson,
  profileOptionDiagnostics,
  validateExecutionProfileDraft,
} from '../../../src/surfaces/web/settings/dnn-advanced.js'

interface FakeElement {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function makeReact(): { react: ReactLike } {
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
  }
  return { react: react as unknown as ReactLike }
}

function textOf(value: unknown): string {
  const parts: string[] = []
  const walk = (entry: unknown): void => {
    if (entry === null || entry === undefined) return
    if (typeof entry === 'string' || typeof entry === 'number') {
      parts.push(String(entry))
      return
    }
    if (Array.isArray(entry)) {
      entry.forEach(walk)
      return
    }
    if (typeof entry === 'object' && 'children' in entry) {
      walk((entry as unknown as FakeElement).children)
    }
  }
  walk(value)
  return parts.join(' ')
}

describe('DNN advanced runtime/profile UI (task 6.7)', () => {
  it('validates all three executionProfile kinds and rejects structural errors without echoing option values', () => {
    const builtin = validateExecutionProfileDraft({
      schemaVersion: 1,
      kind: 'ort-builtin',
      provider: 'UnknownExecutionProvider',
      options: { enable_mem_pattern: true, threads: 4, mode: 'fast' },
    })
    expect(builtin.ok).toBe(true)
    expect(validateExecutionProfileDraft(null)).toMatchObject({ ok: true, value: null })
    expect(validateExecutionProfileDraft('')).toMatchObject({ ok: true, value: null })
    expect(
      validateExecutionProfileDraft({
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: 'C:/libs/vendor-ep.dll',
        registrationName: 'vendor',
        epName: 'VendorExecutionProvider',
        deviceSelector: { epVendor: 'Vendor', deviceType: 'GPU', ordinal: 0 },
        options: { arena: true },
      }).ok,
    ).toBe(true)
    expect(
      validateExecutionProfileDraft({
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CUDA',
      }).ok,
    ).toBe(true)
    const badCases: Array<[unknown, string]> = [
      [
        { schemaVersion: 2, kind: 'ort-builtin', provider: 'CPUExecutionProvider' },
        'schemaVersion',
      ],
      [
        { schemaVersion: 1, kind: 'ort-builtin', provider: 'CPUExecutionProvider', module: 'evil' },
        'unknown field',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-plugin',
          libraryPath: 'relative/vendor.dll',
          registrationName: 'r',
          epName: 'ep',
        },
        'libraryPath',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-plugin',
          libraryPath: 'https://example.com/vendor.dll',
          registrationName: 'r',
          epName: 'ep',
        },
        'libraryPath',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-plugin',
          libraryPath: 'C:/libs/../vendor.dll',
          registrationName: 'r',
          epName: 'ep',
        },
        'libraryPath',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'CPUExecutionProvider',
          options: { 'bad key': 'secretValue' },
        },
        'options has invalid key',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'CPUExecutionProvider',
          options: { count: Number.NaN },
        },
        'options.count',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'CPUExecutionProvider',
          options: { data: ['secretValue'] },
        },
        'options.data',
      ],
      [
        { schemaVersion: 1, kind: 'opencv', engine: 'opencv.dnn', backend: 'OpenCV', target: '' },
        'opencv.target',
      ],
      [{ schemaVersion: 1, kind: 'unknown', provider: 'CPUExecutionProvider' }, 'kind'],
    ]
    for (const [raw, needle] of badCases) {
      const result = validateExecutionProfileDraft(raw)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.message).toContain(needle)
        expect(result.message).not.toContain('secretValue')
      }
    }
    expect(validateExecutionProfileDraft('not-an-object').ok).toBe(false)
    expect(executionProfileFromJson('{bad json').ok).toBe(false)
    expect(executionProfileFromJson('   ')).toMatchObject({ ok: true, value: null })
    expect(
      executionProfileFromJson(
        JSON.stringify({
          schemaVersion: 1,
          kind: 'opencv',
          engine: 'opencv.dnn',
          backend: 'OpenCV',
          target: 'CPU',
        }),
      ).ok,
    ).toBe(true)
    expect(
      buildExecutionProfileDraft('opencv', {
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CUDA',
      }),
    ).toMatchObject({
      schemaVersion: 1,
      kind: 'opencv',
      engine: 'opencv.dnn',
      backend: 'OpenCV',
      target: 'CUDA',
    })
  })

  it('keeps Linux AMD and unknown providers visible and reports only option key/type summaries', () => {
    const diagnostics = advancedRuntimeDiagnostics(
      {
        saved: {
          vision: {
            python: 'C:/python',
            venv: 'C:/custom/venv',
            model: 'mobilenet',
            dnn: {
              backend: 'onnxruntime',
              device: 'gpu',
              executionProfile: {
                schemaVersion: 1,
                kind: 'ort-builtin',
                provider: 'UnknownExecutionProvider',
                options: { api_key: 'secretValue', threads: 4 },
              },
            },
          },
        },
        dnn: {
          runtime: {
            source: 'custom',
            backend: 'onnxruntime',
            engine: 'onnxruntime',
            target: null,
            device: { requested: 'gpu', used: null },
            provider: null,
            requestedProviders: ['UnknownExecutionProvider', 'ROCmExecutionProvider'],
            availableProviders: ['CPUExecutionProvider', 'ROCmExecutionProvider'],
            evidenceStage: 'advertised',
            verified: false,
            ready: true,
            profileKind: 'ort-builtin',
            version: '1.30.0',
          },
        },
        system: { platform: 'linux', arch: 'x64', gpuVendor: 'AMD' },
      },
      { version: '1.30.0', cv2Version: '5.0.0', validation: 'unverified' },
    )
    expect(diagnostics.backend).toBe('onnxruntime')
    expect(diagnostics.engine).toBe('onnxruntime')
    expect(diagnostics.version).toContain('1.30.0')
    expect(diagnostics.deviceUsed).toBeNull()
    expect(diagnostics.provider).toBeNull()
    expect(diagnostics.requestedProviders).toEqual([
      'UnknownExecutionProvider',
      'ROCmExecutionProvider',
    ])
    expect(diagnostics.availableProviders).toEqual([
      'CPUExecutionProvider',
      'ROCmExecutionProvider',
    ])
    expect(diagnostics.unknownProviders).toContain('ROCmExecutionProvider')
    expect(diagnostics.verificationLabel).not.toBe('已验证')
    expect(diagnostics.linuxAmdHint).toContain('Linux')
    expect(diagnostics.linuxAmdHint).toContain('AMD')
    expect(diagnostics.linuxAmdHint).toContain('自备')
    expect(diagnostics.verificationStage).toBeTruthy()
    const options = profileOptionDiagnostics({ api_key: 'secretValue', threads: 4, enabled: true })
    expect(options).toEqual([
      { key: 'api_key', type: 'string' },
      { key: 'threads', type: 'number' },
      { key: 'enabled', type: 'boolean' },
    ])
    expect(JSON.stringify(options)).not.toContain('secretValue')
    expect(JSON.stringify(diagnostics)).not.toContain('secretValue')
    expect(JSON.stringify(diagnostics).toLowerCase()).not.toContain('Bearer ')
  })

  it('renders editable self-provided plugin/cv2 entries without claiming managed verification', () => {
    const { react } = makeReact()
    bindDnnAdvanced(react)
    const text = textOf(
      DnnAdvancedPanel({
        status: {
          saved: {
            vision: {
              python: 'C:/python',
              venv: 'C:/custom/venv',
              model: 'mobilenet',
              dnn: {
                backend: 'onnxruntime',
                device: 'gpu',
                executionProfile: {
                  schemaVersion: 1,
                  kind: 'ort-builtin',
                  provider: 'UnknownExecutionProvider',
                },
              },
            },
          },
          dnn: {
            runtime: {
              source: 'custom',
              backend: 'onnxruntime',
              engine: 'onnxruntime',
              version: '1.30.0',
              device: { requested: 'gpu', used: null },
              provider: null,
              requestedProviders: ['UnknownExecutionProvider'],
              availableProviders: ['CPUExecutionProvider'],
              evidenceStage: 'configured',
              verified: false,
              ready: true,
            },
          },
          system: { platform: 'linux', gpuVendor: 'AMD' },
        },
        profile: {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'UnknownExecutionProvider',
          options: { api_key: 'secretValue', threads: 4 },
        },
        validationError: 'executionProfile.kind 无效',
      }) as unknown as FakeElement,
    )
    expect(text).toContain('高级自备 runtime')
    expect(text).toContain('Linux')
    expect(text).toContain('AMD')
    expect(text).toContain('UnknownExecutionProvider')
    expect(text).toContain('未验证')
    expect(text).toContain('ort-builtin')
    expect(text).toContain('ort-plugin')
    expect(text).toContain('opencv')
    expect(text).toContain('自备')
    expect(text).toContain('plugin')
    expect(text).toContain('cv2')
    expect(text).toContain('不声称托管验证')
    expect(text).toContain('api_key')
    expect(text).toContain('string')
    expect(text).toContain('executionProfile.kind 无效')
    expect(text).not.toContain('secretValue')
    expect(
      advancedApplyBlockReason({
        features: { dnn: true },
        vision: {
          python: '',
          venv: '',
          model: 'yolov5n',
          dnn: {
            backend: 'opencv',
            device: 'cpu',
            executionProfile: {
              schemaVersion: 1,
              kind: 'opencv',
              engine: 'opencv.dnn',
              backend: 'OpenCV',
              target: '',
            },
          },
        },
      }),
    ).toContain('opencv.target')
    expect(
      advancedApplyBlockReason({
        features: { dnn: true },
        vision: {
          python: '',
          venv: '',
          model: 'yolov5n',
          dnn: {
            backend: 'opencv',
            device: 'cpu',
            executionProfile: {
              schemaVersion: 1,
              kind: 'opencv',
              engine: 'opencv.dnn',
              backend: 'OpenCV',
              target: 'CUDA',
            },
          },
        },
      }),
    ).toBeNull()
  })
})
