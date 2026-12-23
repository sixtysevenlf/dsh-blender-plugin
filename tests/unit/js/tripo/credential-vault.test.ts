import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TRIPO_KEYRING_SERVICE,
  credentialStoreUnavailableError,
  deriveTripoKeyringAccount,
  parseTripoCredentialPayload,
  serializeTripoCredential,
} from '../../../../runtime/tripo/credential-vault.js'
import type { TripoCredentialSaveInput } from '../../../../runtime/tripo/credential-vault.js'
import {
  OsKeyringVault,
  createOsKeyringVault,
} from '../../../../runtime/tripo/os-keyring-vault.js'
import type {
  KeyringBackendLike,
  KeyringEntryLike,
  KeyringModuleLike,
} from '../../../../runtime/tripo/os-keyring-vault.js'
import { TripoModuleError } from '../../../../runtime/tripo/errors.js'

const KEY = 'test-nonsecret-credential-value-123'
const ID = 'conn-12345678-1234-4123-8123-123456789012'

let root: string
let profileHome: string
let otherProfileHome: string

function createFakeBackend(): {
  backend: KeyringBackendLike
  getStored: () => string | null
  setStored: (value: string | null) => void
  setFailSet: (value: boolean) => void
  setFailGet: (value: boolean) => void
  setFailDelete: (value: boolean) => void
  setFailCreate: (value: boolean) => void
  getService: () => string
  getAccount: () => string
  getCreateCount: () => number
} {
  let stored: string | null = null
  let failSet = false
  let failGet = false
  let failDelete = false
  let failCreate = false
  let service = ''
  let account = ''
  let createCount = 0
  const entry: KeyringEntryLike = {
    setPassword(password: string) {
      if (failSet) throw new Error('backend write failed')
      stored = password
    },
    getPassword() {
      if (failGet) throw new Error('backend read failed')
      return stored
    },
    deletePassword() {
      if (failDelete) throw new Error('backend delete failed')
      if (stored === null) return false
      stored = null
      return true
    },
  }
  const backend: KeyringBackendLike = {
    createEntry(entryService: string, entryAccount: string) {
      createCount += 1
      if (failCreate) throw new Error('native binding missing')
      service = entryService
      account = entryAccount
      return entry
    },
  }
  return {
    backend,
    getStored: () => stored,
    setStored: (value) => {
      stored = value
    },
    setFailSet: (value) => {
      failSet = value
    },
    setFailGet: (value) => {
      failGet = value
    },
    setFailDelete: (value) => {
      failDelete = value
    },
    setFailCreate: (value) => {
      failCreate = value
    },
    getService: () => service,
    getAccount: () => account,
    getCreateCount: () => createCount,
  }
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full))
    else out.push(full)
  }
  return out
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

