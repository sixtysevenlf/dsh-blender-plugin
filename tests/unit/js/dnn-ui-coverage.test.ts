import { describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import {
  DnnAdvancedPanel,
  advancedRuntimeDiagnostics,
  bindDnnAdvanced,
  buildExecutionProfileDraft,
  profileDiagnostics,
  validateExecutionProfileDraft,
} from '../../../src/surfaces/web/settings/dnn-advanced.js'
import {
  DnnFeedback,
  DnnStatusDetails,
  bindDnnFields,
} from '../../../src/surfaces/web/settings/dnn-fields.js'
import {
  DnnRuntimeJobDetails,
  bindDnnModals,
} from '../../../src/surfaces/web/settings/dnn-modals.js'
import { bindShell } from '../../../src/surfaces/web/settings/shell.js'

interface El {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function makeReact(): ReactLike {
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const el = { type, props, children }
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return el
    },
  }
  return react as unknown as ReactLike
}

function elements(root: unknown): El[] {
  const out: El[] = []
  const walk = (value: unknown): void => {
    if (value === null || value === undefined) return
    if (Array.isArray(value)) {
      value.forEach(walk)
      return
    }
    if (typeof value === 'object' && 'type' in value) {
      const el = value as El
      out.push(el)
      walk(el.children)
    }
  }
  walk(root)
  return out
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
    if (typeof item === 'object' && 'children' in item) walk((item as El).children)
  }
  walk(value)
  return parts.join(' ')
}

function findByField(root: unknown, field: string): El | undefined {
  return elements(root).find((el) => el.props?.['data-profile-field'] === field)
}

