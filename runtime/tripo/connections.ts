// Module-owned connection management (D4): env is read-only and wins when
// complete; the keyring stores at most one connection per profile; connect
// verifies with the free balance endpoint before saving and never leaks keys.
import crypto from 'node:crypto'
import {
  normalizeTripoCredential,
  parseTripoCredentialPayload,
} from './credential-vault.js'
import type {
  TripoCredentialVault,
  TripoStoredCredential,
} from './credential-vault.js'
import {
  connectionReadonlyError,
  envConnectionView,
  invalidConfigurationError,
  notConnectedError,
  parseTripoEnv,
  sanitizeConnectionLabel,
  storedConnectionView,
  validateConnectInput,
} from './credentials.js'
import type {
  TripoActiveCredential,
  TripoConnectInput,
  TripoEnvParseResult,
} from './credentials.js'
import { toTripoErrorData, TripoModuleError } from './errors.js'
import { createTripoTransport } from './transport.js'
import type { TripoRequestOptions } from './transport.js'
import type {
  TripoConnectionView,
  TripoCredentialStoreView,
  TripoErrorData,
  TripoRegion,
} from './types.js'

export interface TripoTransportVerifier {
  requestJson<T = unknown>(options: TripoRequestOptions): Promise<T>
}

export type TripoTransportFactory = (credential: {
  region: TripoRegion
  apiKey: string
}) => TripoTransportVerifier

export interface TripoConnectionsOptions {
  profileHome?: string
  vault: TripoCredentialVault
  env?: Record<string, string | undefined>
  transportFactory?: TripoTransportFactory
  generateId?: () => string
}

export interface TripoConnectionsState {
  connections: TripoConnectionView[]
  store: TripoCredentialStoreView
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function storeUnavailableError(operation: 'load' | 'save' | 'delete' | 'connect'): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_credential_store_unavailable',
    message: 'OS credential store is unavailable',
    retryable: false,
    details: { operation },
  })
}

export class TripoConnections {
  private readonly vault: TripoCredentialVault
  private readonly env: Record<string, string | undefined>
  private readonly transportFactory: TripoTransportFactory
  private readonly generateId: () => string
  private initPromise: Promise<void> | undefined
  private envResult: TripoEnvParseResult = { state: 'none' }
  private envError: TripoModuleError | undefined
  private stored: TripoStoredCredential | null = null
  private storeAvailable = false
  private storeError: TripoErrorData | undefined

  constructor(options: TripoConnectionsOptions) {
    if (!isRecord(options)) {
      throw invalidConfigurationError('options', 'connections options are required')
    }
    if (
      !options.vault ||
      typeof options.vault.available !== 'function' ||
      typeof options.vault.load !== 'function' ||
      typeof options.vault.save !== 'function' ||
      typeof options.vault.delete !== 'function'
    ) {
      throw invalidConfigurationError('vault', 'a credential vault is required')
    }
    if (options.profileHome !== undefined && (typeof options.profileHome !== 'string' || options.profileHome.trim().length === 0)) {
      throw invalidConfigurationError('profileHome', 'profileHome must be a non-empty string')
    }
    this.vault = options.vault
    this.env = options.env ?? process.env
    this.transportFactory =
      options.transportFactory ??
      ((credential) =>
        createTripoTransport({
          region: credential.region,
          apiKey: credential.apiKey,
        }))
    this.generateId =
      options.generateId ??
      (() => `conn-${crypto.randomUUID()}`)
  }

  async start(): Promise<void> {
    await this.ensureInitialized()
  }

  private ensureInitialized(): Promise<void> {
    if (!this.initPromise) this.initPromise = this.initialize()
    return this.initPromise
  }

  private async initialize(): Promise<void> {
    this.envResult = parseTripoEnv(this.env)
    if (this.envResult.state === 'invalid') {
      this.envError = this.envResult.error
      this.storeAvailable = false
      return
    }
    await this.loadStored()
  }

  private async loadStored(): Promise<void> {
    let available: boolean
    try {
      available = await this.vault.available()
    } catch {
      available = false
    }
    if (!available) {
      this.storeAvailable = false
      this.storeError = toTripoErrorData(storeUnavailableError('load'))
      return
    }
    try {
      const loaded = await this.vault.load()
      if (loaded === null) {
        this.stored = null
        this.storeAvailable = true
        this.storeError = undefined
        return
      }
      const parsed =
        typeof (loaded as unknown) === 'object'
          ? normalizeTripoCredential(loaded)
          : parseTripoCredentialPayload(String(loaded))
      this.stored = parsed
      this.storeAvailable = true
      this.storeError = undefined
    } catch {
      this.stored = null
      this.storeAvailable = false
      this.storeError = toTripoErrorData(storeUnavailableError('load'))
    }
  }

  private isEnvValid(): boolean {
    return this.envResult.state === 'valid'
  }

