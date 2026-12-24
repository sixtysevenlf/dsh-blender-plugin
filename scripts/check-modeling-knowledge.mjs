#!/usr/bin/env node
// Structural checks for the portable skill. No host registration or content approval.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))
const root = path.join(repo, 'skills/blender-modeling')
const fixture = JSON.parse(
  readFileSync(path.join(repo, 'tests/fixtures/modeling/knowledge-router.json'), 'utf8'),
)
const kinds = { foundation: 'foundation', methods: 'method', recipes: 'recipe' }
const map = 'references/foundation/README.md'
const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

function collect(dir = root, prefix = '', files = new Map()) {
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const name = prefix + f.name
    const src = path.join(dir, f.name)
    if (f.name === '__pycache__') continue
    assert(!f.isSymbolicLink(), `symlink: ${name}`)
    if (f.isDirectory()) collect(src, name + '/', files)
    else if (f.isFile()) files.set(name, readFileSync(src, 'utf8').replace(/\r\n/g, '\n'))
  }
  return files
}

function metadata(name, raw) {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(raw)
  assert(head, `missing frontmatter: ${name}`)
  const meta = Object.create(null)
  for (const line of head[1].split('\n')) {
    const m = /^([a-z_]+): (.+)$/.exec(line)
    assert(m && !(m[1] in meta), `invalid or duplicate key: ${name}: ${line}`)
    const value = m[2]
    meta[m[1]] = /^["[]/.test(value) ? JSON.parse(value) : value
  }
  for (const key of ['id', 'kind', 'title', 'applies_to', 'not_for', 'stability']) {
    assert(typeof meta[key] === 'string' && meta[key].trim(), `missing ${key}: ${name}`)
  }
  assert(slug.test(meta.id), `invalid id: ${name}`)
  const [, group, file] = name.split('/')
  assert(meta.kind === kinds[group], `wrong kind: ${name}`)
  assert(['draft', 'reviewed', 'stable'].includes(meta.stability), `bad stability: ${name}`)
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
  return { meta, body }
}

function prose(name, value) {
  let fence = false
  const out = []
  for (const line of value.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence
    else if (!fence && !/^ {4}/.test(line)) out.push(line.replace(/`[^`]*`/g, ''))
  }
  assert(!fence, `unclosed fence: ${name}`)
  return out.join('\n')
}

function getLinks(files, name, text) {
  const targets = []
  for (const [, raw] of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    if (/^https?:\/\//.test(raw)) continue
    const [file, id] = decodeURIComponent(raw).split('#')
    assert(!file.includes('\\') && !/^(?:\/|[a-z]+:)/i.test(file), `invalid path: ${raw}`)
    const target = file ? path.posix.join(path.posix.dirname(name), file) : name
    assert(!target.startsWith('../') && files.has(target), `broken link: ${name} → ${raw}`)
    if (id)
      assert(files.get(target).includes(`<a id="${id}"></a>`), `missing anchor: ${name} → ${raw}`)
    targets.push(target)
  }
  return targets
}

function inspect(files) {
  const entry = files.get(fixture.entry)
  assert(
    /^---\nname: blender-modeling\ndescription: .+\nlicense: .+\n---\n/.test(entry),
    'invalid skill entry',
  )
  assert(Buffer.byteLength(entry) < 8192 && !entry.includes('```'), 'long entry or embedded code')
  assert(files.has(map), 'missing navigation map')
  const ids = new Map()
  const bodies = new Set()
  const graph = new Map()
  for (const [name, value] of files) {
    if (!name.endsWith('.md')) continue
    assert(name === fixture.entry || !name.endsWith('/SKILL.md'), `nested entry: ${name}`)
    const text = prose(name, value)
    const anchors = [...text.matchAll(/<a id="([^"]+)"><\/a>/g)].map((m) => m[1])
    assert(new Set(anchors).size === anchors.length, `duplicate anchor: ${name}`)
    graph.set(name, getLinks(files, name, text))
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
  const direct = new Set(graph.get(fixture.entry))
  assert(direct.has(map), 'map not reachable from entry')
  for (const item of ids.values())
    assert(graph.get(map).includes(item.path), `missing from map: ${item.id}`)
  for (const kind of Object.values(kinds)) {
    assert(
      [...ids.values()].some((item) => item.kind === kind && direct.has(item.path)),
      `no direct ${kind} route`,
    )
  }
  assert(
    fixture.cases.length && fixture.cases.every((c) => c.task && c.read.length),
    'empty router fixture',
  )
  for (const c of fixture.cases) {
    for (const id of c.read) assert(ids.has(id), `missing route for ${c.task}: ${id}`)
  }
  const modules = [...ids.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const counts = Object.fromEntries(
    Object.values(kinds).map((k) => [k, modules.filter((m) => m.kind === k).length]),
  )
  return {
    entryBytes: Buffer.byteLength(entry),
    counts,
    links: [...graph.values()].flat().length,
    cases: fixture.cases.length,
    modules,
  }
}

function negativeChecks(files) {
  const first = 'references/foundation/hard-surface-and-shading.md'
  const second = 'references/foundation/organic-soft-procedural.md'
  const check = (target, change, error) => {
    const modified = new Map(files)
    modified.set(target, change(files.get(target)))
    assert.throws(() => inspect(modified), error)
  }
  check(
    second,
    (s) => s.replace('id: organic-soft-procedural', 'id: hard-surface-and-shading'),
    /duplicate id/,
  )
  check(first, (s) => s.replace('kind: foundation\n', ''), /missing kind/)
  check(first, (s) => s.replace('kind: foundation', 'kind: method'), /wrong kind/)
  check(first, (s) => s.replace(/^not_for: .*\n/m, ''), /missing not_for/)
  check(first, (s) => s + '\n[broken](absent.md)\n', /broken link/)
  check(first, (s) => s + '\n[bad](#nowhere)\n', /missing anchor/)
  check(first, (s) => s + '\n[outside](../../../other.md)\n', /broken link/)
  check(first, (s) => s + '\n```python\n', /unclosed fence/)
  check(fixture.entry, (s) => s + 'x'.repeat(8192), /long entry/)
  return 9
}

const files = collect()
const report = inspect(files)
const negative = process.argv.includes('--self-test') ? negativeChecks(files) : 0
if (process.argv.includes('--json')) console.log(JSON.stringify({ ...report, negative }, null, 2))
else
  console.log(
    JSON.stringify({
      ...report,
      modules: report.modules.length,
      negative,
      contentApproval: 'not assessed',
    }),
  )
