// App-owned background reconciler entry: re-exports the stable public surface.
import { TripoReconciler } from './reconciler-cycle.js'
import type { TripoReconcilerOptions } from './reconciler-support.js'

export {
  TRIPO_RECONCILER_DEFAULTS,
  createNodeTripoClock,
  normalizeTripoRemoteStatus,
} from './reconciler-support.js'
export type { TripoClock, TripoDownloadPort, TripoReconcilerOptions } from './reconciler-support.js'
export { TripoReconciler } from './reconciler-cycle.js'
export { isRetryableTripoCode } from './errors.js'
export type { TripoLocalStatus } from './types.js'

export function createTripoReconciler(options: TripoReconcilerOptions): TripoReconciler {
  return new TripoReconciler(options)
}
