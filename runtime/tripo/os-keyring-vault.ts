// Production OS keyring adapter. @napi-rs/keyring is loaded lazily so missing
// native bindings never block env-only/catalog or Gateway startup, and this
// adapter never falls back to plaintext/encoded/weak local secret storage.
import {
  TRIPO_KEYRING_SERVICE,
  credentialStoreUnavailableError,
  deriveTripoKeyringAccount,
  normalizeTripoCredential,
  parseTripoCredentialPayload,
  serializeTripoCredential,
} from './credential-vault.js'
import type {
  TripoCredentialSaveInput,
  TripoCredentialVault,
  TripoStoredCredential,
} from './credential-vault.js'
import { invalidRequest } from './errors.js'

export interface KeyringEntryLike {
  setPassword(password: string): void | Promise<void>
  getPassword(): string | null | Promise<string | null>
  deletePassword(): boolean | Promise<boolean>
}

export interface KeyringBackendLike {
  createEntry(service: string, account: string): KeyringEntryLike
}

export interface KeyringModuleLike {
  Entry: new (service: string, account: string) => KeyringEntryLike
}

export interface OsKeyringVaultOptions {
  profileHome: string
  service?: string
  backend?: KeyringBackendLike
  moduleLoader?: () => Promise<KeyringModuleLike>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export class OsKeyringVault implements TripoCredentialVault {
  readonly service: string
  private readonly profileHome: string
  private readonly injectedBackend?: KeyringBackendLike
  private readonly moduleLoader: () => Promise<KeyringModuleLike>
  private backendPromise: Promise<KeyringBackendLike> | undefined

  constructor(options: OsKeyringVaultOptions) {
    if (!isRecord(options)) {
      throw invalidRequest('options', 'vault options are required')
    }
    if (typeof options.profileHome !== 'string' || options.profileHome.trim().length === 0) {
      throw invalidRequest('profileHome', 'profileHome is required')
    }
    if (
      options.service !== undefined &&
      (typeof options.service !== 'string' || options.service.trim().length === 0)
    ) {
      throw invalidRequest('service', 'service must be a non-empty string')
    }
    if (options.backend !== undefined && !isRecord(options.backend)) {
      throw invalidRequest('backend', 'backend must be an object')
    }
    if (options.moduleLoader !== undefined && typeof options.moduleLoader !== 'function') {
      throw invalidRequest('moduleLoader', 'moduleLoader must be a function')
    }
    this.profileHome = options.profileHome
    this.service = options.service ?? TRIPO_KEYRING_SERVICE
    this.injectedBackend = options.backend
    this.moduleLoader =
      options.moduleLoader ?? (() => import('@napi-rs/keyring') as Promise<KeyringModuleLike>)
  }

  private async loadBackend(): Promise<KeyringBackendLike> {
    const module = await this.moduleLoader()
    if (!module || typeof module.Entry !== 'function') {
      throw new Error('keyring Entry binding is missing')
    }
    const EntryClass = module.Entry
    return {
      createEntry: (service, account) => new EntryClass(service, account),
    }
  }

  private async resolveBackend(): Promise<KeyringBackendLike> {
    if (this.injectedBackend) return this.injectedBackend
    if (!this.backendPromise) {
      const pending = this.loadBackend()
      this.backendPromise = pending
      try {
        return await pending
      } catch (error) {
        if (this.backendPromise === pending) this.backendPromise = undefined
        throw error
      }
    }
    return this.backendPromise
  }

  private async resolveEntry(): Promise<KeyringEntryLike> {
    const account = deriveTripoKeyringAccount(this.profileHome)
    const backend = await this.resolveBackend()
    return backend.createEntry(this.service, account)
  }

  async available(): Promise<boolean> {
    try {
      await this.resolveEntry()
      return true
    } catch {
      return false
    }
  }

  async load(): Promise<TripoStoredCredential | null> {
    try {
      const entry = await this.resolveEntry()
      const raw = await entry.getPassword()
      if (raw === null || raw === undefined) return null
      if (typeof raw !== 'string') throw new Error('credential payload is not a string')
      return parseTripoCredentialPayload(raw)
    } catch {
      throw credentialStoreUnavailableError('load')
    }
  }

  async save(credential: TripoCredentialSaveInput): Promise<TripoStoredCredential> {
    // Input/serialization validation happens before touching the native binding.
    const normalized = normalizeTripoCredential(credential)
    const serialized = serializeTripoCredential(normalized)
    try {
      const entry = await this.resolveEntry()
      await entry.setPassword(serialized)
      return normalized
    } catch {
      throw credentialStoreUnavailableError('save')
    }
  }

  async delete(): Promise<boolean> {
    try {
      const entry = await this.resolveEntry()
      return Boolean(await entry.deletePassword())
    } catch {
      throw credentialStoreUnavailableError('delete')
    }
  }
}

export function createOsKeyringVault(options: OsKeyringVaultOptions): OsKeyringVault {
  return new OsKeyringVault(options)
}
