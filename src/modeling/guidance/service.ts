import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { BUNDLED_SKILL_DIR, parseSkillFrontmatter } from '../../host/skill.js'
import type { KnowledgeModule } from './catalog.js'

function readFoundation(id: string): string | undefined {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) return
  const refs = path.join(BUNDLED_SKILL_DIR, 'references')
  const base = path.join(refs, 'foundation')
  if (![BUNDLED_SKILL_DIR, refs, base].every((dir) => lstatSync(dir).isDirectory())) return
  const file = path.join(base, id + '.md')
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 512 * 1024) return
  const { meta, body } = parseSkillFrontmatter(readFileSync(file, 'utf8'))
  return meta.kind === 'foundation' && meta.id === id ? body.trim() : undefined
}

/** Resolve tags supplied by a task. No text classification, network or user-provided paths. */
export function guidanceService(modules: readonly KnowledgeModule[], read = readFoundation) {
  const foundation = new Map(
    modules.filter((m) => m.kind === 'foundation').map((m) => [m.id, m.tags]),
  )
  return {
    query(tags: readonly string[]) {
      const selected = new Set(tags)
      return [...foundation]
        .filter(([, labels]) => labels.some((t) => selected.has(t)))
        .map(([id]) => id)
        .sort()
    },
    read(id: string) {
      return foundation.has(id) ? read(id) : undefined
    },
    has(id: string) {
      return foundation.has(id)
    },
  }
}
export type GuidanceService = ReturnType<typeof guidanceService>
