import assert from 'node:assert/strict'
import { isUtf8 } from 'node:buffer'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export type Kind = 'foundation' | 'method' | 'recipe'
export interface KnowledgeModule {
  id: string
  kind: Kind
  title: string
  path: string
  applies_to: string
  not_for: string
  stability: string
  tags: readonly string[]
}
export interface Catalog {
  ok: true
  entry: string
  modules: readonly KnowledgeModule[]
  links: number
}
type Result = Catalog | { ok: false; reason: string }

const kinds = { foundation: 'foundation', methods: 'method', recipes: 'recipe' }
// The frozen guidance.kind contract has only three values. Approved rule leaves
// under references/rules/ use the existing method kind; only these exact leaf
// names may register there, and the navigation map must still link real files.
const ruleLeaves = new Set(['high-risk-v1.md', 'budget-calibration.md'])
const map = 'references/foundation/README.md'
const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

function expectedKind(group: string | undefined, file: string | undefined): string | undefined {
  if (group === 'rules') return file !== undefined && ruleLeaves.has(file) ? 'method' : undefined
  return group !== undefined && Object.hasOwn(kinds, group)
    ? kinds[group as keyof typeof kinds]
    : undefined
}

function metadata(name: string, raw: string) {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(raw)
  assert(head, `missing frontmatter: ${name}`)
  const meta: Record<string, unknown> = Object.create(null)
  for (const line of head[1].split('\n')) {
    const m = /^([a-z_]+): (.+)$/.exec(line)
    assert(m && !(m[1] in meta), `invalid or duplicate key: ${name}: ${line}`)
    const value = m[2]
    meta[m[1]] = value.startsWith('"') || value.startsWith('[') ? JSON.parse(value) : value
  }
  for (const key of ['id', 'kind', 'title', 'applies_to', 'not_for', 'stability']) {
    assert(typeof meta[key] === 'string' && meta[key].trim(), `missing ${key}: ${name}`)
  }
  assert(typeof meta.id === 'string' && slug.test(meta.id), `invalid id: ${name}`)
  const [, group, file] = name.split('/')
  const kind = expectedKind(group, file)
  assert(kind !== undefined && meta.kind === kind, `wrong kind: ${name}`)
  assert(
    typeof meta.stability === 'string' && ['draft', 'reviewed', 'stable'].includes(meta.stability),
    `bad stability: ${name}`,
  )
  const tags = meta.tags ?? []
  assert(
    Array.isArray(tags) &&
      tags.every((t) => typeof t === 'string' && slug.test(t)) &&
      new Set(tags).size === tags.length,
    `invalid tags: ${name}`,
  )
  const body = raw.slice(head[0].length).trim()
  assert(
    body.startsWith('# ' + meta.title + '\n') && body.split('\n').slice(1).join('').trim(),
    `missing body or title mismatch: ${file}`,
  )
  return {
    meta: {
      id: meta.id,
      kind: meta.kind as Kind,
      title: String(meta.title),
      applies_to: String(meta.applies_to),
      not_for: String(meta.not_for),
      stability: meta.stability,
      tags: tags as string[],
    },
    body,
  }
}

