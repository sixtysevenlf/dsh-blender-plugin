import { afterEach, describe, expect, it } from 'vitest'
import { buildGatewayApp } from '../../../runtime/gateway/build.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { ensureHomeLayout, getHome, resetHomeCache } from '../../../runtime/home.js'
import { buildSettings } from '../../../runtime/transport/settings.js'
import os from 'node:os'
import path from 'node:path'
import type { App } from '../../../runtime/app.js'
import { startFakeWsAddon } from '../../../tests/helpers/fake-ws-addon.mjs'
import { useIsolatedHome } from '../../helpers/isolated-home'

useIsolatedHome('dsh-settings-channel-')

const apps: App[] = []

afterEach(() => {
  for (const app of apps.splice(0)) app.close()
})

function listen(app: App): Promise<number> {
  return app.start().then((r) => {
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    return app.port
  })
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = probe()
    // `null` is the "nothing happened yet" value of lastHandshakeError.
    if (value !== undefined && value !== null) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('condition did not become true')
}

/** The settings the host sent with `handshake_ok`. */
interface SentSettings {
  runtime: {
    root: string
    form: string
    versions: Record<string, string>
    manifest: Record<string, string>
  }
}

function healthyAck(sent: SentSettings): Record<string, unknown> {
  return {
    applied: ['runtime'],
    pending: [],
    ignored: [],
    failed: [],
    blocked: [],
    runtime: {
      root: sent.runtime.root,
      form: sent.runtime.form,
      manifest_mismatch: [],
      manifest_ms: 2,
      import_ms: 3,
    },
    loaded_versions: sent.runtime.versions,
  }
}

async function gateway(options: Record<string, unknown> = {}): Promise<{ app: App; port: number }> {
  const app = buildGatewayApp({
    runtime: createRuntimeEnv(),
    host: '127.0.0.1',
    homeLayout: ensureHomeLayout(),
    port: 0,
    heartbeatMs: 60000,
    ...options,
  })
  apps.push(app)
  const port = await listen(app)
  return { app, port }
}

