import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as tripoIndex from '../../../../runtime/tripo/index.js'
import * as engineFacade from '../../../../runtime/engine.js'
import { createTripoModule } from '../../../../runtime/tripo/index.js'
import type {
  TripoModuleOptions,
  TripoModuleRequestClient,
  TripoModuleTransportFactory,
  TripoRuntime,
} from '../../../../runtime/tripo/index.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'
import { buildGatewayApp } from '../../../../runtime/gateway/build.js'
import type { App } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { ensureHomeLayout } from '../../../../runtime/home.js'
import { useIsolatedHome } from '../../../helpers/isolated-home'

useIsolatedHome('dsh-tripo-wire-')

const KEY = 'tsk_live_wire_secret_key_123456'

interface FakeVaultState {
  vault: TripoCredentialVault
  availableCalls: number
  loadCalls: number
  saveCalls: number
  deleteCalls: number
}

function createFakeVault(): FakeVaultState {
  let stored: TripoStoredCredential | null = null
  const state: FakeVaultState = {
    availableCalls: 0,
    loadCalls: 0,
    saveCalls: 0,
    deleteCalls: 0,
    vault: {
      async available() {
        state.availableCalls += 1
        return true
      },
      async load() {
        state.loadCalls += 1
        return stored ? { ...stored } : null
      },
      async save(credential) {
        state.saveCalls += 1
        stored = {
          version: 1,
          id: credential.id,
          region: credential.region,
          apiKey: credential.apiKey,
          ...(credential.label !== undefined ? { label: credential.label } : {}),
        }
        return { ...stored }
      },
      async delete() {
        state.deleteCalls += 1
        if (!stored) return false
        stored = null
        return true
      },
    },
  }
  return state
}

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

  advanceNext(): void {
    let best: [number, { due: number; handler: () => void }] | null = null
    for (const entry of this.timers.entries()) {
      if (!best || entry[1].due < best[1].due) best = entry
    }
    if (!best) throw new Error('no timer')
    this.timers.delete(best[0])
    this.current = best[1].due
    best[1].handler()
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

function makeTransportFactory(calls: Array<TripoRequestOptions>): TripoModuleTransportFactory {
  return (credential) => {
    const client: TripoModuleRequestClient = {
      async requestJson<T = unknown>(options: TripoRequestOptions): Promise<T> {
        calls.push(options)
        if (options.path === '/account/balance') {
          return {
            balance: 100,
            frozen: 0,
            currency: 'USD',
            balance_amount: '100.00',
            frozen_amount: '0.00',
          } as T
        }
        return {} as T
      },
    }
    void credential
    return client
  }
}

function buildAppWithTripo(tripo: TripoRuntime): App {
  const app = buildGatewayApp({
    runtime: createRuntimeEnv(),
    port: 0,
    host: '127.0.0.1',
    homeLayout: ensureHomeLayout(),
    tripo,
  })
  apps.push(app)
  return app
}

describe('Tripo Gateway wiring', () => {
  it('injects the same Tripo module into engine deps and App with the public surface', async () => {
    const vault = createFakeVault()
    const transportCalls: TripoRequestOptions[] = []
    const clock = new FakeClock()
    const tripo = createTripoModule({
      home: process.env.DSH_BLENDER_HOME!,
      env: {},
      vault: vault.vault,
      transportFactory: makeTransportFactory(transportCalls),
      clock,
    })
    const app = buildAppWithTripo(tripo)
    expect(app.tripo).toBe(tripo)
    expect(app.engine.tripo).toBe(tripo)
    expect(app.context.tripo).toBe(tripo)
    expect(Object.isFrozen(tripo)).toBe(true)
    const publicKeys = Object.keys(tripo).sort()
    expect(publicKeys).toEqual([
      'account',
      'catalog',
      'connections',
      'dispose',
      'files',
      'maskSessions',
      'prepare',
      'queryTasks',
      'start',
      'submit',
      'task',
      'tasks',
      'wait',
    ])
    for (const key of [
      'catalog',
      'prepare',
      'submit',
      'task',
      'queryTasks',
      'tasks',
      'wait',
      'start',
      'dispose',
    ]) {
      expect(typeof (tripo as unknown as Record<string, unknown>)[key]).toBe('function')
    }
    for (const key of ['account', 'files', 'maskSessions', 'connections']) {
      expect(typeof (tripo as unknown as Record<string, unknown>)[key]).toBe('object')
    }
    // Offline catalog needs no credentials and touches no vault.
    const catalog = await tripo.catalog()
    expect(catalog.operations).toHaveLength(30)
    expect(vault.availableCalls).toBe(0)
    expect(vault.loadCalls).toBe(0)
    expect(clock.pendingCount()).toBe(0)
    // Other authenticated calls fail closed via tripo_not_connected with fake vault only.
    await expect(tripo.account.balance()).rejects.toMatchObject({
      code: 'tripo_not_connected',
      retryable: false,
    })
    expect(vault.availableCalls).toBeGreaterThan(0)
    expect(transportCalls).toEqual([])
    expect(fs.existsSync(path.join(process.env.DSH_BLENDER_HOME!, 'state', 'tripo', 'tasks'))).toBe(
      false,
    )
  })

  it('supports fake vault/transport/env via tripoOptions without real keyring or construction timers', async () => {
    const vault = createFakeVault()
    const transportCalls: TripoRequestOptions[] = []
    const clock = new FakeClock()
    const options: TripoModuleOptions = {
      env: { TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' },
      vault: vault.vault,
      transportFactory: makeTransportFactory(transportCalls),
      clock,
    }
    const app = buildGatewayApp({
      runtime: createRuntimeEnv(),
      port: 0,
      host: '127.0.0.1',
      homeLayout: ensureHomeLayout(),
      tripoOptions: options,
    })
    apps.push(app)
    expect(app.tripo).toBeDefined()
    expect(app.engine.tripo).toBe(app.tripo)
    expect(vault.availableCalls).toBe(0)
    expect(vault.loadCalls).toBe(0)
    expect(clock.pendingCount()).toBe(0)
    expect(transportCalls).toEqual([])

    // start after listen schedules the reconciler timer exactly once; catalog stays offline.
    const started = await app.start()
    expect(started.ok).toBe(true)
    expect(clock.pendingCount()).toBe(1)
    expect(clock.pendingCount()).toBeGreaterThan(0)
    const catalog = await app.tripo!.catalog()
    expect(catalog.operations).toHaveLength(30)
    const balance = await app.tripo!.account.balance()
    expect(balance.balance).toBe(100)
    expect(transportCalls).toHaveLength(1)
    expect(transportCalls[0]).toMatchObject({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
    })
    await app.stop()
    expect(clock.pendingCount()).toBe(0)
  })

  it('does not export Tripo runtime through runtime/engine.ts and keeps contract counts unchanged', () => {
    expect('createTripoModule' in engineFacade).toBe(false)
    expect('resolveGatewayTripo' in engineFacade).toBe(false)
    expect('TripoModuleError' in engineFacade).toBe(false)
    expect('createTripoModule' in tripoIndex).toBe(true)
    expect('resolveGatewayTripo' in tripoIndex).toBe(false)
    expect('createTripoRuntime' in tripoIndex).toBe(false)
    const counts = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'contracts/derived/counts.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(counts).toMatchObject({
      tools: 6,
      families: 36,
      ops: 239,
      commands: 25,
      wireCommands: 26,
      protocol: 13,
      contractPaths: 29,
      routeDefs: 23,
    })
  })
})