  private throwIfEnvInvalid(): void {
    if (this.envError) throw this.envError
  }

  private async ensureStoreWritable(): Promise<void> {
    if (!this.storeAvailable) {
      throw storeUnavailableError('connect')
    }
    let available: boolean
    try {
      available = await this.vault.available()
    } catch {
      available = false
    }
    if (!available) {
      this.storeAvailable = false
      this.storeError = toTripoErrorData(storeUnavailableError('connect'))
      throw storeUnavailableError('connect')
    }
  }

  private sanitizeCandidateError(error: unknown, apiKey: string): TripoModuleError {
    if (error instanceof TripoModuleError) {
      return new TripoModuleError({
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        requestId: error.requestId,
        upstreamCode: error.upstreamCode,
        details: error.details,
        secrets: [apiKey],
        rawRemoteStatus: error.rawRemoteStatus,
        safetyClass: error.safetyClass,
        httpStatus: error.httpStatus,
      })
    }
    return new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: 'Tripo credential verification failed',
      retryable: true,
      details: { stage: 'verify' },
      secrets: [apiKey],
    })
  }

  private async verifyCandidate(region: TripoRegion, apiKey: string): Promise<void> {
    let verifier: TripoTransportVerifier
    try {
      verifier = this.transportFactory({ region, apiKey })
    } catch (error) {
      throw this.sanitizeCandidateError(error, apiKey)
    }
    try {
      await verifier.requestJson({
        method: 'GET',
        path: '/account/balance',
        safetyClass: 'safe-read',
      })
    } catch (error) {
      throw this.sanitizeCandidateError(error, apiKey)
    }
  }

  async state(): Promise<TripoConnectionsState> {
    await this.ensureInitialized()
    this.throwIfEnvInvalid()
    const connections: TripoConnectionView[] = []
    const envValid = this.isEnvValid()
    if (envValid && this.envResult.state === 'valid') {
      connections.push(envConnectionView(this.envResult.region))
    }
    if (this.stored) {
      connections.push(storedConnectionView(this.stored, !envValid))
    }
    const store: TripoCredentialStoreView = this.storeAvailable
      ? { available: true }
      : {
          available: false,
          ...(this.storeError ? { error: this.storeError } : {}),
        }
    return { connections, store }
  }

  async connect(input: TripoConnectInput): Promise<TripoConnectionView> {
    await this.ensureInitialized()
    const validated = validateConnectInput(input)
    this.throwIfEnvInvalid()
    await this.ensureStoreWritable()
    const apiKey = validated.apiKey
    const label = sanitizeConnectionLabel(validated.label, apiKey)
    await this.verifyCandidate(validated.region, apiKey)

    const id = this.generateId()
    const candidate: TripoStoredCredential = {
      version: 1,
      id,
      region: validated.region,
      apiKey,
      ...(label !== undefined ? { label } : {}),
    }
    // Validate locally before touching the vault; keeps bad generated IDs local.
    const normalized = normalizeTripoCredential(candidate)
    let saved: TripoStoredCredential
    try {
      saved = await this.vault.save(normalized)
    } catch {
      throw storeUnavailableError('save')
    }
    let stored: TripoStoredCredential
    try {
      stored = normalizeTripoCredential(saved)
    } catch {
      throw storeUnavailableError('save')
    }
    this.stored = stored
    return storedConnectionView(stored, !this.isEnvValid())
  }

  async disconnect(id: string): Promise<void> {
    if (id === 'env') {
      throw connectionReadonlyError(id)
    }
    await this.ensureInitialized()
    this.throwIfEnvInvalid()
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new TripoModuleError({
        code: 'tripo_invalid_request',
        message: 'connection id is required',
        retryable: false,
        details: { field: 'id' },
      })
    }
    if (!this.stored || id !== this.stored.id) {
      throw new TripoModuleError({
        code: 'tripo_invalid_request',
        message: 'unknown connection id',
        retryable: false,
        details: { field: 'id' },
      })
    }
    try {
      await this.vault.delete()
    } catch {
      throw storeUnavailableError('delete')
    }
    this.stored = null
  }

  async activeCredential(): Promise<TripoActiveCredential> {
    await this.ensureInitialized()
    this.throwIfEnvInvalid()
    if (this.envResult.state === 'valid') {
      return {
        source: 'env',
        id: 'env',
        region: this.envResult.region,
        apiKey: this.envResult.apiKey,
      }
    }
    if (this.stored) {
      const label = sanitizeConnectionLabel(this.stored.label, this.stored.apiKey)
      return {
        source: 'keyring',
        id: this.stored.id,
        region: this.stored.region,
        apiKey: this.stored.apiKey,
        ...(label !== undefined ? { label } : {}),
      }
    }
    throw notConnectedError()
  }
}

export function createTripoConnections(options: TripoConnectionsOptions): TripoConnections {
  return new TripoConnections(options)
}
