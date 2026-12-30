import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolRegistry } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as plugin from '../../../../src/index.js'
import { PLUGIN_VERSION } from '../../../../src/constants.js'
import type { HostContext } from '../../../../src/host/context.js'
import { pkgPath } from '../../../helpers/pkg.js'
import { freePort } from '../../../helpers/backend.js'

const trial = '0.4.0-alpha.2'
const roll = 'DSH_BLENDER_MODELING_ROLLOUT'
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.unstubAllEnvs()
})

async function start(profile: 'web' | 'desktop', version?: string, plan?: string) {
  const tmp = pkgPath('temp', 'test-artifacts', 'alpha3-activation')
  mkdirSync(tmp, { recursive: true })
  const home = mkdtempSync(path.join(tmp, 'host-'))
  cleanup.push(async () => {
    rmSync(home, { recursive: true, force: true })
  })
  for (const name of [
    'DSH_HOME',
    'DSH_BLENDER_HOME',
    'DSH_BLENDER_PLUGIN_CONFIG',
    'DSH_BLENDER_GATEWAY_PORT',
    'DSH_BLENDER_HOST_ID',
  ])
    vi.stubEnv(name, undefined)
  vi.stubEnv(roll, plan)
  vi.stubEnv('DSH_BLENDER_PROFILE_HOME', home)
  vi.stubEnv('DSH_BLENDER_SHARED_HOME', path.join(home, 'shared'))
  vi.stubEnv('DSH_BLENDER_WORKDIR', path.join(home, 'work'))
  vi.stubEnv('DSH_BLENDER_PROFILE', profile)
  const root = new Context()
  const offer = (name: string, val: unknown) =>
    (root as unknown as { provide(key: string, svc: unknown): void }).provide(name, val)
  offer('systemPrompt', { tools() {}, section() {} })
  offer('agents', { get: () => undefined })
  offer('skills', { registerProvider: () => () => {} })
  offer('agentPresets', { register: async () => async () => {}, composedPreset: () => 'ptc' })
  const ctx = root as HostContext
  ctx.profileContext = { name: profile }
  const tools = root.plugin(ToolRegistry as never, { mode: 'native' } as never)
  await tools
  cleanup.push(async () => {
    await tools.dispose()
  })
  const port = await freePort()
  const fiber = root.plugin(
    {
      name: 'alpha3-activation',
      inject: plugin.inject,
      apply(c: HostContext) {
        const config = { autoStart: false, tui: false, port, modelingTrialVersion: version }
        plugin.apply(c, config)
      },
    } as never,
    {} as never,
  )
  await fiber
  cleanup.push(async () => {
    await fiber.dispose()
  })
  const agent = {
    id: 'fixture-main',
    ctx: root,
    session: { id: 'fixture-main', header: { origin: 'main', id: 'fixture-main' }, append() {} },
  }
  const help = await root.tools.execute({
    name: 'blender_session',
    callId: 'check' as never,
    arguments: { action: 'help' },
    agent: agent as never,
    signal: new AbortController().signal,
  })
  expect(help.isError).toBeFalsy()
  const value = help.value as { text: string }
  expect(value.text).not.toContain(home)
  expect(value.text).not.toContain('private-canary')
  expect(process.env[roll]).toBe(plan)
  expect(root.tools.schemas().filter((x) => x.name.startsWith('blender_'))).toHaveLength(6)
  return value.text
}

describe('offline workflow diagnostics via registered session tool', () => {
  for (const name of ['web', 'desktop'] as const) {
    it(`shows compatibility and a recovery step on ${name} without a Gateway`, async () => {
      const text = await start(name)
      expect(text).toContain(`plugin=${PLUGIN_VERSION}`)
      expect(text).toContain(`profile=${name}`)
      expect(text).toContain('plan=off')
      expect(text).toContain('skill=compat')
      expect(text).toContain('actions=0/')
      expect(text).toContain('modelingTrialVersion')
    })
    it(`activates ${name} from its plugin settings without editing a process-global variable`, async () => {
      const text = await start(name, trial)
      expect(text).toContain('plan=enabled')
      expect(text).toContain('skill=routed')
      expect(text).toContain('preset=registered')
      expect(text).toContain('current=ptc')
      expect(text).toContain('ledger=8')
      expect(text).toContain('scene=48')
      expect(text).toContain('新建')
    })
  }
  it('does not accept a different host target', async () => {
    const text = await start('desktop', '0.4.0-rc.1')
    expect(text).toContain('plan=unsupported_version')
    expect(text).toContain('actions=0/')
  })
  it('keeps a malformed explicit environment fail-closed even with a trial selected', async () => {
    const text = await start('desktop', trial, 'private-canary')
    expect(text).toContain('plan=invalid_plan')
    expect(text).toContain('actions=0/')
  })
  it('reports only the live subset when an explicit environment narrows the profile', async () => {
    const text = await start(
      'web',
      trial,
      JSON.stringify({ web: { version: trial, enable: ['4.1', '4.2', '3.6', '3.7'] } }),
    )
    expect(text).toContain('skill=compat')
    expect(text).toContain('actions=8/')
    expect(text).toContain('scene=0')
    expect(text).toContain('preset=disabled')
  })
})
