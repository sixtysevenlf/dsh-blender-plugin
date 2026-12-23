import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTripoConnections } from '../../../../runtime/tripo/connections.js'
import type {
  TripoConnectionsOptions,
  TripoTransportFactory,
  TripoTransportVerifier,
} from '../../../../runtime/tripo/connections.js'
import { parseTripoEnv } from '../../../../runtime/tripo/credentials.js'
import {
  normalizeTripoCredential,
  serializeTripoCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type {
  TripoCredentialSaveInput,
  TripoCredentialVault,
  TripoStoredCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import { credentialStoreUnavailableError } from '../../../../runtime/tripo/credential-vault.js'
import { OsKeyringVault } from '../../../../runtime/tripo/os-keyring-vault.js'
import type { KeyringBackendLike } from '../../../../runtime/tripo/os-keyring-vault.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'
import type { TripoRegion } from '../../../../runtime/tripo/types.js'
import type { TripoRequestOptions } from '../../../../runtime/tripo/transport.js'

const KEY = 'nonsecret-key-old-123456'
const NEW_KEY = 'nonsecret-key-new-654321'
const ENV_KEY = 'nonsecret-env-key-999999'
const SECRET_PATTERN_KEY = 'tsk_live_secret_like_key_123456'

class FakeVault implements TripoCredentialVault {
  stored: TripoStoredCredential | null = null
  availableFlag = true
  failAvailable = false
  failLoad = false
  failSave = false
  failDelete = false
  availableCalls = 0
  loadCalls = 0
  saveCalls = 0
  deleteCalls = 0
  events: string[] = []

  constructor(initial?: TripoStoredCredential) {
    this.stored = initial ?? null
  }

  async available(): Promise<boolean> {
    this.availableCalls += 1
    this.events.push('available')
    if (this.failAvailable) throw new Error('binding missing')
    return this.availableFlag
  }

  async load(): Promise<TripoStoredCredential | null> {
    this.loadCalls += 1
    this.events.push('load')
    if (this.failLoad) throw credentialStoreUnavailableError('load')
    return this.stored ? { ...this.stored } : null
  }

  async save(credential: TripoCredentialSaveInput): Promise<TripoStoredCredential> {
    this.saveCalls += 1
    this.events.push('save')
    if (this.failSave) throw credentialStoreUnavailableError('save')
    const normalized = normalizeTripoCredential(credential)
    this.stored = normalized
    return { ...normalized }
  }

  async delete(): Promise<boolean> {
    this.deleteCalls += 1
    this.events.push('delete')
    if (this.failDelete) throw credentialStoreUnavailableError('delete')
    if (this.stored === null) return false
    this.stored = null
    return true
  }
}

interface VerifyCall {
  credential: { region: TripoRegion; apiKey: string }
  options: TripoRequestOptions
}

function makeTransportFactory(
  events: string[] = [],
  options: {
    failFor?: (credential: { region: TripoRegion; apiKey: string }) => TripoModuleError | null
  } = {},
): { factory: TripoTransportFactory; calls: VerifyCall[]; mock: ReturnType<typeof vi.fn> } {
  const calls: VerifyCall[] = []
  const mock = vi.fn((credential: { region: TripoRegion; apiKey: string }) => {
    const verifier: TripoTransportVerifier = {
      async requestJson<T = unknown>(requestOptions: TripoRequestOptions): Promise<T> {
        events.push('verify')
        calls.push({ credential: { ...credential }, options: requestOptions })
        const failure = options.failFor?.(credential) ?? null
        if (failure) throw failure
        return { balance: 1 } as T
      },
    }
    return verifier
  })
  return { factory: mock as unknown as TripoTransportFactory, calls, mock }
}

function makeManager(
  vault: TripoCredentialVault,
  env: Record<string, string | undefined>,
  transport: { factory: TripoTransportFactory },
  extra: Partial<TripoConnectionsOptions> = {},
) {
  return createTripoConnections({
    profileHome: 'unused-profile',
    vault,
    env,
    transportFactory: transport.factory,
    ...extra,
  })
}

async function rejectError(promise: Promise<unknown>): Promise<TripoModuleError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(TripoModuleError)
    return error as TripoModuleError
  }
  throw new Error('expected a rejected TripoModuleError')
}

