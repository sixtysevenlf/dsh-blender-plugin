// Public Tripo module contracts. Keep field names and shapes stable:
// later operator/UI changes depend on these types, not on internal modules.
import type { TripoCapabilityId } from './capabilities.generated.js'

export type { TripoCapabilityId }

export type TripoJson =
  null | boolean | number | string | TripoJson[] | { [key: string]: TripoJson }

export type TripoRegion = 'ov' | 'cn'
export type TripoSource = 'env' | 'keyring'

export type TripoInput =
  | { kind: 'text'; value: string }
  | { kind: 'url'; value: string }
  | { kind: 'file'; path: string }
  | { kind: 'file_token'; value: string }
  | { kind: 'task_id'; value: string }
  | { kind: 'session_id'; value: string }

export interface TripoCallContext {
  workspaceDir: string
  signal?: AbortSignal
}

export interface TripoRequest {
  capability: TripoCapabilityId
  model?: string
  params?: Record<string, TripoJson>
  inputs?: Record<string, TripoInput | TripoInput[]>
  outputDir?: string
}

export interface TripoPreparedView {
  capability: TripoCapabilityId
  model?: string
  params: Record<string, TripoJson>
  inputs: Array<{ field: string; kind: TripoInput['kind']; summary: string }>
  outputs: {
    kind: 'files' | 'data' | 'files-and-data' | 'none'
    fileRoles: string[]
    dataFields: string[]
  }
  outputDir: string
}

export type TripoRemoteStatus =
  'queued' | 'running' | 'success' | 'failed' | 'cancelled' | 'unknown'
export type TripoLocalStatus =
  'pending_download' | 'stored' | 'completed_inline' | 'download_failed' | 'expired'
export type TripoPollPausedReason = 'unknown_timeout' | 'active_timeout'

export interface TripoErrorData {
  code: string
  message: string
  retryable: boolean
  requestId?: string
  upstreamCode?: string | number
  details?: TripoJson
}

export interface TripoArtifact {
  role: string
  path: string
  bytes: number
  sha256: string
}

export interface TripoTaskView {
  ref: string
  localRef: string
  remoteTaskId?: string
  capability: TripoCapabilityId
  model?: string
  submissionUncertain: boolean
  externalTaskIdLabel?: string
  remoteStatus: TripoRemoteStatus | null
  rawRemoteStatus?: string
  localStatus: TripoLocalStatus | null
  progress?: number
  pollPausedReason?: TripoPollPausedReason
  creditsConsumed?: number
  costAmount?: string
  currency?: string
  result?: {
    outcomeKind: 'files' | 'data' | 'files-and-data' | 'none'
    artifacts?: TripoArtifact[]
    data?: TripoJson
  }
  error?: TripoErrorData
  createdAt: string
  updatedAt: string
}

export interface TripoRemoteTaskView {
  taskId: string
  rawStatus: string
  normalizedStatus: TripoRemoteStatus
  progress?: number
  filesExpired?: boolean
  creditsConsumed?: number
  costAmount?: string
  currency?: string
  error?: TripoErrorData
}

export interface TripoBatchTasksView {
  tasks: Record<string, TripoRemoteTaskView>
  missed: string[]
}

export interface TripoCatalogOperation {
  id: string
  group: string
  method: 'GET' | 'POST'
  path: string
  entry: string
  taskCapability?: TripoCapabilityId
  sourceUrls: string[]
  retryClass: 'billable-submit' | 'safe-read' | 'token-upload'
}

export interface TripoCatalogModel {
  id: string
  selectable: boolean
  params: TripoJson
  billing: string
  sourceUrls: string[]
}

export interface TripoCatalogCapability {
  id: string
  inputPolicy: TripoJson
  outcome: TripoJson
  validation: TripoJson
  billing: TripoJson
  sourceUrls: string[]
}

export interface TripoCatalogView {
  docsAsOf: string
  sourcePath: string
  sourceSha256: string
  operations: TripoCatalogOperation[]
  models: TripoCatalogModel[]
  capabilities: TripoCatalogCapability[]
}

export interface TripoBalanceView {
  balance: number
  frozen: number
  currency: string
  balanceAmount: string
  frozenAmount: string
}

export interface TripoUsageQuery {
  startTime: string
  endTime: string
  pageSize?: number
  cursor?: string
}

