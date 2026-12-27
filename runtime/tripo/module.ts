// Public TripoModule facade. Internal mutable services stay closed over this
// factory; only public methods, DTOs and stable errors are exposed to callers.
import { buildCatalogView, isUuid, prepareRequest } from './capabilities.js'
import { fetchTripoBalance, fetchTripoUsage, validateTripoUsageQuery } from './account.js'
import { createTripoConnections } from './connections.js'
import type { TripoConnections } from './connections.js'
import { invalidConfigurationError } from './credentials.js'
import type { TripoCredentialVault } from './credential-vault.js'
import {
  invalidRequest,
  isRetryableTripoCode,
  redactTripoText,
  TripoModuleError,
} from './errors.js'
import { createTripoDownloader, recoverTripoPublications } from './download.js'
import type { TripoDownloader } from './download.js'
import { createTripoFiles } from './files.js'
import type { TripoFilesUploader } from './inputs.js'
import { createTripoMaskSessions } from './mask-sessions.js'
import type { TripoMaskStreamHandle } from './mask-sessions.js'
import { OsKeyringVault } from './os-keyring-vault.js'
import { createTripoReconciler } from './reconciler.js'
import type { TripoClock, TripoDownloadPort, TripoReconciler } from './reconciler.js'
import { createTripoTaskStore } from './store.js'
import type { TripoTaskStore } from './store.js'
import { listTaskViews, submitTripoTask } from './tasks.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import { createTripoTransport } from './transport.js'
import type { TripoRequestOptions, TripoTransport } from './transport.js'
import type {
  TripoBatchTasksView,
  TripoErrorData,
  TripoModule,
  TripoRemoteStatus,
  TripoRemoteTaskView,
  TripoTaskView,
  TripoRegion,
} from './types.js'

export interface TripoModuleRequestClient {
  requestJson<T = unknown>(options: TripoRequestOptions): Promise<T>
  requestStream?(options: TripoRequestOptions): Promise<TripoMaskStreamHandle>
}

export type TripoModuleTransportFactory = (credential: {
  region: TripoRegion
  apiKey: string
}) => TripoModuleRequestClient

export interface TripoModuleOptions {
  home?: string
  profileHome?: string
  env?: Record<string, string | undefined>
  vault?: TripoCredentialVault
  connections?: TripoConnections
  transportFactory?: TripoModuleTransportFactory
  store?: TripoTaskStore
  files?: TripoFilesUploader
  clock?: TripoClock
  random?: () => number
  downloadPort?: TripoDownloadPort
  activePollTimeoutMs?: number
  unknownTimeoutMs?: number
  reconciler?: TripoReconciler
  fetch?: typeof fetch
  downloadFetch?: typeof fetch
  maskFetch?: typeof fetch
  maskSessionTimeoutMs?: number
  maskSendTimeoutMs?: number
  maskRequestTimeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeTripoRemoteStatus(raw: unknown): TripoRemoteStatus {
  if (
    raw === 'queued' ||
    raw === 'running' ||
    raw === 'success' ||
    raw === 'failed' ||
    raw === 'cancelled'
  ) {
    return raw
  }
  if (raw === 'banned' || raw === 'expired') return 'failed'
  return 'unknown'
}

function mapRemoteTaskErrorCode(upstreamCode: string | number | undefined): string {
  const numeric = typeof upstreamCode === 'number' ? upstreamCode : Number(upstreamCode)
  if (numeric === 2 || numeric === 1002) return 'tripo_auth_invalid'
  if (numeric === 1007 || numeric === 2000) return 'tripo_rate_limited'
  if (numeric === 1000 || numeric === 1001 || numeric === 1008) return 'tripo_upstream_unavailable'
  if (numeric === 2010) return 'tripo_insufficient_balance'
  if (numeric === 2015) return 'tripo_model_unsupported'
  if (numeric === 2006) return 'tripo_output_expired'
  if (numeric === 2001) return 'tripo_task_not_found'
  return 'tripo_invalid_request'
}

function malformed(operation: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: `Tripo ${operation} response is malformed`,
    retryable: true,
    details: { operation },
  })
}