function seedCredential(overrides: Partial<TripoStoredCredential> = {}): TripoStoredCredential {
  return {
    version: 1,
    id: 'conn-11111111-1111-4111-8111-111111111111',
    region: 'ov',
    apiKey: KEY,
    label: 'old',
    ...overrides,
  }
}

let workspace: string
let profileHome: string

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-connections-'))
  profileHome = path.join(workspace, 'profile-a')
  fs.mkdirSync(profileHome)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Tripo connection env parsing and validation', () => {
  it('parses complete env pairs, treats absent/empty pairs as none and reports half/invalid pairs', () => {
    expect(parseTripoEnv({})).toEqual({ state: 'none' })
    expect(parseTripoEnv({ TRIPO_API_KEY: '', TRIPO_REGION: '' })).toEqual({ state: 'none' })
    expect(parseTripoEnv({ TRIPO_API_KEY: KEY, TRIPO_REGION: 'ov' })).toEqual({
      state: 'valid',
      region: 'ov',
      apiKey: KEY,
    })
    expect(parseTripoEnv({ TRIPO_API_KEY: KEY, TRIPO_REGION: 'cn' })).toEqual({
      state: 'valid',
      region: 'cn',
      apiKey: KEY,
    })
    const halfKey = parseTripoEnv({ TRIPO_API_KEY: KEY })
    expect(halfKey.state).toBe('invalid')
    if (halfKey.state === 'invalid') {
      expect(halfKey.error.code).toBe('tripo_invalid_configuration')
      expect(JSON.stringify(halfKey.error)).not.toContain(KEY)
    }
    const halfRegion = parseTripoEnv({ TRIPO_REGION: 'ov' })
    expect(halfRegion.state).toBe('invalid')
    const badRegion = parseTripoEnv({ TRIPO_API_KEY: KEY, TRIPO_REGION: 'eu' })
    expect(badRegion.state).toBe('invalid')
    if (badRegion.state === 'invalid') {
      expect(badRegion.error.details).toMatchObject({ field: 'TRIPO_REGION' })
    }
    const badKey = parseTripoEnv({ TRIPO_API_KEY: 'line\nkey', TRIPO_REGION: 'ov' })
    expect(badKey.state).toBe('invalid')
  })

  it('rejects half or invalid env on connect/state/active without touching the vault or transport', async () => {
    const cases: Array<[Record<string, string | undefined>, string]> = [
      [{ TRIPO_API_KEY: KEY }, 'TRIPO_REGION'],
      [{ TRIPO_REGION: 'ov' }, 'TRIPO_API_KEY'],
      [{ TRIPO_API_KEY: KEY, TRIPO_REGION: 'eu' }, 'TRIPO_REGION'],
      [{ TRIPO_API_KEY: 'line\nkey', TRIPO_REGION: 'ov' }, 'TRIPO_API_KEY'],
    ]
    for (const [env, field] of cases) {
      const vault = new FakeVault()
      const events: string[] = []
      const transport = makeTransportFactory(events)
      const manager = makeManager(vault, env, transport)
      const connectError = await rejectError(
        manager.connect({ region: 'ov', apiKey: NEW_KEY, label: 'new' }),
      )
      expect(connectError.code).toBe('tripo_invalid_configuration')
      expect(connectError.details).toMatchObject({ field })
      expect(vault.saveCalls).toBe(0)
      expect(vault.events).toEqual([])
      expect(transport.mock).not.toHaveBeenCalled()
      const stateError = await rejectError(manager.state())
      expect(stateError.code).toBe('tripo_invalid_configuration')
      const activeError = await rejectError(manager.activeCredential())
      expect(activeError.code).toBe('tripo_invalid_configuration')
    }
  })
})