export interface TripoUsageItem {
  taskId: string
  type: string
  modelVersion?: string
  status: string
  createdAt: string
  completedAt?: string
  creditsConsumed?: number
  costAmount?: string
  currency?: string
}

export interface TripoUsagePage {
  items: TripoUsageItem[]
  hasMore: boolean
  nextCursor?: string
}

export interface TripoFileInput {
  path: string
  workspaceDir: string
  format?: string
}

export interface TripoFileTokenView {
  fileToken: string
  kind: 'image' | 'model'
  format: string
  size: number
  mode: 'multipart' | 'presign'
}

export interface TripoConnectionView {
  id: string
  label?: string
  region: TripoRegion
  source: TripoSource
  status: 'connected'
  active: boolean
}

export interface TripoCredentialStoreView {
  available: boolean
  error?: TripoErrorData
}

export interface TripoMaskVersion {
  version: number
  maskUrl: string
  prompt: string
  createdAt: string
}

export interface TripoMaskMessage {
  role: 'user' | 'assistant'
  content: string
  createdAt: string
}

export interface TripoMaskSessionView {
  sessionId: string
  status: 'ready' | 'awaiting_confirm' | 'closed'
  turnCount: number
  maxTurns: number
  maxMasks: number
  finalMaskVersion: number | null
  expiresAt: string
  createdAt: string
  masks: TripoMaskVersion[]
  messages: TripoMaskMessage[]
}

export type TripoMaskTerminalResult =
  | { type: 'reply'; assistantReply: string }
  | { type: 'mask'; assistantReply: string; maskVersion: number; maskUrl: string }
  | { type: 'mask_failed'; assistantReply: string }
  | {
      type: 'limit_reached'
      limitReason: 'max_masks' | 'max_turns'
      taskStatus: 'success' | 'cancelled'
      assistantReply?: string
      maskVersion?: number | null
      maskUrl?: string
      masks: number
      llmTurns: number
      chargedCredits: number
      artifact?: TripoArtifact
    }

export type TripoMaskMessageResult = TripoMaskTerminalResult

export type TripoMaskStreamEvent =
  { type: 'progress'; assistantReply?: string } | TripoMaskTerminalResult

export interface TripoMaskFinishView {
  sessionId: string
  taskStatus: 'success' | 'cancelled'
  maskVersion: number | null
  artifact?: TripoArtifact
  masks: number
  llmTurns: number
  chargedCredits: number
}

export interface TripoModule {
  catalog(query?: {
    group?: string
    capability?: string
    model?: string
  }): Promise<TripoCatalogView>
  prepare(request: TripoRequest, context: TripoCallContext): Promise<TripoPreparedView>
  submit(request: TripoRequest, context: TripoCallContext): Promise<TripoTaskView>

  task(ref: string, opts?: { refresh?: boolean }): Promise<TripoTaskView>
  queryTasks(refs: string[]): Promise<TripoBatchTasksView>
  tasks(filter?: { active?: boolean; limit?: number }): Promise<TripoTaskView[]>
  wait(ref: string, timeoutMs?: number): Promise<TripoTaskView>

  account: {
    balance(): Promise<TripoBalanceView>
    usage(query: TripoUsageQuery): Promise<TripoUsagePage>
  }
  files: {
    upload(
      input: TripoFileInput,
      opts?: { mode?: 'auto' | 'multipart' | 'presign'; signal?: AbortSignal },
    ): Promise<TripoFileTokenView>
  }
  maskSessions: {
    open(
      input: { image: TripoInput; autoAnalyze?: boolean },
      context: TripoCallContext,
    ): Promise<TripoMaskSessionView>
    send(
      id: string,
      input: { content: string; stream?: boolean },
      context: TripoCallContext & { onEvent?: (event: TripoMaskStreamEvent) => void },
    ): Promise<TripoMaskMessageResult>
    get(id: string): Promise<TripoMaskSessionView>
    finish(
      id: string,
      input: { maskVersion?: number | null } | undefined,
      context: TripoCallContext,
    ): Promise<TripoMaskFinishView>
  }

  connections: {
    state(): Promise<{ connections: TripoConnectionView[]; store: TripoCredentialStoreView }>
    connect(input: {
      region: TripoRegion
      apiKey: string
      label?: string
    }): Promise<TripoConnectionView>
    disconnect(id: string): Promise<void>
  }

  /** Gateway App 唯一调用；业务调用方只读其余方法。 */
  start(): Promise<void>
  dispose(): Promise<void>
}
