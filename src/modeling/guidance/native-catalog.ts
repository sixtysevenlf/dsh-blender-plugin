import path from 'node:path'
import { lstatSync, readFileSync } from 'node:fs'
import type { HostContext } from '../../host/context.js'
import {
  BUNDLED_SKILL_DIR,
  createBundledSkillProvider,
  parseSkillFrontmatter,
  registerBundledSkill,
} from '../../host/skill.js'
import type { ModelingSelectors } from '../rollout.js'
import { loadCatalog, splitGuidanceEntry, type Catalog } from './catalog.js'

export interface KnowledgeSurface {
  catalog?: Catalog
  routed: boolean
  status: 'published' | 'indexed' | 'routed' | 'pending' | 'unavailable'
}

/** Drop unselected instructions before returning the native Skill. Reject unmatched blocks. */
export function projectEntry(text: string, policy: ModelingSelectors): string | null {
  const entry = splitGuidanceEntry(text)
  if (!entry) return null
  return policy.softNorms(
    () => entry.base,
    () => entry.guided,
  )
}

function published() {
  const base = path.join(BUNDLED_SKILL_DIR, 'compat')
  const entry = path.join(base, 'entry.md.txt')
  try {
    if (!lstatSync(base).isDirectory() || !lstatSync(entry).isFile()) return null
    return provider(base, entry, readFileSync(entry, 'utf8'))
  } catch {
    return null
  }
}

function provider(base: string, file: string | null, raw: string) {
  const { meta, body } = parseSkillFrontmatter(raw)
  if (meta.name !== 'blender-modeling' || !meta.description?.trim() || !body.trim()) return null
  return createBundledSkillProvider(
    { name: meta.name, description: meta.description, content: body },
    base,
    file,
  )
}

/** The same native service is optional on both profiles. Neither profile infers the other's availability. */
export function registerModelingKnowledge(
  ctx: HostContext,
  policy: ModelingSelectors,
): KnowledgeSurface {
  const expose = (
    candidate: ReturnType<typeof published>,
    mode: 'published' | 'indexed' | 'routed',
    catalog?: Catalog,
  ): KnowledgeSurface => {
    const handle = registerBundledSkill(ctx, candidate)
    return {
      get catalog() {
        return handle.status === 'registered' ? catalog : undefined
      },
      get routed() {
        return handle.status === 'registered' && mode === 'routed'
      },
      get status() {
        return handle.status === 'registered' ? mode : handle.status
      },
    }
  }
  const legacy = (catalog?: Catalog) =>
    expose(published(), catalog ? 'indexed' : 'published', catalog)
  return policy.catalog(
    () => legacy(),
    () => {
      const catalog = loadCatalog(BUNDLED_SKILL_DIR)
      if (!catalog.ok) {
        ctx.logger?.warn?.('Invalid modeling catalog. Keeping the published Skill.')
        return legacy()
      }
      return policy.router(
        () => legacy(catalog),
        (): KnowledgeSurface => {
          const content = projectEntry(catalog.entry, policy)
          if (content === null) return legacy()
          const candidate = provider(BUNDLED_SKILL_DIR, null, content)
          if (!candidate) return legacy()
          return expose(candidate, 'routed', catalog)
        },
      )
    },
  )
}
