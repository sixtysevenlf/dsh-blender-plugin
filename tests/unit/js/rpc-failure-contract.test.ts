import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleVirtualGuiPermission } from '../../../src/host/virtual-gui-permission.js'
import {
  handleVirtualGuiPanel,
  resetVirtualGuiInstall,
  startVirtualGuiInstall,
} from '../../../src/host/virtual-gui-panel.js'
import { handleDnnRpc } from '../../../src/features/dnn/config.js'
import { resetDnnDownloadForTests } from '../../../src/features/dnn/download.js'
import type { HostInstallPlan } from '../../../src/tui/install.js'
import type { GatewayBinding } from '../../../src/host/gateway-binding.js'
import { testGatewayBinding } from '../../helpers/gateway-binding'

const OWNER = { principal: { kind: 'owner' } }
const GUEST = { principal: { kind: 'guest' } }
const PERMISSION = { allowed: false, source: 'config' as const, updatedAt: null }

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-blender-rpc-failure-'))
  tempDirs.push(dir)
  return dir
}

function tempFile(): string {
  const file = path.join(tempDir(), 'not-a-directory')
  fs.writeFileSync(file, 'x', 'utf8')
  return file
}

function plan(over: Partial<HostInstallPlan> = {}): HostInstallPlan {
  return {
    id: 'xvfb',
    label: 'Xvfb',
    ok: false,
    needsRoot: true,
    supported: true,
    oneClick: ['pkexec', 'apt-get', 'install', '-y', 'xvfb'],
    command: 'sudo apt-get install -y xvfb',
    ...over,
  }
}

function doctorWith(plans: unknown[], capability: Record<string, unknown> = {}) {
  return async () => ({
    virtualGui: {
      enabled: true,
      ready: false,
      prerequisites: [{ id: 'xvfb', label: 'Xvfb', ok: false }],
      installPlans: plans,
      ...capability,
    },
  })
}

function failureOf(result: unknown): { code: string; message: string; details: unknown } {
  const record = result as {
    ok?: boolean
    error?: { code?: unknown; message?: unknown; details?: unknown }
  }
  expect(record.ok).toBe(false)
  expect(record.error?.code).toBeTypeOf('string')
  expect(record.error?.message).toBeTypeOf('string')
  expectPlainDetails(record.error?.details)
  return record.error as { code: string; message: string; details: unknown }
}

function expectPlainDetails(value: unknown): asserts value is Record<string, unknown> {
  expect(typeof value).toBe('object')
  expect(value).not.toBeNull()
  expect(Array.isArray(value)).toBe(false)
  const proto = value && typeof value === 'object' ? Object.getPrototypeOf(value) : null
  expect(proto === Object.prototype || proto === null).toBe(true)
}

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    features: { dnn: true },
    vision: { python: '', venv: '', model: 'yolov5n' },
    dnn: { backend: 'opencv', device: 'cpu' },
    ...overrides,
  }
}

function dnnBinding(): { binding: GatewayBinding; lastFailure: () => unknown } {
  const base = testGatewayBinding(39877)
  return { binding: base, lastFailure: () => base.supervisor.lastFailure() }
}

function dnnDeps(home: string, overrides: Record<string, unknown> = {}) {
  return { home, env: {}, now: () => 5000, ...overrides } as never
}

beforeEach(() => {
  resetVirtualGuiInstall()
})

