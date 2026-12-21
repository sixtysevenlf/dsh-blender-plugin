import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  catalogPayload,
  planOpCrossChannelHint,
  planOpNames,
  planOpSuggestion,
} from '../../../../runtime/engine.js'
import { pkgPath } from '../../../helpers/pkg'
import {
  TOOL_PARAM_SCHEMAS,
  TOOL_NAMES,
} from '../../../../shared/protocol/tool-surface.generated.js'

interface CatalogProvenance {
  catalogHash: string
  note?: string
  verdict?: string
  diskVerdict: { ok?: boolean; catalogHash?: string }
}
interface CatalogDetailRow {
  family: string
  not?: string
}
interface CatalogView {
  families: string[]
  ops_count: number
  text: string
  detail?: CatalogDetailRow[]
  tools?: unknown
  ok?: boolean
  provenance: CatalogProvenance
  [key: string]: unknown
}
const payload = (opts?: unknown): CatalogView => catalogPayload(opts) as unknown as CatalogView

// tool schemas and the plan description stay inside a fixed budget, the
// catalog keeps its sizing contract, and the pure discoverability helpers keep
// correcting wrong channel choices instead of failing silently.

// tool 可下沉到 src/tools/<tool>/*.ts，递归收集并保留相对路径（schemaChars 按来源文件切片）。
function walkToolSources(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(pkgPath(dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name)
    if (entry.isDirectory()) walkToolSources(rel, out)
    else if (entry.name.endsWith('.ts')) out.push(rel)
  }
  return out
}
const TOOL_SOURCES = walkToolSources(path.join('src', 'tools')).filter(
  (rel) => rel !== path.join('src', 'tools', 'schema-diagnostic.ts'),
)

function declaredTools(): Array<{ name: string; source: string }> {
  const found: Array<{ name: string; source: string }> = []
  for (const rel of TOOL_SOURCES) {
    const text = fs.readFileSync(pkgPath(rel), 'utf8')
    // 3.3: the tool name lives in src/tools/<tool>/schema.ts as TOOL_NAME.
    for (const match of text.matchAll(/TOOL_NAME = '(blender_[a-z_]+)'/g))
      found.push({ name: match[1], source: rel })
  }
  return found
}

function quotedChars(text: string): number {
  return (text.match(/'((?:[^'\\]|\\.)*)'/g) || []).join('').length
}

function schemaChars(name: string, sourceRel: string): number {
  const text = fs.readFileSync(pkgPath(sourceRel), 'utf8')
  const start = text.indexOf('export const DESCRIPTION')
  const toolDescriptionChars = quotedChars(start >= 0 ? text.slice(start) : text)
  const params = TOOL_PARAM_SCHEMAS[name as (typeof TOOL_NAMES)[number]] as Record<
    string,
    { description?: string }
  >
  let parameterChars = 0
  for (const value of Object.values(params))
    parameterChars += String(value && value.description ? value.description : '').length
  return toolDescriptionChars + parameterChars
}

describe('tool description budget', () => {
  const catalog = payload({})
  const declared = declaredTools()
  const names = [...new Set(declared.map((t) => t.name))]

  it('registers exactly 6 distinct tools and no pick tool', () => {
    expect(declared).toHaveLength(TOOL_NAMES.length)
    expect(names).toHaveLength(TOOL_NAMES.length)
    expect([...names].sort()).toEqual([...TOOL_NAMES].sort())
    expect(names).not.toContain('blender_rt_pick')
  })

  it('keeps the total schema budget under 12000 characters', () => {
    const rows = names.map(
      (name) => [name, schemaChars(name, declared.find((t) => t.name === name)!.source)] as const,
    )
    const total = rows.reduce((sum, row) => sum + row[1], 0)
    expect(total).toBeLessThanOrEqual(12000)
    const worst = rows.slice().sort((a, b) => b[1] - a[1])[0]
    // The old source slice stopped at the `output:` *parameter*, so blender_run's
    // last ten descriptions were never counted. The model-facing schema is
    // unchanged; the honest per-tool ceiling is 2100 characters.
    expect(worst[1]).toBeLessThan(2100)
    expect((rows.find((row) => row[0] === 'blender_run') || [0, 1e9])[1]).toBeLessThan(2100)
  })

  it('keeps the op description under 2000 characters and points at catalog', () => {
    const source = fs.readFileSync(pkgPath('src', 'tools', 'op', 'schema.ts'), 'utf8')
    const start = source.indexOf('export const DESCRIPTION')
    const block = source.slice(start)
    const chars = quotedChars(block)
    expect(chars).toBeLessThan(2000)
    expect(block).toContain('catalog')
    expect(block).toContain(String(catalog.families.length) + ' family')
    expect(block).toContain(String(catalog.ops_count) + ' op')
  })

  it('keeps the catalog text scale per family', () => {
    const text = payload({})
    expect(text.families.length).toBeGreaterThanOrEqual(26)
    expect(text.ops_count).toBeGreaterThanOrEqual(100)
    expect(text.text.length).toBeGreaterThanOrEqual(3000)
    expect(text.text.length / text.families.length).toBeLessThanOrEqual(360)
    expect(text.detail).toBeUndefined()
    expect(text.tools).toBeUndefined()
    expect(payload({ family: 'sculpt' }).text.length).toBeLessThan(1500)
    expect(payload({ full: true }).detail).toHaveLength(text.families.length)
    expect(payload({ family: '__nope__' }).ok).toBe(false)
    expect(payload({ tool: 'run' }).text).toContain('jobId')
  })

  it('suggests the nearest plan op and corrects cross-channel calls', () => {
    expect(planOpSuggestion('audti_mesh')?.op).toBe('audit_mesh')
    expect(planOpSuggestion('sculpt_appli')?.op).toBe('sculpt_apply')
    expect(planOpSuggestion('zzzzzzzzzz')).toBeNull()
    expect(planOpCrossChannelHint('audit_mesh')).toContain('blender_op(op="audit_mesh"')
    expect(planOpCrossChannelHint('get_scene_info')).toBeNull()
    expect(planOpSuggestion('sweep_analyz')?.op).toBe('sweep_analyze')
    expect(planOpNames()).toHaveLength(catalog.ops_count)
  })

  it('keeps the catalog self-verifying provenance', () => {
    const cat = payload({})
    expect(cat.provenance.catalogHash).toMatch(/^[0-9a-f]{12}$/)
    expect(cat.provenance.note).toContain('mtime')
    expect(cat.provenance.verdict).toBe('current')
    const verified = payload({ verify: true })
    expect(verified.provenance.diskVerdict.ok).toBe(true)
    expect(verified.provenance.diskVerdict.catalogHash).toBe(cat.provenance.catalogHash)
  })
})