describe('Tripo connections connect flow and persistence', () => {
  it('verifies only the candidate key with free GET balance before saving and returns an active keyring view', async () => {
    const vault = new FakeVault()
    const events = vault.events
    const transport = makeTransportFactory(events)
    const manager = makeManager(vault, {}, transport)
    expect(await manager.state()).toEqual({ connections: [], store: { available: true } })
    expect((await rejectError(manager.activeCredential())).code).toBe('tripo_not_connected')

    const view = await manager.connect({ region: 'ov', apiKey: KEY, label: 'work' })
    expect(view).toMatchObject({
      label: 'work',
      region: 'ov',
      source: 'keyring',
      status: 'connected',
      active: true,
    })
    expect(view.id).toMatch(/^conn-[0-9a-f-]{36}$/)
    expect(transport.calls).toHaveLength(1)
    expect(transport.calls[0].credential).toEqual({ region: 'ov', apiKey: KEY })
    expect(transport.calls[0].options).toMatchObject({
      method: 'GET',
      path: '/account/balance',
      safetyClass: 'safe-read',
    })
    expect(JSON.stringify(transport.calls[0].options)).not.toContain(KEY)
    // Verification happens strictly before save.
    expect(events.filter((event) => event === 'verify' || event === 'save')).toEqual([
      'verify',
      'save',
    ])
    expect(vault.saveCalls).toBe(1)
    expect(vault.stored).toMatchObject({
      version: 1,
      id: view.id,
      region: 'ov',
      apiKey: KEY,
      label: 'work',
    })
    expect(JSON.stringify(view)).not.toContain(KEY)
    const active = await manager.activeCredential()
    expect(active).toEqual({
      source: 'keyring',
      id: view.id,
      region: 'ov',
      apiKey: KEY,
      label: 'work',
    })
    const state = await manager.state()
    expect(state.connections).toEqual([view])
    expect(state.store).toEqual({ available: true })
    expect(JSON.stringify(state)).not.toContain(KEY)
  })

  it('does not save or activate when candidate verification fails and normalizes tripo_auth_invalid', async () => {
    const vault = new FakeVault()
    const transport = makeTransportFactory([], {
      failFor: () =>
        new TripoModuleError({
          code: 'tripo_auth_invalid',
          message: `invalid key ${NEW_KEY}`,
          retryable: false,
          details: { echo: NEW_KEY },
        }),
    })
    const manager = makeManager(vault, {}, transport)
    const error = await rejectError(
      manager.connect({ region: 'ov', apiKey: NEW_KEY, label: 'bad' }),
    )
    expect(error.code).toBe('tripo_auth_invalid')
    expect(error.retryable).toBe(false)
    expect(JSON.stringify(error)).not.toContain(NEW_KEY)
    expect(vault.saveCalls).toBe(0)
    expect(vault.stored).toBeNull()
    expect((await manager.state()).connections).toEqual([])
    expect((await rejectError(manager.activeCredential())).code).toBe('tripo_not_connected')
  })

  it('preserves the old stored connection on verification or save failure', async () => {
    const vault = new FakeVault(seedCredential())
    let failNew = false
    const transport = makeTransportFactory([], {
      failFor: (_credential) =>
        failNew
          ? new TripoModuleError({
              code: 'tripo_auth_invalid',
              message: 'bad candidate',
              retryable: false,
            })
          : null,
    })
    const manager = makeManager(vault, {}, transport)
    const oldId = vault.stored?.id as string

    failNew = true
    const verifyError = await rejectError(
      manager.connect({ region: 'cn', apiKey: NEW_KEY, label: 'new-label' }),
    )
    expect(verifyError.code).toBe('tripo_auth_invalid')
    expect(vault.saveCalls).toBe(0)
    expect(vault.stored).toEqual(seedCredential())
    let state = await manager.state()
    expect(state.connections).toEqual([
      {
        id: oldId,
        label: 'old',
        region: 'ov',
        source: 'keyring',
        status: 'connected',
        active: true,
      },
    ])
    expect((await manager.activeCredential()).apiKey).toBe(KEY)

    failNew = false
    vault.failSave = true
    const saveError = await rejectError(
      manager.connect({ region: 'cn', apiKey: NEW_KEY, label: 'new-label' }),
    )
    expect(saveError.code).toBe('tripo_credential_store_unavailable')
    expect(saveError.details).toMatchObject({ operation: 'save' })
    expect(JSON.stringify(saveError)).not.toContain(NEW_KEY)
    expect(vault.stored).toEqual(seedCredential())
    state = await manager.state()
    expect(state.connections[0]).toMatchObject({ id: oldId, label: 'old', active: true })
    expect((await manager.activeCredential()).apiKey).toBe(KEY)

    vault.failSave = false
    const newView = await manager.connect({ region: 'cn', apiKey: NEW_KEY, label: 'new-label' })
    expect(newView.id).not.toBe(oldId)
    expect(newView).toMatchObject({
      region: 'cn',
      label: 'new-label',
      source: 'keyring',
      active: true,
    })
    expect((await manager.activeCredential()).apiKey).toBe(NEW_KEY)
  })

  it('keeps env active and only writes/replaces stored on connect when env is complete', async () => {
    const vault = new FakeVault(seedCredential())
    const events = vault.events
    const transport = makeTransportFactory(events)
    const manager = makeManager(vault, { TRIPO_API_KEY: ENV_KEY, TRIPO_REGION: 'ov' }, transport)
    let state = await manager.state()
    expect(state.connections).toEqual([
      { id: 'env', region: 'ov', source: 'env', status: 'connected', active: true },
      {
        id: 'conn-11111111-1111-4111-8111-111111111111',
        label: 'old',
        region: 'ov',
        source: 'keyring',
        status: 'connected',
        active: false,
      },
    ])
    expect((await manager.activeCredential()).apiKey).toBe(ENV_KEY)

    const view = await manager.connect({ region: 'ov', apiKey: NEW_KEY, label: 'secondary' })
    expect(view).toMatchObject({
      label: 'secondary',
      source: 'keyring',
      status: 'connected',
      active: false,
    })
    expect(transport.calls[0].credential).toEqual({ region: 'ov', apiKey: NEW_KEY })
    expect(vault.saveCalls).toBe(1)
    expect(await manager.activeCredential()).toMatchObject({
      source: 'env',
      id: 'env',
      apiKey: ENV_KEY,
    })
    state = await manager.state()
    expect(state.connections.find((entry) => entry.id === 'env')?.active).toBe(true)
    expect(state.connections.find((entry) => entry.id === view.id)?.active).toBe(false)
    expect(JSON.stringify(state)).not.toContain(ENV_KEY)
    expect(JSON.stringify(state)).not.toContain(NEW_KEY)

    // Save failure with env active leaves the old stored entry and env active unchanged.
    vault.failSave = true
    const saveError = await rejectError(
      manager.connect({ region: 'ov', apiKey: 'nonsecret-third-key-111', label: 'third' }),
    )
    expect(saveError.code).toBe('tripo_credential_store_unavailable')
    expect(vault.stored).toMatchObject({ id: view.id, apiKey: NEW_KEY, label: 'secondary' })
    expect((await manager.activeCredential()).apiKey).toBe(ENV_KEY)
    vault.failSave = false

    // Deleting the non-active stored connection only touches the vault; env still authenticates.
    await manager.disconnect(view.id)
    expect(vault.deleteCalls).toBe(1)
    expect(vault.stored).toBeNull()
    state = await manager.state()
    expect(state.connections).toEqual([
      { id: 'env', region: 'ov', source: 'env', status: 'connected', active: true },
    ])
    expect((await manager.activeCredential()).apiKey).toBe(ENV_KEY)
    const envDeleteCalls = vault.deleteCalls
    const envError = await rejectError(manager.disconnect('env'))
    expect(envError.code).toBe('tripo_connection_readonly')
    expect(vault.deleteCalls).toBe(envDeleteCalls)
    expect((await manager.activeCredential()).apiKey).toBe(ENV_KEY)
  })

  it('recovers the same connection on a new instance and isolates two profile namespaces', async () => {
    const profileB = path.join(workspace, 'profile-b')
    fs.mkdirSync(profileB)
    const entries = new Map<string, string>()
    const backend: KeyringBackendLike = {
      createEntry(service: string, account: string) {
        const mapKey = `${service}|${account}`
        return {
          setPassword(password: string) {
            entries.set(mapKey, password)
          },
          getPassword() {
            return entries.get(mapKey) ?? null
          },
          deletePassword() {
            return entries.delete(mapKey)
          },
        }
      },
    }
    const vaultA = new OsKeyringVault({ profileHome, backend })
    const transport = makeTransportFactory()
    const managerA = createTripoConnections({
      profileHome,
      vault: vaultA,
      env: {},
      transportFactory: transport.factory,
    })
    const viewA = await managerA.connect({ region: 'ov', apiKey: KEY, label: 'profile-a' })

    const vaultA2 = new OsKeyringVault({ profileHome, backend })
    const managerA2 = createTripoConnections({
      profileHome,
      vault: vaultA2,
      env: {},
      transportFactory: makeTransportFactory().factory,
    })
    const recovered = await managerA2.state()
    expect(recovered.store).toEqual({ available: true })
    expect(recovered.connections).toEqual([viewA])
    expect((await managerA2.activeCredential()).apiKey).toBe(KEY)

    const vaultB = new OsKeyringVault({ profileHome: profileB, backend })
    const transportB = makeTransportFactory()
    const managerB = createTripoConnections({
      profileHome: profileB,
      vault: vaultB,
      env: {},
      transportFactory: transportB.factory,
    })
    expect((await managerB.state()).connections).toEqual([])
    expect((await rejectError(managerB.activeCredential())).code).toBe('tripo_not_connected')
    const viewB = await managerB.connect({ region: 'ov', apiKey: NEW_KEY, label: 'profile-b' })
    expect(viewB.id).not.toBe(viewA.id)
    expect((await managerA2.activeCredential()).apiKey).toBe(KEY)
    expect((await managerB.activeCredential()).apiKey).toBe(NEW_KEY)

    await managerA2.disconnect(viewA.id)
    expect((await managerA2.state()).connections).toEqual([])
    expect((await managerB.state()).connections).toEqual([viewB])
    expect((await managerB.activeCredential()).apiKey).toBe(NEW_KEY)
    expect(fs.readdirSync(profileHome)).toEqual([])
    expect(fs.readdirSync(profileB)).toEqual([])
  })
})

