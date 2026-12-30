import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolRegistry, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as plugin from '../../../../src/index.js'
import type { HostContext } from '../../../../src/host/context.js'
import { freePort } from '../../../helpers/backend.js'
import { pkgPath } from '../../../helpers/pkg.js'

const trial = '0.4.0-alpha.2'
const roll = 'DSH_BLENDER_MODELING_ROLLOUT'
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.unstubAllEnvs()
})

interface PresetRow {
  id: string
  name: string
  order?: number
  plugins?: Array<{ id: string; name?: string; config?: Record<string, unknown> }>
}

function promptOf(definition: PresetRow): string {
  const persona = definition.plugins?.find((entry) => entry.id === 'persona')
  const config = (persona?.config ?? {}) as { prefix?: unknown; suffix?: unknown }
  return [config.prefix, config.suffix]
    .filter((part): part is string => typeof part === 'string')
    .join('\n')
}

async function open(profile: 'web' | 'desktop', version?: string) {
  const tmp = pkgPath('temp', 'test-artifacts', 'alpha3-workflow')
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
  vi.stubEnv(roll, undefined)
  vi.stubEnv('DSH_BLENDER_PROFILE_HOME', home)
  vi.stubEnv('DSH_BLENDER_SHARED_HOME', path.join(home, 'shared'))
  vi.stubEnv('DSH_BLENDER_WORKDIR', path.join(home, 'work'))
  vi.stubEnv('DSH_BLENDER_PROFILE', profile)
  const root = new Context()
  const offer = (name: string, service: unknown) =>
    (root as unknown as { provide(key: string, value: unknown): void }).provide(name, service)
  offer('systemPrompt', { tools() {}, section() {} })
  offer('agents', { get: () => undefined })
  offer('skills', { registerProvider: () => () => {} })
  const compat: PresetRow = {
    id: 'blender-all',
    name: 'Blender 综合（建模 + 动画）',
    order: 40,
    plugins: [
      {
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: { prefix: 'legacy blender-all persona', suffix: 'legacy compatibility guidance' },
      },
    ],
  }
  const compatSnapshot = JSON.stringify(compat)
  const presets = new Map<string, PresetRow>([['blender-all', compat]])
  const registered: PresetRow[] = []
  offer('agentPresets', {
    async register(definition: PresetRow) {
      registered.push(definition)
      if (presets.has(definition.id)) throw Error('duplicate preset ' + definition.id)
      presets.set(definition.id, definition)
      return async () => {
        presets.delete(definition.id)
      }
    },
    composedPreset: () => (presets.has('blender-modeling') ? 'blender-modeling' : 'blender-all'),
  })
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
      name: 'alpha3-workflow',
      inject: plugin.inject,
      apply(c: HostContext) {
        plugin.apply(c, { autoStart: false, tui: false, port, modelingTrialVersion: version })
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
  return {
    root,
    compat,
    compatSnapshot,
    presets,
    registered,
    help: (help.value as { text: string }).text,
  }
}

const guidance = [
  'blender_session',
  'modeling_batch',
  'scope_lock',
  'visualreport_report',
  'deliver_verify',
  'required_files',
  'wait',
  'collect',
] as const

describe('alpha3 modeling workflow through the public plugin preset hook', () => {
  it.each(['web', 'desktop'] as const)(
    'keeps the compatibility preset and registers no modeling guidance before user opt-in on %s',
    async (profile) => {
      const run = await open(profile)
      expect(run.registered).toEqual([])
      expect([...run.presets.keys()]).toEqual(['blender-all'])
      expect(run.presets.get('blender-all')).toBe(run.compat)
      expect(JSON.stringify(run.compat)).toBe(run.compatSnapshot)
      expect(promptOf(run.compat)).not.toContain('modeling_batch')
      expect(run.help).toContain('plan=off')
      expect(run.help).toContain('skill=compat')
      expect(run.help).toContain('preset=disabled')
      expect(run.help).toContain('current=blender-all')
    },
  )

  it.each(['web', 'desktop'] as const)(
    'gives the guided modeling preset only to the user-enabled %s profile',
    async (profile) => {
      const run = await open(profile, trial)
      expect(run.registered.map((entry) => entry.id)).toEqual(['blender-modeling'])
      expect([...run.presets.keys()]).toEqual(['blender-all', 'blender-modeling'])
      expect(run.presets.get('blender-all')).toBe(run.compat)
      expect(JSON.stringify(run.compat)).toBe(run.compatSnapshot)
      expect(promptOf(run.compat)).not.toContain('modeling_batch')
      expect(run.help).toContain('plan=enabled')
      expect(run.help).toContain('skill=routed')
      expect(run.help).toContain('preset=registered')
      expect(run.help).toContain('current=blender-modeling')
      const prompt = promptOf(run.registered[0])
      expect(guidance.filter((word) => !prompt.includes(word))).toEqual([])
    },
  )

  it.each(['web', 'desktop'] as const)(
    'does not enable the modeling preset for an unsupported target version on %s',
    async (profile) => {
      const run = await open(profile, '0.4.0-rc.1')
      expect(run.registered).toEqual([])
      expect([...run.presets.keys()]).toEqual(['blender-all'])
      expect(run.presets.get('blender-all')).toBe(run.compat)
      expect(JSON.stringify(run.compat)).toBe(run.compatSnapshot)
      expect(run.help).toContain('preset=disabled')
    },
  )

  it('keeps the registered blender_run schema able to carry a modeling batch', async () => {
    const run = await open('web', trial)
    const schema = run.root.tools.schemas().find((entry) => entry.name === 'blender_run')
    if (!schema) throw Error('blender_run is not registered')
    const parameters = schema.parameters as unknown as JsonSchemaNode
    expect(parameters.type).toBe('object')
    const properties = parameters.properties as Record<string, JsonSchemaNode>
    const batch = {
      kind: 'headless',
      op: 'modeling_batch',
      args: { steps: [] },
      outdir: path.join(pkgPath('temp', 'test-artifacts', 'alpha3-workflow'), 'outdir'),
    }
    const missing = Object.keys(batch).filter((key) => !properties?.[key])
    expect(missing).toEqual([])
    const rejected = Object.entries(batch).filter(([key, value]) => {
      const field = properties?.[key]
      return !field || validateJsonSchemaValue(field, value).length > 0
    })
    expect(rejected).toEqual([])
    expect(validateJsonSchemaValue(parameters, { action: 'submit', ...batch })).toEqual([])
  })
})
