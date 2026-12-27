import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTripoModule } from '../../../../runtime/tripo/index.js'
import type {
  TripoModuleRequestClient,
  TripoModuleTransportFactory,
  TripoRuntime,
} from '../../../../runtime/tripo/index.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'
import { createTripoTaskStore } from '../../../../runtime/tripo/store.js'
import { TaskRecordTransactionCoordinator } from '../../../../runtime/tripo/store-transaction.js'
import type {
  TripoTaskPublicationExpected,
  TripoTaskRecord,
  TripoTaskStore,
} from '../../../../runtime/tripo/store.js'
import { buildGatewayApp } from '../../../../runtime/gateway/build.js'
import type { App } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { ensureHomeLayout } from '../../../../runtime/home.js'
import { readGatewayOwner } from '../../../../runtime/gateway/owner.js'
import { useIsolatedHome } from '../../../helpers/isolated-home'

useIsolatedHome('dsh-tripo-lifecycle-')

const KEY = 'tsk_live_lifecycle_secret_key_123456'
const SOURCE_ID = '123e4567-e89b-42d3-a456-426614174000'

class FakeClock {
  private current = 0
  private nextId = 1
  private readonly timers = new Map<number, { due: number; handler: () => void }>()

  now(): number {
    return this.current
  }

  setTimeout(handler: () => void, timeoutMs: number): unknown {
    const id = this.nextId
    this.nextId += 1
    this.timers.set(id, { due: this.current + timeoutMs, handler })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  pendingCount(): number {
    return this.timers.size
  }
}

interface FakeVaultState {
  vault: TripoCredentialVault
  availableCalls: number
  loadCalls: number
  events: string[]
}

function createFakeVault(events: string[] = []): FakeVaultState {
  const state: FakeVaultState = {
    availableCalls: 0,
    loadCalls: 0,
    events,
    vault: {
      async available() {
        state.availableCalls += 1
        events.push('vault-available')
        return true
      },
      async load() {
        state.loadCalls += 1
        events.push('vault-load')
        return null
      },
      async save(credential: TripoStoredCredential) {
        return {
          version: 1 as const,
          id: credential.id,
          region: credential.region,
          apiKey: credential.apiKey,
          ...(credential.label !== undefined ? { label: credential.label } : {}),
        }
      },
      async delete() {
        return false
      },
    },
  }
  return state
}

interface FakeTripoControls {
  fake: TripoRuntime
  startCalls: number
  disposeCalls: number
  ownerAtStart: string | null
  disposeGate?: Promise<void>
}

function createFakeTripo(options: {
  appRef: () => App | null
  startError?: Error
  disposeGate?: Promise<void>
}): FakeTripoControls {
  let startCalls = 0
  let disposeCalls = 0
  let ownerAtStart: string | null = null
  const fake = {
    async start() {
      startCalls += 1
      const app = options.appRef()
      ownerAtStart = app?.owner?.gatewayId ?? null
      if (options.startError) throw options.startError
    },
    async dispose() {
      disposeCalls += 1
      if (options.disposeGate) await options.disposeGate
    },
  } as unknown as TripoRuntime
  return {
    fake,
    get startCalls() {
      return startCalls
    },
    get disposeCalls() {
      return disposeCalls
    },
    get ownerAtStart() {
      return ownerAtStart
    },
  }
}

const apps: App[] = []

afterEach(async () => {
  for (const app of apps.splice(0)) {
    try {
      await app.stop()
    } catch {
      /* ignore */
    }
  }
  vi.restoreAllMocks()
})

function makeOptions(): Parameters<typeof buildGatewayApp>[0] {
  return {
    runtime: createRuntimeEnv(),
    port: 0,
    host: '127.0.0.1',
    homeLayout: ensureHomeLayout(),
  }
}

function sha256(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function makePublishingRecord(
  workspace: string,
  localRef: string,
  expected: TripoTaskPublicationExpected[],
): TripoTaskRecord {
  const iso = '2026-12-23T00:00:00.000Z'
  const finalDir = path.join(workspace, `tripo-${localRef.slice(0, 8)}`)
  return {
    schemaVersion: 1,
    localRef,
    remoteTaskId: SOURCE_ID,
    capability: 'rig_model',
    createdAt: iso,
    updatedAt: iso,
    pollWindowStartedAt: 1700000000000,
    remoteStatus: 'success',
    outcomeKind: 'files-and-data',
    outputDir: workspace,
    stagingDir: path.join(workspace, '.tripo-staging', localRef),
    finalDir,
    localStatus: 'pending_download',
    publication: { state: 'publishing', targetDir: finalDir, expected },
  }
}

describe('Tripo App lifecycle', () => {
  it('does not start tripo at construction and starts it once only after listening and writing owner', async () => {
    let app: App | null = null
    const controls = createFakeTripo({ appRef: () => app })
    app = buildGatewayApp({ ...makeOptions(), tripo: controls.fake })
    apps.push(app)
    expect(controls.startCalls).toBe(0)
    expect(controls.disposeCalls).toBe(0)
    const started = await app.start()
    expect(started.ok).toBe(true)
    expect(controls.startCalls).toBe(1)
    expect(app.owner).toBeTruthy()
    expect(controls.ownerAtStart).toBe(app.owner?.gatewayId)
    expect(readGatewayOwner(app.port)?.gatewayId).toBe(app.owner?.gatewayId)
    // Second start attempt is idempotent and must not double-start tripo.
    const second = await app.start()
    expect(second.ok).toBe(true)
    expect(controls.startCalls).toBe(1)
  })

  it('does not start tripo when listen fails and preserves the existing owner', async () => {
    const firstHolder: { app: App | null } = { app: null }
    const firstControls = createFakeTripo({ appRef: () => firstHolder.app })
    const first = buildGatewayApp({ ...makeOptions(), tripo: firstControls.fake })
    firstHolder.app = first
    apps.push(first)
    const firstStarted = await first.start()
    expect(firstStarted.ok).toBe(true)
    const port = first.port

    let second: App | null = null
    const secondControls = createFakeTripo({ appRef: () => second })
    second = buildGatewayApp({
      ...makeOptions(),
      port,
      tripo: secondControls.fake,
    })
    apps.push(second)
    const secondStarted = await second.start()
    expect(secondStarted.ok).toBe(false)
    expect(secondControls.startCalls).toBe(0)
    expect(readGatewayOwner(port)?.gatewayId).toBe(first.owner?.gatewayId)
  })

  it('rolls back listener/owner and disposes on tripo.start failure with structured startup error', async () => {
    let app: App | null = null
    const controls = createFakeTripo({
      appRef: () => app,
      startError: new Error('tripo start boom'),
    })
    app = buildGatewayApp({ ...makeOptions(), tripo: controls.fake })
    apps.push(app)
    const started = await app.start()
    expect(started.ok).toBe(false)
    expect(started.error).toMatchObject({
      stage: 'startup',
      code: 'tripo_start_failed',
    })
    expect(String(started.error?.message)).toContain('tripo start boom')
    expect(controls.startCalls).toBe(1)
    expect(controls.disposeCalls).toBe(1)
    expect(app.owner).toBeNull()
    expect(app.server.listening).toBe(false)
    expect(readGatewayOwner(started.port)).toBeNull()
  })

  it('stop awaits tripo.dispose before vision/supervisor and is idempotent/concurrent-safe', async () => {
    let resolveDispose: (() => void) | undefined
    const disposeGate = new Promise<void>((resolve) => {
      resolveDispose = resolve
    })
    let app: App | null = null
    const order: string[] = []
    const controls = createFakeTripo({
      appRef: () => app,
      disposeGate,
    })
    // Wrap dispose so ordering around the gate is visible.
    const originalDispose = controls.fake.dispose.bind(controls.fake)
    ;(controls.fake as unknown as { dispose: () => Promise<void> }).dispose = async () => {
      order.push('tripo-dispose-start')
      await originalDispose()
      order.push('tripo-dispose-end')
    }
    app = buildGatewayApp({ ...makeOptions(), tripo: controls.fake })
    apps.push(app)
    const started = await app.start()
    expect(started.ok).toBe(true)
    const visionDispose = vi.spyOn(app.vision!, 'dispose').mockImplementation(async () => {
      order.push('vision-dispose')
    })
    const supervisorDispose = vi.spyOn(app.supervisor!, 'dispose').mockImplementation(async () => {
      order.push('supervisor-dispose')
    })
    const stop1 = app.stop()
    const stop2 = app.stop()
    expect(stop1).toBe(stop2)
    await new Promise((resolve) => setImmediate(resolve))
    expect(order).toEqual(['tripo-dispose-start'])
    expect(visionDispose).not.toHaveBeenCalled()
    expect(supervisorDispose).not.toHaveBeenCalled()
    resolveDispose?.()
    await Promise.all([stop1, stop2])
    expect(order.indexOf('tripo-dispose-end')).toBeGreaterThan(order.indexOf('tripo-dispose-start'))
    expect(order.indexOf('vision-dispose')).toBeGreaterThan(order.indexOf('tripo-dispose-end'))
    expect(order.indexOf('supervisor-dispose')).toBeGreaterThan(order.indexOf('vision-dispose'))
    expect(controls.disposeCalls).toBe(1)
    await app.stop()
    expect(controls.disposeCalls).toBe(1)
  })

  it('old App stop does not remove a new App owner on the same port', async () => {
    let oldApp: App | null = null
    const oldControls = createFakeTripo({ appRef: () => oldApp })
    oldApp = buildGatewayApp({ ...makeOptions(), tripo: oldControls.fake })
    apps.push(oldApp)
    const oldStarted = await oldApp.start()
    expect(oldStarted.ok).toBe(true)
    const port = oldApp.port
    await oldApp.stop()
    expect(readGatewayOwner(port)).toBeNull()

    let newApp: App | null = null
    const newControls = createFakeTripo({ appRef: () => newApp })
    newApp = buildGatewayApp({ ...makeOptions(), port, tripo: newControls.fake })
    apps.push(newApp)
    const newStarted = await newApp.start()
    expect(newStarted.ok).toBe(true)
    const newOwnerId = newApp.owner?.gatewayId
    await oldApp.stop()
    expect(readGatewayOwner(port)?.gatewayId).toBe(newOwnerId)
  })

  it('old module disposer does not clear a new module instance timer', async () => {
    const clock = new FakeClock()
    const makeModule = (name: string) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tripo-${name}-`))
      const store = createTripoTaskStore(dir)
      const vault = createFakeVault()
      const transportFactory: TripoModuleTransportFactory = () => {
        const client: TripoModuleRequestClient = {
          async requestJson<T = unknown>(): Promise<T> {
            return {} as T
          },
        }
        return client
      }
      return createTripoModule({
        home: dir,
        env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
        vault: vault.vault,
        store,
        transportFactory,
        clock,
      })
    }
    const first = makeModule('old')
    const second = makeModule('new')
    await first.start()
    await second.start()
    expect(clock.pendingCount()).toBe(2)
    await first.dispose()
    expect(clock.pendingCount()).toBe(1)
    // New instance remains usable after old disposer ran.
    const catalog = await second.catalog()
    expect(catalog.operations).toHaveLength(30)
    await second.dispose()
    expect(clock.pendingCount()).toBe(0)
  })

  it('restart recovers publishing records before credential/task reconciliation', async () => {
    const home = process.env.DSH_BLENDER_HOME!
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-restart-ws-'))
    const content = Buffer.from('restart-published-artifact')
    const expected: TripoTaskPublicationExpected[] = [
      { role: 'model', relativePath: 'model.glb', bytes: content.length, sha256: sha256(content) },
    ]
    const record = makePublishingRecord(workspace, 'restart_ref', expected)
    const targetDir = record.publication!.targetDir
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(path.join(targetDir, 'model.glb'), content)
    const realStore = createTripoTaskStore(home)
    await realStore.write(record)
    const events: string[] = []
    const write = async (next: TripoTaskRecord) => {
      events.push(`store-write:${next.publication?.state ?? 'none'}:${next.localStatus ?? 'none'}`)
      return realStore.write(next)
    }
    const transactions = new TaskRecordTransactionCoordinator(
      (ref: string) => realStore.read(ref),
      write,
    )
    const loggingStore = {
      profileHome: realStore.profileHome,
      tasksDir: realStore.tasksDir,
      read: (ref: string) => realStore.read(ref),
      list: () => realStore.list(),
      remove: (ref: string) => realStore.remove(ref),
      write,
      transact: (ref: string, change: Parameters<TripoTaskStore['transact']>[1]) =>
        transactions.transact(ref, change),
      subscribe: () => () => {},
      reserveObservationTicket: (ref: string) => realStore.reserveObservationTicket(ref),
      pendingTransactionKeys: () => [],
    } as unknown as TripoTaskStore
    let transportCalls = 0
    const transportFactory: TripoModuleTransportFactory = () => {
      const client: TripoModuleRequestClient = {
        async requestJson<T = unknown>(_options: TripoRequestOptions): Promise<T> {
          transportCalls += 1
          throw new Error('restart recovery must not access transport')
        },
      }
      return client
    }
    const clock = new FakeClock()
    const vault = createFakeVault(events)
    const app = buildGatewayApp({
      ...makeOptions(),
      tripoOptions: {
        env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
        vault: vault.vault,
        store: loggingStore,
        transportFactory,
        clock,
      },
    })
    apps.push(app)
    const started = await app.start()
    expect(started.ok).toBe(true)
    const stored = await realStore.read('restart_ref')
    expect(stored?.localStatus).toBe('stored')
    expect(stored?.publication?.state).toBe('stored')
    expect(fs.readFileSync(path.join(targetDir, 'model.glb'))).toEqual(content)
    expect(transportCalls).toBe(0)
    const storeWriteIndex = events.findIndex((entry) => entry.startsWith('store-write:stored'))
    expect(storeWriteIndex).toBeGreaterThanOrEqual(0)
    const vaultLoadIndex = events.indexOf('vault-load')
    expect(vaultLoadIndex).toBeGreaterThanOrEqual(0)
    expect(storeWriteIndex).toBeLessThan(vaultLoadIndex)
    expect(clock.pendingCount()).toBe(1)
    await app.stop()
    expect(clock.pendingCount()).toBe(0)
    fs.rmSync(workspace, { recursive: true, force: true })
  })
})