describe('DNN settings render/validation branches', () => {
  it('renders complete status details, all feedback kinds, and redacted runtime job details', () => {
    const react = makeReact()
    bindDnnFields(react)
    bindDnnModals(react)
    bindShell(react)

    const configured = DnnStatusDetails({
      status: {
        config: {
          activeRevision: 2,
          pendingRevision: 3,
          previousRevision: null,
          previous: { revision: 1 },
          waitingFor: { op: 'visual' },
        },
        gateway: { reachable: false },
        models: { modelsDir: '/models', onnxCount: 2 },
        dnn: {
          runtime: {
            source: 'custom',
            backend: 'onnxruntime',
            engine: 'onnxruntime',
            target: null,
            provider: null,
            device: { used: null },
            verified: false,
            evidenceStage: 'configured',
          },
        },
      },
    })
    const configuredText = textOf(configured)
    expect(configuredText).toContain('active revision 2')
    expect(configuredText).toContain('pending revision 3')
    expect(configuredText).toContain('上一版 revision 1')
    expect(configuredText).toContain('等待 visual')
    expect(configuredText).toContain('Gateway 未运行')
    expect(configuredText).toContain('/models')
    expect(configuredText).toContain('provider null')
    expect(configuredText).toContain('未执行')
    expect(configuredText).toContain('验证 未验证')

    const verified = DnnStatusDetails({
      status: {
        runtime: {
          backend: 'opencv',
          engine: 'opencv.dnn',
          target: 'cpu',
          provider: 'CPUExecutionProvider',
          device: { used: 'cpu' },
          verified: true,
          evidenceStage: 'verified',
        },
      },
    })
    const verifiedText = textOf(verified)
    expect(verifiedText).toContain('target cpu')
    expect(verifiedText).toContain('provider CPUExecutionProvider')
    expect(verifiedText).toContain('device.used cpu')
    expect(verifiedText).toContain('验证 已验证')
    expect(DnnStatusDetails({ status: {} })).toBeNull()

    expect(DnnFeedback({ feedback: null })).toBeNull()
    expect(textOf(DnnFeedback({ feedback: { kind: 'error', text: 'bad' } }))).toContain('bad')
    expect(textOf(DnnFeedback({ feedback: { kind: 'ok', text: 'good' } }))).toContain('good')
    expect(textOf(DnnFeedback({ feedback: { kind: 'warning', text: 'warn' } }))).toContain('warn')

    expect(DnnRuntimeJobDetails({ control: { phase: 'idle' } })).toBeNull()
    const job = DnnRuntimeJobDetails({
      control: {
        phase: 'installing',
        target: 'cuda',
        job: {
          jobId: 'job-1',
          status: 'running',
          stage: 'installing',
          progress: [{ stage: 'install', message: 'Authorization: Bearer secret-token TOKEN=abc' }],
        },
        error: {
          code: 'runtime_error',
          stage: 'verify',
          message: 'https://user:pass@example.com/path TOKEN=abc Bearer xyz',
        },
      },
    })
    const jobText = textOf(job)
    expect(jobText).toContain('jobId=job-1')
    expect(jobText).toContain('runtime_error')
    expect(jobText).toContain('stage=verify')
    expect(jobText).toContain('[redacted]')
    expect(jobText).not.toContain('secret-token')
    expect(jobText).not.toContain('user:pass')
    expect(jobText).not.toContain('abc')
  })

  it('covers advanced profile validation rejection branches and field handlers without leaking secrets', () => {
    const tooMany = Object.fromEntries(
      Array.from({ length: 33 }, (_, index) => ['k' + String(index), index]),
    )
    const basePlugin = {
      schemaVersion: 1,
      kind: 'ort-plugin',
      libraryPath: '/opt/vendor-ep.so',
      registrationName: 'vendor',
      epName: 'VendorExecutionProvider',
      deviceSelector: { epVendor: 'Vendor', deviceType: 'GPU', ordinal: 1 },
      options: { arena: true },
    }
    const badCases: Array<[unknown, string]> = [
      [
        {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'CPUExecutionProvider',
          options: tooMany,
        },
        'at most 32',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'CPUExecutionProvider',
          options: { s: 'x'.repeat(257) },
        },
        '<=256',
      ],
      [
        {
          schemaVersion: 1,
          kind: 'ort-builtin',
          provider: 'CPUExecutionProvider',
          options: { s: 'a\u0000b' },
        },
        '<=256',
      ],
      [{ schemaVersion: 1, kind: 'ort-builtin', provider: '' }, 'provider'],
      [{ ...basePlugin, deviceSelector: [] }, 'deviceSelector'],
      [{ ...basePlugin, deviceSelector: { bad: 1 } }, 'unknown field'],
      [{ ...basePlugin, deviceSelector: { epVendor: '' } }, 'epVendor'],
      [{ ...basePlugin, deviceSelector: { deviceType: '' } }, 'deviceType'],
      [{ ...basePlugin, deviceSelector: { ordinal: 256 } }, 'ordinal'],
      [{ ...basePlugin, extra: true }, 'unknown field'],
      [{ ...basePlugin, registrationName: '' }, 'registrationName'],
      [{ ...basePlugin, epName: '' }, 'epName'],
      [
        {
          schemaVersion: 1,
          kind: 'opencv',
          engine: 'opencv.dnn',
          backend: 'OpenCV',
          target: 'CPU',
          extra: 1,
        },
        'unknown field',
      ],
      [
        { schemaVersion: 1, kind: 'opencv', engine: 'opencv.dnn', backend: 'OpenCV', target: ' ' },
        'opencv.target',
      ],
    ]
    for (const [raw, needle] of badCases) {
      const result = validateExecutionProfileDraft(raw)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.message).toContain(needle)
    }
    expect(
      validateExecutionProfileDraft({
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'a',
        backend: 'b',
        target: 'c',
      }).ok,
    ).toBe(true)
    expect(
      buildExecutionProfileDraft('ort-plugin', {
        libraryPath: '/opt/ep.so',
        registrationName: 'r',
        epName: 'ep',
        epVendor: 'V',
        deviceType: 'GPU',
        ordinal: '2',
        options: { a: 1 },
      }),
    ).toMatchObject({ deviceSelector: { epVendor: 'V', deviceType: 'GPU', ordinal: 2 } })
    expect(buildExecutionProfileDraft('unknown', {})).toMatchObject({ kind: 'unknown' })
    expect(profileDiagnostics(basePlugin)[0]).toContain('libraryPath=/opt/vendor-ep.so')
    expect(
      profileDiagnostics({
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CPU',
      })[0],
    ).toContain('engine=opencv.dnn')
    expect(profileDiagnostics({ kind: 'weird' })[0]).toContain('未知 executionProfile.kind=weird')
    const diag = advancedRuntimeDiagnostics({ dnn: { runtime: {} } })
    expect(diag.linuxAmdHint).toBe('')

    const react = makeReact()
    bindDnnAdvanced(react)
    const changes: unknown[] = []
    const errors: Array<string | null> = []
    const props = {
      status: undefined,
      profile: basePlugin,
      onChange: (value: unknown) => changes.push(value),
      onValidationError: (message: string | null) => errors.push(message),
    }
    const pluginPanel = DnnAdvancedPanel(props)
    for (const [field, value] of [
      ['libraryPath', '/opt/other.so'],
      ['registrationName', 'vendor2'],
      ['epName', 'Vendor2Provider'],
      ['epVendor', 'Vendor2'],
      ['deviceType', 'GPU2'],
      ['ordinal', '3'],
      ['options', '{"arena":false}'],
    ]) {
      const input = findByField(pluginPanel, field)
      expect(input?.props?.onChange).toBeTypeOf('function')
      ;(input!.props!.onChange as (e: unknown) => void)({ target: { value } })
    }
    const badOptions = findByField(pluginPanel, 'options')
    ;(badOptions!.props!.onChange as (e: unknown) => void)({ target: { value: '{bad' } })
    const raw = elements(pluginPanel).find((el) => el.props?.['data-profile-json'] === 'true')
    expect(raw?.props?.onChange).toBeTypeOf('function')
    ;(raw!.props!.onChange as (e: unknown) => void)({ target: { value: '{bad json' } })
    ;(raw!.props!.onChange as (e: unknown) => void)({
      target: { value: JSON.stringify(basePlugin) },
    })
    for (const button of elements(pluginPanel).filter(
      (el) => typeof el.props?.onClick === 'function',
    )) {
      ;(button.props!.onClick as () => void)()
    }
    const builtinPanel = DnnAdvancedPanel({
      ...props,
      profile: {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { a: 1 },
      },
    })
    for (const button of elements(builtinPanel).filter(
      (el) => typeof el.props?.onClick === 'function',
    )) {
      ;(button.props!.onClick as () => void)()
    }
    const opencvPanel = DnnAdvancedPanel({
      ...props,
      profile: {
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CPU',
      },
    })
    for (const [field, value] of [
      ['engine', 'opencv.dnn'],
      ['backend', 'OpenCV'],
      ['target', 'CUDA'],
    ]) {
      const input = findByField(opencvPanel, field)
      ;(input!.props!.onChange as (e: unknown) => void)({ target: { value } })
    }
    expect(changes.length).toBeGreaterThan(5)
    expect(errors.some((item) => item?.includes('JSON 解析失败'))).toBe(true)
  })
})