function normalizeRemoteTask(key: string, raw: unknown, secret: string): TripoRemoteTaskView {
  if (!isRecord(raw)) throw malformed('tasks.list')
  const rawStatus = typeof raw.status === 'string' ? raw.status : 'unknown'
  const task: TripoRemoteTaskView = {
    taskId: typeof raw.task_id === 'string' ? raw.task_id : key,
    rawStatus,
    normalizedStatus: normalizeTripoRemoteStatus(rawStatus),
  }
  if (typeof raw.progress === 'number' && Number.isFinite(raw.progress)) {
    task.progress = raw.progress
  }
  if (typeof raw.files_expired === 'boolean') task.filesExpired = raw.files_expired
  if (typeof raw.credits_consumed === 'number' && Number.isFinite(raw.credits_consumed)) {
    task.creditsConsumed = raw.credits_consumed
  }
  if (typeof raw.cost_amount === 'string') task.costAmount = raw.cost_amount
  if (typeof raw.currency === 'string') task.currency = raw.currency
  if (raw.error_code !== undefined || typeof raw.error_message === 'string') {
    const upstreamCode =
      typeof raw.error_code === 'number' || typeof raw.error_code === 'string'
        ? raw.error_code
        : undefined
    const code = mapRemoteTaskErrorCode(upstreamCode)
    const message = redactTripoText(
      typeof raw.error_message === 'string' ? raw.error_message : 'Tripo task failed',
      [secret],
    )
    const error: TripoErrorData = {
      code,
      message,
      retryable: isRetryableTripoCode(code),
      ...(upstreamCode !== undefined ? { upstreamCode } : {}),
    }
    task.error = error
  }
  return task
}

function validateTaskRefs(refs: unknown): string[] {
  if (!Array.isArray(refs)) {
    throw invalidRequest('refs', 'refs must be an array of official task IDs')
  }
  const unique: string[] = []
  const seen = new Set<string>()
  for (const [index, ref] of refs.entries()) {
    if (typeof ref !== 'string' || !isUuid(ref)) {
      throw invalidRequest('refs', 'refs must contain official task IDs', { index })
    }
    if (!seen.has(ref)) {
      seen.add(ref)
      unique.push(ref)
    }
  }
  if (unique.length < 1 || unique.length > 100) {
    throw invalidRequest('refs', 'refs must contain 1 to 100 unique task IDs')
  }
  return unique
}

function sanitizeClientError(error: unknown, apiKey: string, operation: string): TripoModuleError {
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
    message: `Tripo ${operation} failed`,
    retryable: true,
    details: { operation },
    secrets: [apiKey],
  })
}

interface TripoModuleRuntime {
  options: TripoModuleOptions
  transportFactory: TripoModuleTransportFactory
  connections: TripoConnections
  store: TripoTaskStore
}

interface TripoModuleLifecycleState {
  startPromise?: Promise<void>
  disposePromise?: Promise<void>
  disposed: boolean
}

function throwIfDisposed(lifecycle: TripoModuleLifecycleState, operation: string): void {
  if (!lifecycle.disposed) return
  throw invalidConfigurationError('state', 'Tripo module has been disposed', {
    state: 'disposed',
    operation,
  })
}

function createModuleRuntime(options: TripoModuleOptions): TripoModuleRuntime {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw invalidConfigurationError('options', 'module options are required')
  }
  const home = options.home ?? options.profileHome
  if (typeof home !== 'string' || home.trim().length === 0) {
    throw invalidConfigurationError('home', 'profile home is required')
  }
  const vault = options.vault ?? new OsKeyringVault({ profileHome: home })
  const transportFactory: TripoModuleTransportFactory =
    options.transportFactory ??
    ((credential) =>
      createTripoTransport({
        region: credential.region,
        apiKey: credential.apiKey,
      }))
  const connections =
    options.connections ??
    createTripoConnections({
      profileHome: home,
      vault,
      env: options.env ?? process.env,
      transportFactory,
    })
  const store = options.store ?? createTripoTaskStore(home)
  return { options, transportFactory, connections, store }
}

