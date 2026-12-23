// The single Tripo v3 REST transport entry: re-exports the stable public surface.
import { TripoTransport } from './transport-client.js'
import type { TripoRegion } from './types.js'
import type { TripoTransportOptions } from './transport-core.js'

export { TRIPO_TRANSPORT_DEFAULTS, resolveTripoRetryConfig } from './transport-core.js'
export type {
  TripoSafetyClass,
  TripoTimeoutClass,
  TripoRetryConfig,
  ResolvedTripoRetryConfig,
  TripoSleep,
  TripoTransportOptions,
  TripoRequestBody,
  TripoRequestOptions,
  TripoStreamHandle,
  TripoPutOptions,
  TripoPresignedUploadOptions,
  TripoPresignedUploadResult,
} from './transport-core.js'
export { TripoTransport } from './transport-client.js'

export function createTripoTransport(options: TripoTransportOptions): TripoTransport {
  return new TripoTransport(options)
}

export function supportedTripoRegions(): readonly TripoRegion[] {
  return ['ov']
}