describe('settings channel (protocol 13)', () => {
  it('registers an instance only after the add-on acks the payload', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({ gatewayPort: port })
    const ready = (await fake.ready) as { epoch: number; settings: SentSettings }
    expect(ready.settings.runtime.root).toBeTruthy()
    expect(ready.settings.runtime.form).toMatch(/^(posix|drive|unc)$/)
    expect(Object.keys(ready.settings.runtime.manifest).length).toBeGreaterThan(1)

    const view = await waitFor(() => app.addonGateway.list().find((item) => item.ready))
    expect(view.settings).toMatchObject({ form: ready.settings.runtime.form, import_ms: 1 })
    expect(view.settings?.applied).toEqual(['runtime'])
    expect(view.settings?.manifest_mismatch).toEqual([])
    expect(Object.keys(view.settings?.loaded_versions ?? {}).length).toBe(
      Object.keys(ready.settings.runtime.versions).length,
    )
    await fake.close()
  })

  it('merges a main-thread settings_update_ack into the live view', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({
      gatewayPort: port,
      settingsAck: (sent: SentSettings) => ({
        ...healthyAck(sent),
        applied: ['runtime'],
        pending: ['engine'],
      }),
    })
    const ready = (await fake.ready) as { epoch: number }
    const view = await waitFor(() => app.addonGateway.list().find((item) => item.ready))
    expect(view.settings?.pending).toEqual(['engine'])

    fake.sendRaw({
      type: 'settings_update_ack',
      applied: ['engine'],
      failed: [],
      settings_rev: 1,
      epoch: ready.epoch,
    })
    const updated = await waitFor(() =>
      app.addonGateway.list().find((item) => item.settings?.updated_at),
    )
    expect(updated.settings?.applied).toEqual(['runtime', 'engine'])
    expect(updated.settings?.pending).toEqual([])
    expect(updated.settings?.updated_at).toBeGreaterThan(0)
    await fake.close()
  })

  it('reports an invalid settings_update_ack instead of crashing the read loop', async () => {
    const events: Record<string, unknown>[] = []
    const { app, port } = await gateway({
      onEvent: (event: Record<string, unknown>) => events.push(event),
    })
    const fake = await startFakeWsAddon({ gatewayPort: port })
    await fake.ready
    await waitFor(() => app.addonGateway.list().find((item) => item.ready))
    fake.sendRaw({ type: 'settings_update_ack', applied: 'nope' })
    const invalid = await waitFor(() =>
      events.find((event) => event.type === 'settings_update_invalid'),
    )
    expect(String(invalid.error)).toContain('applied')
    await fake.close()
  })

  it('pushes a settings_update whose revision is scoped to the connection epoch', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({ gatewayPort: port })
    const ready = (await fake.ready) as { epoch: number }
    const view = await waitFor(() => app.addonGateway.list().find((item) => item.ready))

    const rev = app.addonGateway.updateSettings(view.instanceId, { engine: { default: 'eevee' } })
    expect(rev).toBe(1)
    const sent = await waitFor(() =>
      (fake.frames as Record<string, unknown>[]).find((frame) => frame.type === 'settings_update'),
    )
    expect(sent).toMatchObject({
      settings_rev: 1,
      epoch: ready.epoch,
      settings: { engine: { default: 'eevee' } },
    })

    fake.sendRaw({
      type: 'settings_update_ack',
      applied: ['engine'],
      failed: [],
      settings_rev: 1,
      epoch: ready.epoch,
    })
    const updated = await waitFor(() =>
      app.addonGateway.list().find((item) => (item.settings?.settings_rev ?? 0) === 1),
    )
    expect(updated.settings?.applied).toContain('engine')
    await fake.close()
  })

  it('ignores a stale or duplicated settings_update_ack', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({ gatewayPort: port })
    const ready = (await fake.ready) as { epoch: number }
    const view = await waitFor(() => app.addonGateway.list().find((item) => item.ready))
    app.addonGateway.updateSettings(view.instanceId, { capture: { shading: 'SOLID' } })

    const ack = {
      type: 'settings_update_ack',
      applied: ['capture'],
      failed: [],
      settings_rev: 1,
      epoch: ready.epoch,
    }
    fake.sendRaw(ack)
    const first = await waitFor(() =>
      app.addonGateway.list().find((item) => (item.settings?.settings_rev ?? 0) === 1),
    )
    const updatedAt = first.settings?.updated_at

    // Same revision again → duplicate; older revision on a new epoch → stale.
    fake.sendRaw(ack)
    fake.sendRaw({ ...ack, settings_rev: 0, epoch: ready.epoch + 1 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const after = app.addonGateway.list()[0]
    expect(after.settings?.settings_rev).toBe(1)
    expect(after.settings?.updated_at).toBe(updatedAt)
    expect(after.settings?.applied.filter((key) => key === 'capture')).toHaveLength(1)
    await fake.close()
  })

  it('applies an ack without a revision as revision 0', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({ gatewayPort: port })
    await fake.ready
    const view = await waitFor(() => app.addonGateway.list().find((item) => item.ready))
    app.addonGateway.updateSettings(view.instanceId, { engine: { default: 'workbench' } })

    // An older add-on knows nothing about revisions; the update must still land.
    fake.sendRaw({ type: 'settings_update_ack', applied: ['engine'], failed: [] })
    const updated = await waitFor(() =>
      app.addonGateway.list().find((item) => item.settings?.applied.includes('engine')),
    )
    expect(updated.settings?.settings_rev).toBe(0)
    await fake.close()
  })

  it('carries stale_tree entries from the ack into the instance view', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({
      gatewayPort: port,
      settingsAck: (sent: SentSettings) => {
        const ack = healthyAck(sent)
        return {
          ...ack,
          runtime: {
            ...(ack.runtime as Record<string, unknown>),
            stale_tree: [{ key: 'core/audit', disk: '2.2.0', loaded: '2.1.1' }],
          },
        }
      },
    })
    await fake.ready
    const view = await waitFor(() => app.addonGateway.list().find((item) => item.ready))
    expect(view.settings?.stale_tree).toEqual([
      { key: 'core/audit', disk: '2.2.0', loaded: '2.1.1' },
    ])
    await fake.close()
  })

  it('times out an add-on that never acks and records ack_timeout for doctor', async () => {
    const { app, port } = await gateway({ settingsAckTimeoutMs: 60 })
    const fake = await startFakeWsAddon({ gatewayPort: port, settingsAck: 'none' })
    fake.ready.catch(() => {})
    await waitFor(() => app.addonGateway.lastHandshakeError, 2000)
    const error = app.addonGateway.lastHandshakeError
    expect(error).toMatchObject({ stage: 'handshake', code: 'ack_timeout' })
    expect(String(error?.message)).toContain('60 ms')
    expect(String(error?.fix)).toContain('Blender')
    expect(app.addonGateway.list()).toEqual([])
    await fake.close()
  })

  it('refuses to register an instance whose runtime block failed', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({
      gatewayPort: port,
      settingsAck: (sent: SentSettings) => ({
        ...healthyAck(sent),
        applied: [],
        failed: [{ key: 'runtime', error: 'root_not_installed' }],
      }),
    })
    fake.ready.catch(() => {})
    await waitFor(() => app.addonGateway.lastHandshakeError)
    expect(app.addonGateway.lastHandshakeError).toMatchObject({ code: 'settings_failed' })
    expect(String(app.addonGateway.lastHandshakeError?.message)).toContain('root_not_installed')
    expect(app.addonGateway.list()).toEqual([])
    await fake.close()
  })

  it('refuses an instance whose tree does not match the host manifest', async () => {
    const { app, port } = await gateway()
    const fake = await startFakeWsAddon({
      gatewayPort: port,
      settingsAck: (sent: SentSettings) => ({
        ...healthyAck(sent),
        runtime: {
          root: sent.runtime.root,
          form: sent.runtime.form,
          manifest_mismatch: ['core/kit.py (changed)'],
          manifest_ms: 2,
          import_ms: 3,
        },
      }),
    })
    fake.ready.catch(() => {})
    await waitFor(() => app.addonGateway.lastHandshakeError)
    expect(app.addonGateway.lastHandshakeError).toMatchObject({ code: 'manifest_mismatch' })
    expect(String(app.addonGateway.lastHandshakeError?.message)).toContain('core/kit.py')
    expect(app.addonGateway.list()).toEqual([])
    await fake.close()
  })

  it('rejects a malformed ack with a structured handshake_error', async () => {
    const { app, port } = await gateway()
    const raw = new WebSocket('ws://127.0.0.1:' + String(port) + '/addon')
    const messages: Record<string, unknown>[] = []
    raw.addEventListener('message', (event: MessageEvent) => {
      messages.push(JSON.parse(String(event.data)) as Record<string, unknown>)
    })
    await new Promise<void>((resolve) => raw.addEventListener('open', () => resolve()))
    raw.send(
      JSON.stringify({
        type: 'handshake',
        instanceId: 'bad-ack',
        kind: 'user-gui',
        version: '2.1.1',
        protocol: 13,
        project: '',
        capabilities: [],
      }),
    )
    await waitFor(() => messages.find((msg) => msg.type === 'handshake_ok'))
    raw.send(JSON.stringify({ type: 'settings_ack', settings: { applied: 'nope' } }))
    const rejection = await waitFor(() => messages.find((msg) => msg.type === 'handshake_error'))
    expect(rejection).toMatchObject({ stage: 'handshake', code: 'invalid_field' })
    expect(String(rejection.message)).toContain('settings_ack')
    expect(app.addonGateway.list()).toEqual([])
    raw.close()
  })

  it('answers protocol_error for settings_ack before any handshake', async () => {
    const { app, port } = await gateway()
    const raw = new WebSocket('ws://127.0.0.1:' + String(port) + '/addon')
    const messages: Record<string, unknown>[] = []
    raw.addEventListener('message', (event: MessageEvent) => {
      messages.push(JSON.parse(String(event.data)) as Record<string, unknown>)
    })
    await new Promise<void>((resolve) => raw.addEventListener('open', () => resolve()))
    raw.send(JSON.stringify({ type: 'settings_ack', settings: {} }))
    const error = await waitFor(() => messages.find((msg) => msg.type === 'protocol_error'))
    expect(String(error.message)).toContain('settings_ack')
    expect(app.addonGateway.list()).toEqual([])
    raw.close()
  })
})