afterEach(() => {
  resetDnnDownloadForTests()
  resetVirtualGuiInstall()
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('permission RPC failure envelope', () => {
  it('has a plain details object on every failure branch', async () => {
    const wrongEndpoint = failureOf(await handleVirtualGuiPermission('other', {}, null, OWNER))
    expect(wrongEndpoint.code).toBe('not_found')
    expect(wrongEndpoint.details).toEqual({})

    const guest = failureOf(
      await handleVirtualGuiPermission('permission', { op: 'status' }, null, GUEST),
    )
    expect(guest.code).toBe('forbidden')
    expect(guest.details).toEqual({})

    expect(
      failureOf(await handleVirtualGuiPermission('permission', { op: 'toggle' }, null, OWNER)).code,
    ).toBe('invalid_params')
    expect(
      failureOf(
        await handleVirtualGuiPermission('permission', { op: 'set', allow: 'yes' }, null, OWNER),
      ).code,
    ).toBe('invalid_params')
  })
})

describe('virtual-gui panel RPC failure envelope', () => {
  it('has plain details on permission, op, plan and capability failures', async () => {
    const binding = testGatewayBinding(39877)
    const doctor = doctorWith([plan()])

    const guest = failureOf(
      await handleVirtualGuiPanel({ op: 'status' }, GUEST, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor,
      }),
    )
    expect(guest.code).toBe('forbidden')
    expect(guest.details).toEqual({})

    const invalidOp = failureOf(
      await handleVirtualGuiPanel({ op: 'bogus' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor,
      }),
    )
    expect(invalidOp.code).toBe('invalid_params')
    expect(invalidOp.details).toEqual({})

    const missingPlanId = failureOf(
      await handleVirtualGuiPanel({ op: 'install' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor,
      }),
    )
    expect(missingPlanId.code).toBe('invalid_params')

    const unknownPlan = failureOf(
      await handleVirtualGuiPanel({ op: 'install', planId: 'nope' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor,
      }),
    )
    expect(unknownPlan.code).toBe('plan_not_found')
    expect(unknownPlan.details).toMatchObject({ planId: 'nope' })

    const installed = failureOf(
      await handleVirtualGuiPanel({ op: 'install', planId: 'xvfb' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor: doctorWith([plan({ ok: true })]),
      }),
    )
    expect(installed.code).toBe('already_installed')
    expect(installed.details).toMatchObject({ planId: 'xvfb' })

    const manual = failureOf(
      await handleVirtualGuiPanel(
        { op: 'install', planId: 'virtualgl' },
        OWNER,
        binding,
        PERMISSION,
        {
          ensureReady: async () => true,
          doctor: doctorWith([
            plan({
              id: 'virtualgl',
              supported: false,
              oneClick: null,
              command: 'manual command',
              steps: [{ description: 'step', command: 'do it' }],
            }),
          ]),
        },
      ),
    )
    expect(manual.code).toBe('manual_install_required')
    expect(manual.details).toMatchObject({
      planId: 'virtualgl',
      command: 'manual command',
      steps: [{ description: 'step', command: 'do it' }],
    })
  })

  it('has plain details on unreachable, doctor and capability failures', async () => {
    const binding = testGatewayBinding(39877)

    const unreachable = failureOf(
      await handleVirtualGuiPanel({ op: 'status' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => false,
      }),
    )
    expect(unreachable.code).toBe('backend_unreachable')
    expect(unreachable.details).toEqual({})

    const ownerFailure = {
      ok: false,
      code: 'gateway_listen_failed',
      error: 'gateway_listen_failed',
      root_cause: 'port busy',
      fix: 'retry with another port',
      hint: 'retry',
      stage: 'transport',
      http: 503,
      retryable: true,
    }
    const customBinding = {
      ...binding,
      supervisor: { ...binding.supervisor, lastFailure: () => ownerFailure },
    } as unknown as GatewayBinding
    const ownerFailed = failureOf(
      await handleVirtualGuiPanel({ op: 'status' }, OWNER, customBinding, PERMISSION, {
        ensureReady: async () => false,
      }),
    )
    expect(ownerFailed.code).toBe('gateway_listen_failed')
    expect(ownerFailed.details).toMatchObject({ failure: ownerFailure })

    const doctorThrows = failureOf(
      await handleVirtualGuiPanel({ op: 'status' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor: async () => {
          throw new Error('doctor exploded')
        },
      }),
    )
    expect(doctorThrows.code).toBe('doctor_failed')

    const doctorTransport = failureOf(
      await handleVirtualGuiPanel({ op: 'status' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor: async () => ({
          ok: false,
          transport: true,
          root_cause: 'connect ECONNREFUSED',
          error: 'gateway_unreachable',
        }),
      }),
    )
    expect(doctorTransport.code).toBe('doctor_failed')

    const noCapability = failureOf(
      await handleVirtualGuiPanel({ op: 'status' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor: async () => ({}),
      }),
    )
    expect(noCapability.code).toBe('virtual_gui_unavailable')
    expect(noCapability.details).toEqual({})
  })

  it('keeps a plain details object for install_in_progress', async () => {
    startVirtualGuiInstall(plan(), async () => new Promise(() => {}))
    const binding = testGatewayBinding(39877)
    const out = failureOf(
      await handleVirtualGuiPanel({ op: 'install', planId: 'xvfb' }, OWNER, binding, PERMISSION, {
        ensureReady: async () => true,
        doctor: doctorWith([plan()]),
      }),
    )
    expect(out.code).toBe('install_in_progress')
    expect(out.details).toEqual({})
  })
})

describe('DNN RPC failure envelope', () => {
  it('has plain details on permission, op and validation failures', async () => {
    const home = tempDir()
    const { binding } = dnnBinding()

    const guest = failureOf(await handleDnnRpc({ op: 'status' }, GUEST, binding, dnnDeps(home)))
    expect(guest.code).toBe('forbidden')
    expect(guest.details).toEqual({})

    expect(
      failureOf(await handleDnnRpc({ op: 'unknown' }, OWNER, binding, dnnDeps(home))).code,
    ).toBe('not_found')

    const invalidCandidate = [
      candidate({ vision: { python: '', venv: 'relative/venv', model: 'yolov5n' } }),
      candidate({ vision: { python: '', venv: '', model: '../evil' } }),
      candidate({ dnn: { backend: 'opencv', device: 'gpu' } }),
    ]
    for (const value of [candidate({ features: { dnn: 'yes' } }), ...invalidCandidate]) {
      const out = failureOf(
        await handleDnnRpc(
          { op: 'apply', candidate: value },
          OWNER,
          binding,
          dnnDeps(home, { fetchDoctor: async () => null }),
        ),
      )
      expect(out.code).toBe('invalid_params')
      expect(out.details).toEqual({})
    }

    const locked = failureOf(
      await handleDnnRpc(
        { op: 'apply', candidate: candidate({ features: { dnn: false } }) },
        OWNER,
        binding,
        dnnDeps(home, { env: { DSH_BLENDER_DNN: 'on' }, fetchDoctor: async () => null }),
      ),
    )
    expect(locked.code).toBe('dnn_env_locked')
    expect(locked.details).toMatchObject({
      envLocked: true,
      source: 'DSH_BLENDER_DNN',
      effective: true,
    })

    const badIds = [
      { op: 'download', ids: [1] },
      { op: 'download', ids: ['a', 'b', 'c', 'd', 'e', 'f'] },
    ]
    for (const payload of badIds) {
      const out = failureOf(await handleDnnRpc(payload, OWNER, binding, dnnDeps(home)))
      expect(out.code).toBe('invalid_params')
      expect(out.details).toEqual({})
    }
  })

  it('has plain details and keeps business fields on apply/cancel/rollback failures', async () => {
    const home = tempDir()
    const { binding } = dnnBinding()

    const writeFailed = failureOf(
      await handleDnnRpc(
        { op: 'apply', candidate: candidate() },
        OWNER,
        binding,
        dnnDeps(tempFile(), { fetchDoctor: async () => null }),
      ),
    )
    expect(writeFailed.code).toBe('dnn_config_write_failed')
    expect(writeFailed.details).toEqual({})

    const applyUnreachable = failureOf(
      await handleDnnRpc(
        { op: 'apply', candidate: candidate() },
        OWNER,
        binding,
        dnnDeps(home, {
          fetchDoctor: async () => {
            throw new Error('down')
          },
        }),
      ),
    )
    expect(applyUnreachable.code).toBe('gateway_unreachable')
    expect(applyUnreachable.details).toMatchObject({
      applied: false,
      savedForNextStart: true,
    })
    expect((applyUnreachable.details as Record<string, unknown>).revision).toBeTypeOf('number')

    const cancelUnreachable = failureOf(
      await handleDnnRpc(
        { op: 'cancel-pending' },
        OWNER,
        binding,
        dnnDeps(home, {
          fetchDoctor: async () => {
            throw new Error('down')
          },
        }),
      ),
    )
    expect(cancelUnreachable.code).toBe('gateway_unreachable')
    expect(cancelUnreachable.details).toMatchObject({ savedForNextStart: false })

    const cancelUnavailable = failureOf(
      await handleDnnRpc(
        { op: 'cancel-pending' },
        OWNER,
        binding,
        dnnDeps(home, { fetchDoctor: async () => null }),
      ),
    )
    expect(cancelUnavailable.code).toBe('dnn_status_unavailable')
    expect(cancelUnavailable.details).toEqual({})

    const activeDoctor = async () => ({
      ok: true,
      dnn: {
        config: {
          active: {
            revision: 7,
            values: {
              dnn: true,
              python: '',
              venv: '',
              model: 'yolov5n',
              backend: 'opencv',
              device: 'cpu',
            },
          },
        },
      },
    })
    const cancelWriteFailed = failureOf(
      await handleDnnRpc(
        { op: 'cancel-pending' },
        OWNER,
        binding,
        dnnDeps(tempFile(), { fetchDoctor: activeDoctor }),
      ),
    )
    expect(cancelWriteFailed.code).toBe('dnn_config_write_failed')
    expect(cancelWriteFailed.details).toEqual({})

    const rollbackUnreachable = failureOf(
      await handleDnnRpc(
        { op: 'rollback' },
        OWNER,
        binding,
        dnnDeps(home, {
          fetchDoctor: async () => {
            throw new Error('down')
          },
        }),
      ),
    )
    expect(rollbackUnreachable.code).toBe('gateway_unreachable')
    expect(rollbackUnreachable.details).toMatchObject({ savedForNextStart: false })

    const rollbackUnavailable = failureOf(
      await handleDnnRpc(
        { op: 'rollback' },
        OWNER,
        binding,
        dnnDeps(home, { fetchDoctor: async () => ({ ok: true, dnn: { config: {} } }) }),
      ),
    )
    expect(rollbackUnavailable.code).toBe('dnn_rollback_unavailable')
    expect(rollbackUnavailable.details).toEqual({})

    const previousDoctor = async () => ({
      ok: true,
      dnn: {
        config: {
          previous: {
            revision: 3,
            values: {
              dnn: false,
              python: '',
              venv: '',
              model: 'yolov5n',
              backend: 'opencv',
              device: 'cpu',
            },
          },
        },
      },
    })
    const rollbackWriteFailed = failureOf(
      await handleDnnRpc(
        { op: 'rollback' },
        OWNER,
        binding,
        dnnDeps(tempFile(), { fetchDoctor: previousDoctor }),
      ),
    )
    expect(rollbackWriteFailed.code).toBe('dnn_config_write_failed')
    expect(rollbackWriteFailed.details).toEqual({})
  })
})