async function resolveModuleBundle(runtime: TripoModuleRuntime): Promise<TripoSubmitClientBundle> {
  const credential = await runtime.connections.activeCredential()
  const client = runtime.transportFactory({
    region: credential.region,
    apiKey: credential.apiKey,
  })
  const files =
    runtime.options.files ??
    (createTripoFiles(client as unknown as TripoTransport) as TripoFilesUploader)
  return { client, apiKey: credential.apiKey, files }
}

function createModuleDownload(
  options: TripoModuleOptions,
  store: TripoTaskStore,
  getClient: () => Promise<TripoSubmitClientBundle>,
): { downloadPort: TripoDownloadPort; defaultDownloader: TripoDownloader | undefined } {
  const downloadFetch = options.downloadFetch ?? options.fetch
  if (options.downloadPort) {
    return { downloadPort: options.downloadPort, defaultDownloader: undefined }
  }
  const defaultDownloader = createTripoDownloader({
    store,
    getClient,
    ...(downloadFetch ? { fetch: downloadFetch } : {}),
    ...(options.clock ? { now: () => options.clock!.now() } : {}),
  })
  return { downloadPort: defaultDownloader, defaultDownloader }
}

function createModuleReconciler(
  options: TripoModuleOptions,
  store: TripoTaskStore,
  getClient: () => Promise<TripoSubmitClientBundle>,
  downloadPort: TripoDownloadPort,
): TripoReconciler {
  return (
    options.reconciler ??
    createTripoReconciler({
      store,
      getClient,
      downloadPort,
      ...(options.clock ? { clock: options.clock } : {}),
      ...(options.random ? { random: options.random } : {}),
      ...(options.activePollTimeoutMs !== undefined
        ? { activePollTimeoutMs: options.activePollTimeoutMs }
        : {}),
      ...(options.unknownTimeoutMs !== undefined
        ? { unknownTimeoutMs: options.unknownTimeoutMs }
        : {}),
    })
  )
}

function createModuleMaskSessions(
  options: TripoModuleOptions,
  getClient: () => Promise<TripoSubmitClientBundle>,
) {
  const maskFetch = options.maskFetch ?? options.fetch
  const rawMaskSendTimeout = options.maskSessionTimeoutMs ?? options.maskSendTimeoutMs
  return createTripoMaskSessions({
    getClient,
    ...(maskFetch ? { fetch: maskFetch } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(rawMaskSendTimeout !== undefined ? { sendTimeoutMs: rawMaskSendTimeout } : {}),
    ...(options.maskRequestTimeoutMs !== undefined
      ? { requestTimeoutMs: options.maskRequestTimeoutMs }
      : {}),
  })
}

async function withModuleActiveClient<T>(
  runtime: TripoModuleRuntime,
  operation: string,
  fn: (client: TripoModuleRequestClient, apiKey: string) => Promise<T>,
): Promise<T> {
  const credential = await runtime.connections.activeCredential()
  try {
    const client = runtime.transportFactory({
      region: credential.region,
      apiKey: credential.apiKey,
    })
    return await fn(client, credential.apiKey)
  } catch (error) {
    throw sanitizeClientError(error, credential.apiKey, operation)
  }
}

function parseQueryTasksResponse(data: unknown, apiKey: string): TripoBatchTasksView {
  if (!isRecord(data) || !isRecord(data.tasks)) throw malformed('tasks.list')
  const entries = Object.entries(data.tasks).map(([id, raw]) => [
    id,
    normalizeRemoteTask(id, raw, apiKey),
  ])
  let missed: string[]
  if (data.missed === null || data.missed === undefined) {
    missed = []
  } else if (
    Array.isArray(data.missed) &&
    data.missed.every((entry) => typeof entry === 'string')
  ) {
    missed = [...data.missed]
  } else {
    throw malformed('tasks.list')
  }
  return {
    tasks: Object.fromEntries(entries) as Record<string, TripoRemoteTaskView>,
    missed,
  }
}

async function queryModuleTasks(
  runtime: TripoModuleRuntime,
  refs: unknown,
): Promise<TripoBatchTasksView> {
  const taskIds = validateTaskRefs(refs)
  return withModuleActiveClient(runtime, 'tasks.list', async (client, apiKey) => {
    const data = await client.requestJson<unknown>({
      method: 'POST',
      path: '/tasks/list',
      body: { task_ids: taskIds },
      safetyClass: 'safe-read',
    })
    return parseQueryTasksResponse(data, apiKey)
  })
}

function filterModuleTasks(
  views: TripoTaskView[],
  filter: { active?: unknown; limit?: unknown } | undefined,
): TripoTaskView[] {
  if (filter === undefined) return views
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
    throw invalidRequest('filter', 'tasks filter must be an object')
  }
  let result = views
  if (filter.active !== undefined) {
    if (typeof filter.active !== 'boolean') {
      throw invalidRequest('filter.active', 'filter.active must be a boolean')
    }
    if (filter.active) {
      result = result.filter(
        (view) =>
          !view.submissionUncertain &&
          (((view.remoteStatus === 'queued' ||
            view.remoteStatus === 'running' ||
            view.remoteStatus === 'unknown') &&
            !view.pollPausedReason) ||
            view.localStatus === 'pending_download' ||
            view.localStatus === 'download_failed'),
      )
    }
  }
  if (filter.limit !== undefined) {
    if (typeof filter.limit !== 'number' || !Number.isInteger(filter.limit) || filter.limit < 0) {
      throw invalidRequest('filter.limit', 'filter.limit must be a non-negative integer')
    }
    result = result.slice(0, filter.limit)
  }
  return result
}