export function prose(name: string, value: string) {
  let fence = false
  const out = []
  for (const line of value.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence
    else if (!fence && !/^ {4}/.test(line)) out.push(line.replace(/`[^`]*`/g, ''))
  }
  assert(!fence, `unclosed fence: ${name}`)
  return out.join('\n')
}

function* localLinks(text: string) {
  for (const [, raw] of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    if (!/^https?:\/\//.test(raw)) yield raw
  }
}

function entryRoutes(entry: string) {
  const text = prose('SKILL.md', entry)
  return {
    // Keep adjacent rows together so optional prose cannot split the reading table.
    tables: text.match(/^[ \t]*\|.*(?:\n[ \t]*\|.*)*/gm) ?? [],
    links: [...localLinks(text)],
  }
}

/** Only a single, complete block of optional prose may differ between the two entries. */
export function splitGuidanceEntry(text: string): { base: string; guided: string } | null {
  if (!text.includes('<!-- guidance:')) return { base: text, guided: text }
  const base: string[] = []
  const guided: string[] = []
  let state: 'before' | 'inside' | 'after' = 'before'
  for (const line of text.split('\n')) {
    if (line === '<!-- guidance:start -->' && state === 'before') state = 'inside'
    else if (line === '<!-- guidance:end -->' && state === 'inside') state = 'after'
    else {
      if (line.includes('<!-- guidance:')) return null
      if (state !== 'inside') base.push(line)
      guided.push(line)
    }
  }
  if (state !== 'after' || text.includes('```')) return null
  const result = { base: base.join('\n'), guided: guided.join('\n') }
  return isDeepStrictEqual(entryRoutes(result.base), entryRoutes(result.guided)) ? result : null
}

export function getLinks(files: ReadonlyMap<string, string>, name: string, text: string) {
  const targets: string[] = []
  for (const raw of localLinks(text)) {
    const [file, id] = decodeURIComponent(raw).split('#')
    assert(!file.includes('\\') && !/^(?:\/|[a-z]+:)/i.test(file), `invalid path: ${raw}`)
    const target = file ? path.posix.join(path.posix.dirname(name), file) : name
    assert(
      !target.startsWith('../') && !target.startsWith('compat/') && files.has(target),
      `broken link: ${name} → ${raw}`,
    )
    if (id)
      assert(files.get(target)?.includes(`<a id="${id}"></a>`), `missing anchor: ${name} → ${raw}`)
    targets.push(target)
  }
  return targets
}

function validateEntry(entry: string | undefined): asserts entry is string {
  assert(
    entry && /^---\nname: blender-modeling\ndescription: .+\nlicense: .+\n---\n/.test(entry),
    'invalid skill entry',
  )
  assert(Buffer.byteLength(entry) < 8192 && !entry.includes('```'), 'long entry or embedded code')
}

const rootFiles = ['SKILL.md', 'NOTICE.md', 'README.md', 'LICENSE']
function inspect(sourceFiles: ReadonlyMap<string, string>) {
  const files = new Map<string, string>()
  for (const [name, text] of sourceFiles) {
    assert(!name.endsWith('/SKILL.md'), `nested entry: ${name}`)
    if (rootFiles.includes(name) || name.startsWith('references/')) files.set(name, text)
  }
  const entry = files.get('SKILL.md')
  validateEntry(entry)
  assert(files.has(map), 'missing navigation map')
  const ids = new Map<string, KnowledgeModule>()
  const bodies = new Set()
  const graph = new Map<string, string[]>()
  for (const [name, value] of files) {
    assert(
      !name.includes('\\') &&
        path.posix.normalize(name) === name &&
        !name.startsWith('../') &&
        !path.posix.isAbsolute(name),
      `invalid path: ${name}`,
    )
    if (name.startsWith('references/'))
      assert(name.endsWith('.md'), `non-document resource: ${name}`)
    if (!name.endsWith('.md')) continue
    assert(name === 'SKILL.md' || !name.endsWith('/SKILL.md'), `nested entry: ${name}`)
    const text = prose(name, value)
    const anchors = [...text.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1])
    assert(new Set(anchors).size === anchors.length, `duplicate anchor: ${name}`)
    const links = getLinks(files, name, text)
    graph.set(name, links)
    if (name === map || !name.startsWith('references/')) continue
    if (name.split('/').length === 2) {
      assert(
        value.includes('foundation/README.md') &&
          !value.includes('```') &&
          Buffer.byteLength(value) < 4096,
        `unexpected unclassified article: ${name}`,
      )
      continue
    }
    const { meta, body } = metadata(name, value)
    assert(!ids.has(meta.id), `duplicate id: ${meta.id}`)
    assert(
      name.split('/').length === 3 && path.posix.basename(name) === `${meta.id}.md`,
      `id/path mismatch: ${name}`,
    )
    const source = body.split('\n').slice(1).join('\n').split('\n---\n')[0].trim()
    assert(!bodies.has(source), `duplicate body: ${name}`)
    bodies.add(source)
    ids.set(meta.id, { ...meta, path: name })
  }
  const direct = new Set(graph.get('SKILL.md'))
  assert(direct.has(map), 'map not reachable from entry')
  for (const item of ids.values())
    assert(graph.get(map)?.includes(item.path), `missing from map: ${item.id}`)
  for (const kind of Object.values(kinds)) {
    assert(
      [...ids.values()].some((item) => item.kind === kind && direct.has(item.path)),
      `no direct ${kind} route`,
    )
  }
  return {
    ok: true as const,
    entry,
    modules: [...ids.values()].sort((a, b) => a.id.localeCompare(b.id, 'en')),
    links: [...graph.values()].flat().length,
  }
}

export function parseCatalog(files: ReadonlyMap<string, string>): Result {
  try {
    const entry = files.get('SKILL.md')
    validateEntry(entry)
    const views = splitGuidanceEntry(entry)
    assert(views, 'invalid guidance block or changed reading routes')
    if (views.base === entry) return inspect(files)
    // Check inbound links and anchors against the actual entry seen in each mode.
    const projected = new Map(files)
    const catalog = inspect(projected.set('SKILL.md', views.base))
    inspect(projected.set('SKILL.md', views.guided))
    return { ...catalog, entry }
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'invalid knowledge package',
    }
  }
}

export function decodeKnowledgeText(bytes: Buffer): string {
  assert(isUtf8(bytes), 'invalid UTF-8 in knowledge package')
  return bytes.toString('utf8').replace(/\r\n/g, '\n')
}

/** Fixed package inputs only. No user path or symlink becomes a reference. */
export function loadCatalog(root: string): Result {
  try {
    assert(lstatSync(root).isDirectory(), 'expected a package directory')
    const files = new Map<string, string>()
    const visit = (name: string): void => {
      const source = path.join(root, name)
      const stat = lstatSync(source)
      if (stat.isDirectory()) {
        assert(name.split('/').length <= 2, 'unexpected directory depth')
        for (const child of readdirSync(source).sort()) visit(name + '/' + child)
        return
      }
      assert(stat.isFile() && stat.size <= 512 * 1024 && files.size < 512, 'invalid knowledge file')
      files.set(name, decodeKnowledgeText(readFileSync(source)))
    }
    for (const name of rootFiles) {
      if (name === 'SKILL.md' || lstatSync(path.join(root, name), { throwIfNoEntry: false }))
        visit(name)
    }
    visit('references')
    return parseCatalog(files)
  } catch {
    return { ok: false, reason: 'unavailable or unsafe knowledge package' }
  }
}