function captureError(fn: () => unknown): TripoModuleError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(TripoModuleError)
    return error as TripoModuleError
  }
  throw new Error('expected TripoModuleError')
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tripo-vault-'))
  profileHome = path.join(root, 'profile-a')
  otherProfileHome = path.join(root, 'profile-b')
  fs.mkdirSync(profileHome)
  fs.mkdirSync(otherProfileHome)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Tripo credential payload codec and profile namespace', () => {
  it('serializes only the versioned whitelist and strips unknown fields', () => {
    const raw = serializeTripoCredential({
      version: 1,
      id: ID,
      region: 'ov',
      apiKey: KEY,
      label: 'work',
      extraField: 'must-not-persist',
      nested: { secret: KEY },
    } as unknown as TripoCredentialSaveInput)
    const parsed = JSON.parse(raw) as Record<string, unknown>
    expect(parsed).toEqual({
      version: 1,
      id: ID,
      region: 'ov',
      apiKey: KEY,
      label: 'work',
    })
    expect(Object.keys(parsed).sort()).toEqual(['apiKey', 'id', 'label', 'region', 'version'])
    expect(raw).not.toContain('must-not-persist')
    expect(raw).not.toContain('nested')
    expect(raw).not.toContain('extraField')

    const noLabel = serializeTripoCredential({
      id: ID,
      region: 'cn',
      apiKey: KEY,
    } as TripoCredentialSaveInput)
    expect(Object.keys(JSON.parse(noLabel) as object).sort()).toEqual([
      'apiKey',
      'id',
      'region',
      'version',
    ])
    expect(parseTripoCredentialPayload(raw)).toEqual({
      version: 1,
      id: ID,
      region: 'ov',
      apiKey: KEY,
      label: 'work',
    })
  })

  it('rejects invalid fields with named local validation errors', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['version', { version: 2, id: ID, region: 'ov', apiKey: KEY }],
      ['id', { id: 'conn-not-a-uuid', region: 'ov', apiKey: KEY }],
      ['region', { id: ID, region: 'eu', apiKey: KEY }],
      ['apiKey', { id: ID, region: 'ov', apiKey: '' }],
      ['apiKey', { id: ID, region: 'ov', apiKey: 'line1\nline2' }],
      ['label', { id: ID, region: 'ov', apiKey: KEY, label: 'line1\nline2' }],
    ]
    for (const [field, input] of cases) {
      const error = captureError(() => serializeTripoCredential(input))
      expect(error.code).toBe('tripo_invalid_request')
      expect(error.details).toMatchObject({ field })
      expect(JSON.stringify(error)).not.toContain(KEY)
    }
  })

  it('derives a path-hiding deterministic profile namespace from realpath', () => {
    const account = deriveTripoKeyringAccount(profileHome)
    expect(account).toMatch(/^profile-[0-9a-f]{24}$/)
    expect(account).toBe(deriveTripoKeyringAccount(profileHome))
    expect(account).not.toContain(profileHome)
    expect(account).not.toContain(root)
    expect(account).not.toContain(path.sep)
    expect(account).not.toBe(deriveTripoKeyringAccount(otherProfileHome))

    const missing = captureError(() => deriveTripoKeyringAccount(path.join(root, 'missing')))
    expect(missing.code).toBe('tripo_credential_store_unavailable')
    const notDirectory = path.join(root, 'not-a-dir.txt')
    fs.writeFileSync(notDirectory, 'x')
    const fileError = captureError(() => deriveTripoKeyringAccount(notDirectory))
    expect(fileError.code).toBe('tripo_credential_store_unavailable')
  })
})

