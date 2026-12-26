// Tripo runtime module surface. Public DTOs, stable errors and the module
// factory are re-exported here; internal mutable transport/vault/store/
// reconciler stay unexported.
import { createTripoModule as createTripoModuleImpl } from './module.js'
import type { TripoModuleOptions } from './module.js'
import type { TripoModule } from './types.js'

export function createTripoModule(options: TripoModuleOptions): TripoModule {
  return createTripoModuleImpl(options)
}
export type { TripoRuntime } from './wire.js'
export type {
  TripoModuleOptions,
  TripoModuleRequestClient,
  TripoModuleTransportFactory,
} from './module.js'
export {
  TRIPO_ERROR_CODES,
  TRIPO_ERROR_RETRYABLE,
  TripoModuleError,
  isRetryableTripoCode,
  isTripoErrorCode,
  isTripoModuleError,
  redactTripoJson,
  redactTripoText,
  toTripoErrorData,
} from './errors.js'
export type {
  TripoArtifact,
  TripoBalanceView,
  TripoBatchTasksView,
  TripoCallContext,
  TripoCapabilityId,
  TripoCatalogCapability,
  TripoCatalogModel,
  TripoCatalogOperation,
  TripoCatalogView,
  TripoConnectionView,
  TripoCredentialStoreView,
  TripoErrorData,
  TripoFileInput,
  TripoFileTokenView,
  TripoInput,
  TripoJson,
  TripoLocalStatus,
  TripoMaskFinishView,
  TripoMaskMessage,
  TripoMaskMessageResult,
  TripoMaskSessionView,
  TripoMaskStreamEvent,
  TripoMaskTerminalResult,
  TripoMaskVersion,
  TripoModule,
  TripoPollPausedReason,
  TripoPreparedView,
  TripoRegion,
  TripoRemoteStatus,
  TripoRequest,
  TripoSource,
  TripoTaskView,
  TripoUsageItem,
  TripoUsagePage,
  TripoUsageQuery,
} from './types.js'