describe('settings.assets.root', () => {
  const saved: Record<string, string | undefined> = {}
  const keys = [
    'DSH_BLENDER_HOME',
    'DSH_BLENDER_PROFILE_HOME',
    'DSH_BLENDER_SHARED_HOME',
    'DSH_HOME',
  ]

  function resetEnv(): void {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    resetHomeCache()
  }

  for (const key of keys) saved[key] = process.env[key]
  afterEach(resetEnv)

  it('derives assets.root from explicit DSH_BLENDER_HOME and ignores SHARED_HOME', () => {
    const root = path.join(os.tmpdir(), 'dsh-assets-settings-tests')
    const explicit = path.join(root, 'explicit-home')
    const sharedA = path.join(root, 'shared-a')
    const sharedB = path.join(root, 'shared-b')
    delete process.env.DSH_BLENDER_PROFILE_HOME
    delete process.env.DSH_HOME
    process.env.DSH_BLENDER_HOME = explicit
    process.env.DSH_BLENDER_SHARED_HOME = sharedA
    resetHomeCache()
    const runtimeA = createRuntimeEnv()
    const builtA = buildSettings(runtimeA)
    expect(getHome()).toBe(path.resolve(explicit))
    expect((builtA.settings as Record<string, any>).assets).toEqual({
      root: runtimeA.paths.toBlenderPath(path.join(getHome(), 'assets')),
    })
    process.env.DSH_BLENDER_SHARED_HOME = sharedB
    resetHomeCache()
    const runtimeB = createRuntimeEnv()
    const builtB = buildSettings(runtimeB)
    expect(getHome()).toBe(path.resolve(explicit))
    expect((builtB.settings as Record<string, any>).assets.root).toBe(
      runtimeB.paths.toBlenderPath(path.join(explicit, 'assets')),
    )
    expect((builtB.settings as Record<string, any>).assets.root).toBe(
      (builtA.settings as Record<string, any>).assets.root,
    )
  })

  it('derives assets.root from profile-private DSH_BLENDER_PROFILE_HOME and ignores SHARED_HOME', () => {
    const root = path.join(os.tmpdir(), 'dsh-assets-settings-tests-profile')
    const profileHome = path.join(root, 'profile-home')
    const sharedA = path.join(root, 'shared-a')
    const sharedB = path.join(root, 'shared-b')
    delete process.env.DSH_BLENDER_HOME
    delete process.env.DSH_HOME
    process.env.DSH_BLENDER_PROFILE_HOME = profileHome
    process.env.DSH_BLENDER_SHARED_HOME = sharedA
    resetHomeCache()
    const runtimeA = createRuntimeEnv()
    const builtA = buildSettings(runtimeA)
    expect(getHome()).toBe(path.resolve(profileHome))
    expect((builtA.settings as Record<string, any>).assets).toEqual({
      root: runtimeA.paths.toBlenderPath(path.join(getHome(), 'assets')),
    })
    process.env.DSH_BLENDER_SHARED_HOME = sharedB
    resetHomeCache()
    const runtimeB = createRuntimeEnv()
    const builtB = buildSettings(runtimeB)
    expect(getHome()).toBe(path.resolve(profileHome))
    expect((builtB.settings as Record<string, any>).assets.root).toBe(
      runtimeB.paths.toBlenderPath(path.join(profileHome, 'assets')),
    )
    expect((builtB.settings as Record<string, any>).assets.root).toBe(
      (builtA.settings as Record<string, any>).assets.root,
    )
  })
})
