// Render-pass cache entry point for the jobs service.
//
// The cache implementation owns the render-cache files in this directory.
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
} from './render-cache.js'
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
} from './render-cache.js'
export { RENDER_PASSES_MANIFEST_VERSION } from './render-passes-script.js'
