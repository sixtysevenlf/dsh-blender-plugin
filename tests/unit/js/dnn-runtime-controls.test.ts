import { describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import {
  issueRuntimeInstallConfirmation,
  planRuntimeInstall,
  type RuntimeInstallPlan,
} from '../../../runtime/vision/runtime-installer.js'
import {
  DnnRuntimeControlPanel,
  bindDnnRuntimeControls,
  cancelRuntimeInstall,
  cancelRuntimeReview,
  confirmRuntimeInstall,
  pollRuntimeInstall,
  removeRuntimeTarget,
  retryRuntimeInstall,
  reviewRuntimeTarget,
  runtimeApplyPatch,
  runtimeManifestView,
  runtimeProgressText,
} from '../../../src/surfaces/web/settings/dnn-runtime-controls.js'

const NOW = Date.parse('2026-12-25T03:00:00.000Z')

interface FakeEl {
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
        return (type as (p: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return el
    },
    useState: (initial: unknown) => [
      typeof initial === 'function' ? (initial as () => unknown)() : initial,
      () => {},
    ],
    useEffect: () => {},
    useRef: (value: unknown) => ({ current: value }),
  }
  return react as unknown as ReactLike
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
    if (typeof item === 'object' && 'children' in item) walk((item as FakeEl).children)
  }
  walk(value)
  return parts.join(' ')
}

function planFor(target: 'cpu' | 'cuda' | 'directml'): {
  plan: RuntimeInstallPlan
  confirmation: any
} {
  const planned = planRuntimeInstall({ target }, { platform: 'win32-x64' })
  if (!planned.ok) throw new Error(planned.message)
  const issued = issueRuntimeInstallConfirmation(planned.plan, { now: NOW, ttlMs: 600_000 })
  if (!issued.ok) throw new Error(issued.message)
  return { plan: planned.plan, confirmation: issued.confirmation }
}

function fakeRpc(responses: Record<string, unknown | ((payload: any) => unknown)>) {
  const calls: any[] = []
  const rpc = async (channel: string, endpoint: string, payload: any) => {
    calls.push({ channel, endpoint, payload })
    const handler = responses[String(payload?.method)]
    if (!handler)
      return { ok: false, error: { code: 'not_found', message: 'unexpected ' + payload?.method } }
    return typeof handler === 'function' ? handler(payload) : handler
  }
  return { rpc: rpc as never, calls }
}