describe('Tripo connections vault failures, disconnect and redaction', () => {
  it('normalizes unavailable vault/load/save failures without fallback or candidate activation', async () => {
    const vault = new FakeVault()
    vault.availableFlag = false
    const transport = makeTransportFactory()
    const manager = makeManager(vault, {}, transport)
    const state = await manager.state()
    expect(state.connections).toEqual([])
    expect(state.store.available).toBe(false)
    expect(state.store.error?.code).toBe('tripo_credential_store_unavailable')
    const connectError = await rejectError(
      manager.connect({ region: 'ov', apiKey: KEY, label: 'x' }),
    )
    expect(connectError.code).toBe('tripo_credential_store_unavailable')
    expect(transport.mock).not.toHaveBeenCalled()
    expect(vault.saveCalls).toBe(0)

    const loadVault = new FakeVault()
    loadVault.failLoad = true
    const loadTransport = makeTransportFactory()
    const loadManager = makeManager(loadVault, {}, loadTransport)
    const loadState = await loadManager.state()
    expect(loadState.store.available).toBe(false)
    expect(loadState.store.error?.code).toBe('tripo_credential_store_unavailable')
    const loadConnect = await rejectError(loadManager.connect({ region: 'ov', apiKey: KEY }))
    expect(loadConnect.code).toBe('tripo_credential_store_unavailable')
    expect(loadTransport.mock).not.toHaveBeenCalled()
    expect(loadVault.saveCalls).toBe(0)

    // Env-only remains usable when the vault is unavailable; connect still cannot save.
    const envVault = new FakeVault()
    envVault.availableFlag = false
    const envTransport = makeTransportFactory()
    const envManager = makeManager(
      envVault,
      { TRIPO_API_KEY: ENV_KEY, TRIPO_REGION: 'ov' },
      envTransport,
    )
    const envState = await envManager.state()
    expect(envState.connections).toEqual([
      { id: 'env', region: 'ov', source: 'env', status: 'connected', active: true },
    ])
    expect(envState.store.available).toBe(false)
    expect((await envManager.activeCredential()).apiKey).toBe(ENV_KEY)
    const envConnect = await rejectError(envManager.connect({ region: 'ov', apiKey: NEW_KEY }))
    expect(envConnect.code).toBe('tripo_credential_store_unavailable')
    expect(envTransport.mock).not.toHaveBeenCalled()
    expect(JSON.stringify(envState)).not.toContain(ENV_KEY)
    expect(JSON.stringify(envConnect)).not.toContain(NEW_KEY)
  })

  it('disconnects only the matching stored id, normalizes delete failures and keeps env read-only', async () => {
    const vault = new FakeVault(seedCredential())
    const transport = makeTransportFactory()
    const manager = makeManager(vault, {}, transport)
    const storedId = (await manager.state()).connections[0].id

    const unknownError = await rejectError(manager.disconnect('conn-unknown'))
    expect(unknownError.code).toBe('tripo_invalid_request')
    expect(unknownError.details).toMatchObject({ field: 'id' })
    expect(vault.deleteCalls).toBe(0)
    expect((await manager.activeCredential()).apiKey).toBe(KEY)

    vault.failDelete = true
    const deleteError = await rejectError(manager.disconnect(storedId))
    expect(deleteError.code).toBe('tripo_credential_store_unavailable')
    expect(deleteError.details).toMatchObject({ operation: 'delete' })
    expect(vault.stored).toEqual(seedCredential())
    expect((await manager.state()).connections[0]).toMatchObject({ id: storedId, active: true })
    expect((await manager.activeCredential()).apiKey).toBe(KEY)
    vault.failDelete = false

    await manager.disconnect(storedId)
    expect(vault.deleteCalls).toBe(2)
    expect(vault.stored).toBeNull()
    expect((await manager.state()).connections).toEqual([])
    expect((await rejectError(manager.activeCredential())).code).toBe('tripo_not_connected')
    expect((await rejectError(manager.disconnect(storedId))).code).toBe('tripo_invalid_request')
    const readonly = await rejectError(manager.disconnect('env'))
    expect(readonly.code).toBe('tripo_connection_readonly')
    expect(vault.deleteCalls).toBe(2)
  })

  it('redacts labels/errors/DTOs/state and never logs candidate or stored keys', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const vault = new FakeVault()
    const transport = makeTransportFactory([], {
      failFor: (credential) =>
        credential.apiKey === SECRET_PATTERN_KEY
          ? new TripoModuleError({
              code: 'tripo_auth_invalid',
              message: `Bearer ${SECRET_PATTERN_KEY} bad ${SECRET_PATTERN_KEY}`,
              retryable: false,
              details: { echo: SECRET_PATTERN_KEY },
            })
          : null,
    })
    const manager = makeManager(vault, { TRIPO_API_KEY: ENV_KEY, TRIPO_REGION: 'ov' }, transport)
    const view = await manager.connect({
      region: 'ov',
      apiKey: KEY,
      label: `key is ${KEY} and ${SECRET_PATTERN_KEY}`,
    })
    expect(view.label).toBeDefined()
    expect(view.label).not.toContain(KEY)
    expect(view.label).not.toContain(SECRET_PATTERN_KEY)
    expect(vault.stored?.label).not.toContain(KEY)
    expect(JSON.stringify(view)).not.toContain(KEY)
    const state = await manager.state()
    expect(JSON.stringify(state)).not.toContain(KEY)
    expect(JSON.stringify(state)).not.toContain(ENV_KEY)
    expect(JSON.stringify(state)).not.toContain(SECRET_PATTERN_KEY)

    const failError = await rejectError(
      manager.connect({ region: 'ov', apiKey: SECRET_PATTERN_KEY, label: 'bad' }),
    )
    expect(failError.code).toBe('tripo_auth_invalid')
    expect(JSON.stringify(failError)).not.toContain(SECRET_PATTERN_KEY)
    const logs = [
      ...logSpy.mock.calls,
      ...infoSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
      ...debugSpy.mock.calls,
    ].flat()
    expect(logs.join(' ')).not.toContain(KEY)
    expect(logs.join(' ')).not.toContain(ENV_KEY)
    expect(logs.join(' ')).not.toContain(SECRET_PATTERN_KEY)
  })

  it('leaves cn unregistered on connect while keeping env cn state structurally visible', async () => {
    const vault = new FakeVault()
    const manager = createTripoConnections({
      profileHome,
      vault,
      env: {},
    })
    const regionError = await rejectError(
      manager.connect({ region: 'cn', apiKey: KEY, label: 'cn' }),
    )
    expect(regionError.code).toBe('tripo_region_unavailable')
    expect(vault.saveCalls).toBe(0)
    expect((await manager.state()).connections).toEqual([])

    const envManager = makeManager(
      new FakeVault(),
      { TRIPO_API_KEY: ENV_KEY, TRIPO_REGION: 'cn' },
      makeTransportFactory(),
    )
    const envState = await envManager.state()
    expect(envState.connections).toEqual([
      { id: 'env', region: 'cn', source: 'env', status: 'connected', active: true },
    ])
    expect(await envManager.activeCredential()).toMatchObject({
      source: 'env',
      region: 'cn',
      apiKey: ENV_KEY,
    })
  })

  it('validates connection inputs and generated credential serialization locally', async () => {
    const vault = new FakeVault()
    const transport = makeTransportFactory()
    const manager = makeManager(vault, {}, transport)
    for (const [input, field] of [
      [{ region: 'eu', apiKey: KEY }, 'region'],
      [{ region: 'ov', apiKey: '' }, 'apiKey'],
      [{ region: 'ov', apiKey: 'a\nb' }, 'apiKey'],
      [{ region: 'ov', apiKey: KEY, label: 'a\nb' }, 'label'],
    ] as Array<[Record<string, unknown>, string]>) {
      const error = await rejectError(
        manager.connect(input as unknown as { region: TripoRegion; apiKey: string }),
      )
      expect(error.code).toBe('tripo_invalid_configuration')
      expect(error.details).toMatchObject({ field })
    }
    expect(transport.mock).not.toHaveBeenCalled()
    expect(vault.saveCalls).toBe(0)
    const serialized = serializeTripoCredential(seedCredential())
    expect(Object.keys(JSON.parse(serialized) as object).sort()).toEqual([
      'apiKey',
      'id',
      'label',
      'region',
      'version',
    ])
  })
})
