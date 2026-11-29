// Render-pass cache entry point for the jobs service.
//
// The cache implementation still lives under `runtime/core/queue/render-cache*`
// while the old owner is removed slice by slice; this module is the only import
// surface the new queue uses, so the files can move here without touching
// business code.
export {
  RenderCache,
  createRenderCache,
  planRenderCache,
  planRenderCacheWithReason,
  renderCacheKey,
  normalizeRenderCacheLimits,
  RENDER_CACHE_DEFAULTS,
  RENDER_CACHE_LIMIT_RANGES,
  RENDER_CACHE_MAX_ENTRY_BYTES,
} from '../../core/queue/render-cache.js'
export type {
  PromoteFrame,
  PromoteResult,
  RenderCacheEntry,
  RenderCachePlan,
  RenderCachePlanResult,
  RenderCacheKeyInput,
  RenderCacheLimits,
  RenderCacheOptions,
  SceneIdentity,
  StoredSceneIdentity,
} from '../../core/queue/render-cache.js'
export { RENDER_PASSES_MANIFEST_VERSION } from '../../core/queue/render-passes-script.js'