async function uploadModuleFile(
  runtime: TripoModuleRuntime,
  input: Parameters<TripoModule['files']['upload']>[0],
  opts: Parameters<TripoModule['files']['upload']>[1],
): Promise<Awaited<ReturnType<TripoModule['files']['upload']>>> {
  if (runtime.options.files) return runtime.options.files.upload(input, opts)
  const credential = await runtime.connections.activeCredential()
  try {
    const client = runtime.transportFactory({
      region: credential.region,
      apiKey: credential.apiKey,
    })
    return await createTripoFiles(client as unknown as TripoTransport).upload(input, opts)
  } catch (error) {
    throw sanitizeClientError(error, credential.apiKey, 'files.upload')
  }
}

async function startModule(
  runtime: TripoModuleRuntime,
  reconciler: TripoReconciler,
  state: TripoModuleLifecycleState,
): Promise<void> {
  if (state.disposed || state.disposePromise) return
  if (!state.startPromise) {
    state.startPromise = (async () => {
      // Restart: finish two-phase publishing recovery before credential/task reconciliation.
      await recoverTripoPublications(runtime.store, {
        now: runtime.options.clock ? () => runtime.options.clock!.now() : undefined,
      })
      await runtime.connections.start()
      await reconciler.start()
    })()
  }
  await state.startPromise
}

async function disposeModule(
  maskSessions: ReturnType<typeof createTripoMaskSessions>,
  defaultDownloader: TripoDownloader | undefined,
  reconciler: TripoReconciler,
  state: TripoModuleLifecycleState,
): Promise<void> {
  if (!state.disposePromise) {
    state.disposePromise = (async () => {
      maskSessions.dispose()
      defaultDownloader?.abort()
      await reconciler.dispose()
    })()
  }
  await state.disposePromise
}

function createTaskFacade(
  runtime: TripoModuleRuntime,
  store: TripoTaskStore,
  resolveBundle: () => Promise<TripoSubmitClientBundle>,
  reconciler: TripoReconciler,
  lifecycle: TripoModuleLifecycleState,
): Pick<TripoModule, 'submit' | 'task' | 'queryTasks' | 'tasks' | 'wait'> {
  return {
    submit: async (request, context) => {
      throwIfDisposed(lifecycle, 'submit')
      const view = await submitTripoTask({ store, getClient: resolveBundle }, request, context)
      reconciler.wake()
      return view
    },
    task: async (ref, opts): Promise<TripoTaskView> => {
      if (opts?.refresh) throwIfDisposed(lifecycle, 'task.refresh')
      return reconciler.getTask(ref, opts)
    },
    queryTasks: async (refs): Promise<TripoBatchTasksView> => {
      throwIfDisposed(lifecycle, 'queryTasks')
      return queryModuleTasks(runtime, refs)
    },
    tasks: async (filter) => filterModuleTasks(await listTaskViews(store), filter),
    wait: async (ref, timeoutMs): Promise<TripoTaskView> => {
      throwIfDisposed(lifecycle, 'wait')
      return reconciler.wait(ref, timeoutMs)
    },
  }
}