describe('managed runtime controls (task 6.5)', () => {
  it('reviews the fixed manifest before confirmation and cancel has zero install side effects', async () => {
    const { plan, confirmation } = planFor('cuda')
    const { rpc, calls } = fakeRpc({
      'vision.runtime.plan': { ok: true, value: { plan, confirmation } },
    })
    const reviewed = await reviewRuntimeTarget('cuda', rpc)
    expect(reviewed.ok).toBe(true)
    if (!reviewed.ok) return
    expect(reviewed.state.phase).toBe('reviewing')
    expect(reviewed.state.target).toBe('cuda')
    expect(calls.map((call) => call.payload.method)).toEqual(['vision.runtime.plan'])
    expect(calls[0].payload).toEqual({ method: 'vision.runtime.plan', target: 'cuda' })

    const manifest = runtimeManifestView(plan)
    expect(manifest.target).toBe('cuda')
    expect(manifest.supportLevel).toBe('verified')
    expect(manifest.packages.map((pkg) => pkg.name)).toContain('nvidia-cudnn-cu13')
    expect(
      manifest.packages.every((pkg) => pkg.license && pkg.licenseUrl.startsWith('https://')),
    ).toBe(true)
    expect(
      manifest.packages.every((pkg) =>
        pkg.wheels.every((wheel) => /^[a-f0-9]{64}$/.test(wheel.sha256)),
      ),
    ).toBe(true)
    expect(
      manifest.packages.every((pkg) =>
        pkg.wheels.every((wheel) => wheel.url.startsWith('https://files.pythonhosted.org/')),
      ),
    ).toBe(true)
    expect(manifest.estimatedCompressedBytes).toBeGreaterThan(1_000_000_000)
    expect(manifest.prerequisites.some((item) => /CUDA 13|cuDNN 9|driver/i.test(item))).toBe(true)
    expect(manifest.proprietaryComponents.some((item) => /cuDNN|NVIDIA/i.test(item))).toBe(true)
    expect(manifest.includesProprietary).toBe(true)

    const react = makeReact()
    bindDnnRuntimeControls(react)
    const text = textOf(
      DnnRuntimeControlPanel({
        control: reviewed.state,
      }) as unknown as FakeEl,
    )
    expect(text).toContain('onnxruntime-gpu[cuda,cudnn]==1.30.0')
    expect(text).toContain('nvidia-cudnn-cu13==9.29.0.40')
    expect(text).toContain(
      plan.packages.find((pkg) => pkg.name === 'nvidia-cudnn-cu13')!.wheels[0].sha256,
    )
    expect(text).toContain('https://')
    expect(text).toContain('确认安装')
    expect(text).toContain('取消')
    expect(text).toContain('专有组件')

    const cancelled = cancelRuntimeReview(reviewed.state)
    expect(cancelled.phase).toBe('idle')
    expect(cancelled.confirmation).toBeUndefined()
    expect(cancelled.plan).toBeUndefined()
    expect(calls).toHaveLength(1)
  })

  it('requires explicit confirmation, keeps job progress non-ready/redacted, and leaves apply to the human', async () => {
    const { plan, confirmation } = planFor('cuda')
    const { rpc, calls } = fakeRpc({
      'vision.runtime.plan': { ok: true, value: { plan, confirmation } },
      'vision.runtime.install': {
        ok: true,
        value: { jobId: 'job-1', target: 'cuda', status: 'running' },
      },
      'vision.runtime.status': {
        ok: true,
        value: {
          schemaVersion: 1,
          targets: [
            {
              target: 'cuda',
              supportLevel: 'verified',
              ready: null,
              history: [],
              installations: [],
            },
          ],
          jobs: {
            cuda: {
              jobId: 'job-1',
              target: 'cuda',
              status: 'running',
              stage: 'installing',
              installationId: 'inst-1',
              progress: [
                {
                  target: 'cuda',
                  installationId: 'inst-1',
                  stage: 'installing',
                  status: 'running',
                  message: 'pip install Authorization: Bearer secret-token',
                  at: new Date(NOW).toISOString(),
                },
              ],
            },
          },
        },
      },
    })
    const reviewed = await reviewRuntimeTarget('cuda', rpc)
    expect(reviewed.ok).toBe(true)
    if (!reviewed.ok) return
    const confirmed = await confirmRuntimeInstall(reviewed.state, rpc)
    expect(confirmed.ok).toBe(true)
    if (!confirmed.ok) return
    expect(confirmed.state.phase).toBe('installing')
    expect(confirmed.state.jobId).toBe('job-1')
    expect([...new Set(calls.map((call) => call.payload.method))]).toEqual([
      'vision.runtime.plan',
      'vision.runtime.install',
    ])
    const installCall = calls.find((call) => call.payload.method === 'vision.runtime.install')
    expect(installCall.payload).toEqual({
      method: 'vision.runtime.install',
      target: 'cuda',
      confirmation: confirmation.token,
    })
    expect(JSON.stringify(installCall.payload)).not.toMatch(/package|url|path|command|pip/i)

    const progress = await pollRuntimeInstall(confirmed.state, rpc)
    expect(progress.ok).toBe(true)
    if (!progress.ok) return
    expect(progress.state.phase).toBe('installing')
    expect(progress.state.runtimeReady).toBe(false)
    expect(runtimeProgressText(progress.state.job)).not.toContain('secret-token')
    expect(runtimeProgressText(progress.state.job)).toContain('[redacted]')
    const react = makeReact()
    bindDnnRuntimeControls(react)
    const installingText = textOf(
      DnnRuntimeControlPanel({ control: progress.state }) as unknown as FakeEl,
    )
    expect(installingText).toContain('安装/验证中')
    expect(installingText).not.toContain('已验证')
    expect(installingText).not.toContain('secret-token')
    expect(installingText).toContain('取消安装')

    const verifiedStatus = {
      ok: true,
      value: {
        schemaVersion: 1,
        targets: [
          {
            target: 'cuda',
            supportLevel: 'verified',
            ready: {
              installationId: 'inst-1',
              target: 'cuda',
              provider: 'CUDAExecutionProvider',
              verifiedAt: new Date(NOW).toISOString(),
            },
            history: [],
            installations: [],
          },
        ],
        jobs: {
          cuda: {
            jobId: 'job-1',
            target: 'cuda',
            status: 'verified',
            stage: 'verified',
            installationId: 'inst-1',
            progress: [],
          },
        },
      },
    }
    const { rpc: rpc2 } = fakeRpc({ 'vision.runtime.status': verifiedStatus })
    const verified = await pollRuntimeInstall(progress.state, rpc2)
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    expect(verified.state.phase).toBe('verified')
    expect(verified.state.runtimeReady).toBe(true)
    expect(verified.state.applied).toBe(false)
    const verifiedText = textOf(
      DnnRuntimeControlPanel({ control: verified.state }) as unknown as FakeEl,
    )
    expect(verifiedText).toContain('已验证')
    expect(verifiedText).toContain('保存并应用')
    expect(verifiedText).toMatch(/尚未应用|手动/)
    expect(runtimeApplyPatch('cuda')).toMatchObject({
      backend: 'onnxruntime',
      runtime: 'cuda',
      device: 'gpu',
    })
  })

  it('keeps old verified/default CPU on failure/cancel, supports retry with fresh plan, and disables active/in-flight removal', async () => {
    const { plan, confirmation } = planFor('cuda')
    const oldReady = {
      installationId: 'old-cuda',
      target: 'cuda',
      provider: 'CUDAExecutionProvider',
      verifiedAt: new Date(NOW - 10_000).toISOString(),
    }
    const failedStatus = {
      ok: true,
      value: {
        schemaVersion: 1,
        targets: [
          {
            target: 'cuda',
            supportLevel: 'verified',
            ready: oldReady,
            history: [],
            installations: [],
          },
        ],
        jobs: {
          cuda: {
            jobId: 'job-fail',
            target: 'cuda',
            status: 'failed',
            stage: 'installing',
            installationId: 'inst-fail',
            error: {
              code: 'vision_runtime_install_failed',
              stage: 'installing',
              message: 'pip failed TOKEN=secret-token',
              details: { optionValues: 'hidden' },
            },
            progress: [],
          },
        },
      },
    }
    const failurePlan = planFor('cuda')
    const { rpc, calls } = fakeRpc({
      'vision.runtime.plan': (_payload: any) => {
        if (calls.filter((call) => call.payload.method === 'vision.runtime.plan').length <= 1) {
          return { ok: true, value: { plan, confirmation } }
        }
        return { ok: true, value: failurePlan }
      },
      'vision.runtime.install': {
        ok: true,
        value: { jobId: 'job-fail', target: 'cuda', status: 'running' },
      },
      'vision.runtime.status': failedStatus,
      'vision.runtime.cancel': {
        ok: true,
        value: { target: 'cuda', status: 'cancelled', cancelled: true },
      },
      'vision.runtime.retry': {
        ok: true,
        value: { jobId: 'job-retry', target: 'cuda', status: 'running' },
      },
      'vision.runtime.remove': {
        ok: true,
        value: { target: 'cuda', removedInstallationIds: ['old-cuda'] },
      },
    })
    const reviewing = await reviewRuntimeTarget('cuda', rpc)
    if (!reviewing.ok) throw new Error('review failed')
    const confirmed = await confirmRuntimeInstall(reviewing.state, rpc)
    if (!confirmed.ok) throw new Error('confirm failed')
    const failed = await pollRuntimeInstall(confirmed.state, rpc)
    expect(failed.ok).toBe(true)
    if (!failed.ok) return
    expect(failed.state.phase).toBe('failed')
    expect(failed.state.applied).toBe(false)
    expect(failed.state.oldReady).toMatchObject({ installationId: 'old-cuda' })
    expect(failed.state.error?.message).not.toContain('secret-token')
    expect(JSON.stringify(failed.state)).not.toContain('optionValues')
    const failedText = textOf(
      DnnRuntimeControlPanel({ control: failed.state }) as unknown as FakeEl,
    )
    expect(failedText).toContain('失败')
    expect(failedText).toContain('重试')
    expect(failedText).not.toContain('secret-token')
    expect(failedText).not.toContain('已验证')
    expect(failedText).toContain('默认 OpenCV CPU 仍可用')

    const retried = await retryRuntimeInstall(failed.state, rpc)
    expect(retried.ok).toBe(true)
    if (!retried.ok) return
    expect(retried.state.phase).toBe('installing')
    expect(retried.state.jobId).toBe('job-retry')
    const retryCall = calls.find((call) => call.payload.method === 'vision.runtime.retry')
    expect(retryCall.payload).toEqual({
      method: 'vision.runtime.retry',
      target: 'cuda',
      confirmation: failurePlan.confirmation.token,
    })

    const cancelled = await cancelRuntimeInstall(retried.state, rpc)
    expect(cancelled.ok).toBe(true)
    if (cancelled.ok) {
      expect(cancelled.state.phase).toBe('cancelled')
      expect(cancelled.state.oldReady).toMatchObject({ installationId: 'old-cuda' })
      expect(cancelled.state.applied).toBe(false)
    }
    const cancelText = textOf(
      DnnRuntimeControlPanel({
        control: cancelled.ok ? cancelled.state : retried.state,
      }) as unknown as FakeEl,
    )
    expect(cancelText).toContain('已取消')

    const active = await removeRuntimeTarget('cuda', rpc, { activeTargets: ['cuda'] })
    expect(active.ok).toBe(false)
    if (!active.ok) expect(active.code).toBe('vision_runtime_active')
    expect(calls.some((call) => call.payload.method === 'vision.runtime.remove')).toBe(false)
    const inFlight = await removeRuntimeTarget('cuda', rpc, { inFlightTargets: ['cuda'] })
    expect(inFlight.ok).toBe(false)
    if (!inFlight.ok) expect(inFlight.code).toBe('vision_runtime_in_progress')
    const removed = await removeRuntimeTarget('cuda', rpc, { activeTargets: [] })
    expect(removed.ok).toBe(true)
    const removeCall = calls.find((call) => call.payload.method === 'vision.runtime.remove')
    expect(removeCall.payload).toEqual({ method: 'vision.runtime.remove', target: 'cuda' })

    const react = makeReact()
    bindDnnRuntimeControls(react)
    const activePanel = textOf(
      DnnRuntimeControlPanel({
        control: retried.state,
        activeTargets: ['cuda'],
      }) as unknown as FakeEl,
    )
    expect(activePanel).toMatch(/卸载.*禁用|活动|在途/)
  })

  it('reports gateway unreachable without treating the runtime as effective', async () => {
    const { plan, confirmation } = planFor('cpu')
    const { rpc } = fakeRpc({
      'vision.runtime.plan': { ok: true, value: { plan, confirmation } },
      'vision.runtime.install': {
        ok: false,
        error: { code: 'gateway_unreachable', message: 'Gateway 不可达，尚未生效' },
      },
    })
    const reviewing = await reviewRuntimeTarget('cpu', rpc)
    if (!reviewing.ok) throw new Error('review failed')
    const res = await confirmRuntimeInstall(reviewing.state, rpc)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.code).toBe('gateway_unreachable')
      expect(res.state.phase).toBe('reviewing')
      expect(res.state.runtimeReady).toBe(false)
      expect(res.state.applied).toBe(false)
    }
    const react = makeReact()
    bindDnnRuntimeControls(react)
    const text = textOf(
      DnnRuntimeControlPanel({
        control: reviewing.state,
        gatewayReachable: false,
      }) as unknown as FakeEl,
    )
    expect(text).toMatch(/Gateway 不可达|尚未生效|未生效/)
    expect(text).not.toContain('已验证')
  })
})
