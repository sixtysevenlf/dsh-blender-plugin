// Public entry point for the jobs service (coverage + package surface).
//
// Only model/store/queue/cache public interfaces are re-exported; internal
// helpers stay private to their module.
export {
  DEFAULT_CAPACITY,
  JOB_STATES,
  TERMINAL_STATES,
  TRANSITION_TABLE,
  canTransition,
  isTerminalState,
  transition,
} from './model.js'
export type {
  JobCacheReceipt,
  JobCacheState,
  JobDecision,
  JobEvent,
  JobExecutionResult,
  JobExecutor,
  JobHandle,
  JobKind,
  JobLogs,
  JobRecord,
  JobResult,
  JobSlot,
  JobState,
  QueueCapacity,
  TransitionContext,
  TransitionMeta,
  TransitionResult,
} from './model.js'
export {
  EVENTS_MAX_BYTES,
  JobStore,
  LEGACY_LEDGER_MARKER,
  LEGACY_QUEUE_MARKER,
  LOG_CAP,
  MAX_EVENTS_PER_JOB,
  MAX_JOBS,
  SNAPSHOT_SCHEMA,
  defaultQueueFile,
  failureForCancelTimeout,
  failureForRestart,
  failureForShutdown,
  migrateLegacyQueueState,
  snapshot,
  tailText,
} from './store.js'
export type {
  JobListFilter,
  JobStoreApi,
  JobStoreOptions,
  RunningCancelOutcome,
} from './store.js'
export {
  CANCEL_TIMEOUT_MS,
  JobQueue,
  QueueError,
  ownerKeyOf,
  pendingCount,
  slotFor,
  slotUse,
} from './queue.js'
export type { CancelResult, QueueOptions } from './queue.js'
export {
  RENDER_CACHE_DEFAULTS,
  RENDER_CACHE_LIMIT_RANGES,
  RENDER_CACHE_MAX_ENTRY_BYTES,
  RENDER_PASSES_MANIFEST_VERSION,
  RenderCache,
  createRenderCache,
  normalizeRenderCacheLimits,
  planRenderCache,
  planRenderCacheWithReason,
  renderCacheKey,
} from './cache.js'
export { JobSurface } from './surface.js'
export type { JobQueueLike, JobSurfacePayload } from './surface.js'
export type {
  PromoteFrame,
  PromoteResult,
  RenderCacheEntry,
  RenderCacheKeyInput,
  RenderCacheLimits,
  RenderCacheOptions,
  RenderCachePlan,
  RenderCachePlanResult,
  SceneIdentity,
  StoredSceneIdentity,
} from './cache.js'