function createAccountFilesFacade(
  runtime: TripoModuleRuntime,
  lifecycle: TripoModuleLifecycleState,
): Pick<TripoModule, 'account' | 'files'> {
  return {
    account: {
      balance: async () => {
        throwIfDisposed(lifecycle, 'account.balance')
        return withModuleActiveClient(runtime, 'account.balance', (client) =>
          fetchTripoBalance(client),
        )
      },
      usage: async (query) => {
        throwIfDisposed(lifecycle, 'account.usage')
        // Validate locally before resolving credentials or touching the network.
        validateTripoUsageQuery(query)
        return withModuleActiveClient(runtime, 'account.usage', (client) =>
          fetchTripoUsage(client, query),
        )
      },
    },
    files: {
      upload: async (input, opts) => {
        throwIfDisposed(lifecycle, 'files.upload')
        return uploadModuleFile(runtime, input, opts)
      },
    },
  }
}

function createMaskConnectionsFacade(
  runtime: TripoModuleRuntime,
  maskSessions: ReturnType<typeof createTripoMaskSessions>,
  lifecycle: TripoModuleLifecycleState,
): Pick<TripoModule, 'maskSessions' | 'connections'> {
  return {
    maskSessions: {
      open: async (input, context) => {
        throwIfDisposed(lifecycle, 'maskSessions.open')
        return maskSessions.open(input, context)
      },
      send: async (id, input, context) => {
        throwIfDisposed(lifecycle, 'maskSessions.send')
        return maskSessions.send(id, input, context)
      },
      get: async (id) => {
        throwIfDisposed(lifecycle, 'maskSessions.get')
        return maskSessions.get(id)
      },
      finish: async (id, input, context) => {
        throwIfDisposed(lifecycle, 'maskSessions.finish')
        return maskSessions.finish(id, input, context)
      },
    },
    connections: {
      state: () => runtime.connections.state(),
      connect: async (input) => {
        throwIfDisposed(lifecycle, 'connections.connect')
        return runtime.connections.connect(input)
      },
      disconnect: async (id) => {
        throwIfDisposed(lifecycle, 'connections.disconnect')
        return runtime.connections.disconnect(id)
      },
    },
  }
}

function createLifecycleFacade(
  runtime: TripoModuleRuntime,
  reconciler: TripoReconciler,
  maskSessions: ReturnType<typeof createTripoMaskSessions>,
  defaultDownloader: TripoDownloader | undefined,
  lifecycle: TripoModuleLifecycleState,
): Pick<TripoModule, 'start' | 'dispose'> {
  return {
    start: async () => startModule(runtime, reconciler, lifecycle),
    dispose: async () => {
      lifecycle.disposed = true
      await disposeModule(maskSessions, defaultDownloader, reconciler, lifecycle)
    },
  }
}

export function createTripoModule(options: TripoModuleOptions): TripoModule {
  const runtime = createModuleRuntime(options)
  const store = runtime.store
  const resolveBundle = () => resolveModuleBundle(runtime)
  const { downloadPort, defaultDownloader } = createModuleDownload(options, store, resolveBundle)
  const reconciler = createModuleReconciler(options, store, resolveBundle, downloadPort)
  const maskSessions = createModuleMaskSessions(options, resolveBundle)
  const lifecycle: TripoModuleLifecycleState = { disposed: false }
  const module: TripoModule = {
    catalog: async (query) => buildCatalogView(query),
    prepare: async (request, context) => prepareRequest(request, context),
    ...createTaskFacade(runtime, store, resolveBundle, reconciler, lifecycle),
    ...createAccountFilesFacade(runtime, lifecycle),
    ...createMaskConnectionsFacade(runtime, maskSessions, lifecycle),
    ...createLifecycleFacade(runtime, reconciler, maskSessions, defaultDownloader, lifecycle),
  }
  return Object.freeze(module)
}