describe('OsKeyringVault with injected backend', () => {
  it('saves, loads and deletes through the OS keyring service without writing files', async () => {
    const fake = createFakeBackend()
    const vault = createOsKeyringVault({ profileHome, backend: fake.backend })
    expect(vault).toBeInstanceOf(OsKeyringVault)
    expect(vault.service).toBe(TRIPO_KEYRING_SERVICE)
    expect(fake.getCreateCount()).toBe(0)

    expect(await vault.available()).toBe(true)
    expect(fake.getService()).toBe('dsh-blender.tripo')
    expect(fake.getAccount()).toBe(deriveTripoKeyringAccount(profileHome))

    const saved = await vault.save({
      id: ID,
      region: 'ov',
      apiKey: KEY,
      label: 'work',
      leaked: 'strip-me',
    } as unknown as TripoCredentialSaveInput)
    expect(saved).toEqual({ version: 1, id: ID, region: 'ov', apiKey: KEY, label: 'work' })
    const storedRaw = fake.getStored()
    expect(storedRaw).toBeTypeOf('string')
    const stored = JSON.parse(storedRaw as string) as Record<string, unknown>
    expect(stored).toEqual({ version: 1, id: ID, region: 'ov', apiKey: KEY, label: 'work' })
    expect(listFilesRecursive(profileHome)).toEqual([])

    expect(await vault.load()).toEqual(saved)
    expect(await vault.delete()).toBe(true)
    expect(await vault.load()).toBeNull()
    expect(await vault.delete()).toBe(false)
    expect(listFilesRecursive(profileHome)).toEqual([])
  })

  it('returns null for a missing entry and fails closed on corrupt payloads', async () => {
    const fake = createFakeBackend()
    const vault = new OsKeyringVault({ profileHome, backend: fake.backend })
    expect(await vault.load()).toBeNull()

    fake.setStored('{not-json')
    const corrupt = await rejectError(vault.load())
    expect(corrupt.code).toBe('tripo_credential_store_unavailable')
    expect(corrupt.details).toMatchObject({ operation: 'load' })

    fake.setStored(JSON.stringify({ version: 1, id: ID, region: 'ov', apiKey: KEY, extra: 1 }))
    const extra = await rejectError(vault.load())
    expect(extra.code).toBe('tripo_credential_store_unavailable')
    expect(JSON.stringify(extra)).not.toContain(KEY)
  })

  it('normalizes read/write/delete failures and missing bindings to store unavailable without fallback', async () => {
    const fake = createFakeBackend()
    const vault = new OsKeyringVault({ profileHome, backend: fake.backend })
    await vault.save({ id: ID, region: 'ov', apiKey: KEY, label: 'old' })

    fake.setFailSet(true)
    const writeError = await rejectError(
      vault.save({ id: ID, region: 'cn', apiKey: 'new-key-value', label: 'new' }),
    )
    expect(writeError.code).toBe('tripo_credential_store_unavailable')
    expect(writeError.retryable).toBe(false)
    expect(writeError.details).toMatchObject({ operation: 'save' })
    expect(JSON.stringify(writeError)).not.toContain(KEY)
    expect(JSON.stringify(writeError)).not.toContain('new-key-value')
    // Old payload remains intact after a failed write.
    expect(await vault.load()).toMatchObject({ label: 'old', apiKey: KEY })
    fake.setFailSet(false)

    fake.setFailDelete(true)
    const deleteError = await rejectError(vault.delete())
    expect(deleteError.code).toBe('tripo_credential_store_unavailable')
    expect(deleteError.details).toMatchObject({ operation: 'delete' })
    expect(await vault.load()).toMatchObject({ label: 'old', apiKey: KEY })
    fake.setFailDelete(false)

    fake.setFailGet(true)
    const readError = await rejectError(vault.load())
    expect(readError.code).toBe('tripo_credential_store_unavailable')
    expect(readError.details).toMatchObject({ operation: 'load' })
    fake.setFailGet(false)

    fake.setFailCreate(true)
    const brokenVault = new OsKeyringVault({ profileHome, backend: fake.backend })
    expect(await brokenVault.available()).toBe(false)
    const loadBinding = await rejectError(brokenVault.load())
    expect(loadBinding.code).toBe('tripo_credential_store_unavailable')
    const saveBinding = await rejectError(
      brokenVault.save({ id: ID, region: 'ov', apiKey: 'another-secret-value' }),
    )
    expect(saveBinding.code).toBe('tripo_credential_store_unavailable')
    expect(JSON.stringify(saveBinding)).not.toContain('another-secret-value')
    const deleteBinding = await rejectError(brokenVault.delete())
    expect(deleteBinding.code).toBe('tripo_credential_store_unavailable')
    expect(listFilesRecursive(profileHome)).toEqual([])
  })

  it('normalizes lazy module-loader failures and malformed native modules', async () => {
    const failingLoader = vi.fn(async () => {
      throw new Error('Cannot find native binding')
    })
    const vault = new OsKeyringVault({ profileHome, moduleLoader: failingLoader })
    expect(failingLoader).not.toHaveBeenCalled()
    expect(await vault.available()).toBe(false)
    expect(failingLoader).toHaveBeenCalledTimes(1)
    const loadError = await rejectError(vault.load())
    expect(loadError.code).toBe('tripo_credential_store_unavailable')
    expect(JSON.stringify(loadError)).not.toContain('Cannot find native binding')
    const saveError = await rejectError(
      vault.save({ id: ID, region: 'ov', apiKey: KEY }),
    )
    expect(saveError.code).toBe('tripo_credential_store_unavailable')
    expect(JSON.stringify(saveError)).not.toContain(KEY)
    const deleteError = await rejectError(vault.delete())
    expect(deleteError.code).toBe('tripo_credential_store_unavailable')
    expect(listFilesRecursive(profileHome)).toEqual([])

    const malformedLoader = vi.fn(async () => ({} as unknown as KeyringModuleLike))
    const malformedVault = new OsKeyringVault({ profileHome, moduleLoader: malformedLoader })
    expect(await malformedVault.available()).toBe(false)
    expect((await rejectError(malformedVault.load())).code).toBe(
      'tripo_credential_store_unavailable',
    )
  })

  it('loads the keyring module lazily and caches a successful backend promise', async () => {
    let stored: string | null = null
    class FakeEntry {
      setPassword(password: string) {
        stored = password
      }
      getPassword() {
        return stored
      }
      deletePassword() {
        if (stored === null) return false
        stored = null
        return true
      }
    }
    const loader = vi.fn(async (): Promise<KeyringModuleLike> => {
      return { Entry: FakeEntry }
    })
    const vault = new OsKeyringVault({ profileHome, moduleLoader: loader })
    expect(loader).not.toHaveBeenCalled()
    const saved = await vault.save({ id: ID, region: 'ov', apiKey: KEY })
    expect(saved).toEqual({ version: 1, id: ID, region: 'ov', apiKey: KEY })
    expect(loader).toHaveBeenCalledTimes(1)
    expect(await vault.load()).toEqual(saved)
    expect(await vault.available()).toBe(true)
    expect(loader).toHaveBeenCalledTimes(1)
    expect(await vault.delete()).toBe(true)
    expect(await vault.load()).toBeNull()
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('validates options locally and exposes the store error helper', async () => {
    const missingProfile = captureError(
      () => new OsKeyringVault({ profileHome: '' }),
    )
    expect(missingProfile.code).toBe('tripo_invalid_request')
    expect(missingProfile.details).toMatchObject({ field: 'profileHome' })
    const badLoader = captureError(
      () =>
        new OsKeyringVault({
          profileHome,
          moduleLoader: 'not-a-function' as unknown as () => Promise<KeyringModuleLike>,
        }),
    )
    expect(badLoader.code).toBe('tripo_invalid_request')
    const helper = credentialStoreUnavailableError('availability')
    expect(helper.code).toBe('tripo_credential_store_unavailable')
    expect(helper.retryable).toBe(false)
  })
})

describe('Tripo production dependency metadata', () => {
  it('pins @napi-rs/keyring 2.1.3 as a production dependency with a consistent lockfile', () => {
    const packageJson = JSON.parse(
      fs.readFileSync(fileURLToPath(new URL('../../../../package.json', import.meta.url)), 'utf8'),
    ) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(packageJson.dependencies?.['@napi-rs/keyring']).toBe('2.1.3')
    expect(packageJson.devDependencies?.['@napi-rs/keyring']).toBeUndefined()

    const lock = JSON.parse(
      fs.readFileSync(
        fileURLToPath(new URL('../../../../package-lock.json', import.meta.url)),
        'utf8',
      ),
    ) as {
      packages: Record<
        string,
        {
          version?: string
          dependencies?: Record<string, string>
          dev?: boolean
          optionalDependencies?: Record<string, string>
        }
      >
    }
    expect(lock.packages[''].dependencies?.['@napi-rs/keyring']).toBe('2.1.3')
    const keyring = lock.packages['node_modules/@napi-rs/keyring']
    expect(keyring?.version).toBe('2.1.3')
    expect(keyring?.dev).not.toBe(true)
    expect(keyring?.optionalDependencies?.['@napi-rs/keyring-win32-x64-msvc']).toBe('2.1.3')
  })
})
