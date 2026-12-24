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
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'en'),
  )
  for (const f of entries) {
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
    meta[m[1]] = value.startsWith('"') || value.startsWith('[') ? JSON.parse(value) : value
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

// These are regressions we observed in the earlier migration. This cannot
// establish quality, compatibility with a host or semantic correctness.
function checkScope(name, value) {
  if (!name.startsWith('references/') && name !== fixture.entry) return
  assert(name.endsWith('.md'), `non-document resource: ${name}`)
  const legacy = /\bR\d{2,}\b|\bS[0-8]\b|Blender\s+5\.2\b|^source:|\bHANDBOOK\.md\b/im
  const api =
    /vehicle_|assembly\.vehicle|dsh_blender_runtime|runpy\b|\bbpy\.|rail_guides|interface_checks|panel_checks|wheel_pairs|shape-check\.mjs|\.py\b/i
  assert(!legacy.test(value), `historical dependency: ${name}`)
  assert(!api.test(value), `private API or script: ${name}`)
  if (!name.startsWith('references/recipes/'))
    assert(!/汽车|车型|车壳|轮胎|\bvehicle\b/i.test(value), `domain-specific route: ${name}`)
  assert(
    !/boundary\s*[=＝]\s*0|程序化材质必须烘焙|每个操作必须截图|最长边\s*2\.5%/i.test(value),
    `unscoped acceptance rule: ${name}`,
  )
}

function checkRoutes(files, entry, ids) {
  const rows = new Map()
  for (const line of prose(fixture.entry, entry).split('\n')) {
    if (!line.startsWith('|')) continue
    const targets = getLinks(files, fixture.entry, line)
    if (!targets.length) continue
    const label = line.split('|')[1].trim()
    assert(label && !rows.has(label), `ambiguous route: ${label}`)
    rows.set(label, targets)
  }
  const exercised = new Set()
  let checkedPaths = 0
  assert(fixture.version === 2 && fixture.cases.length, 'empty router fixture')
  for (const c of fixture.cases) {
    assert(c.task && c.review && Array.isArray(c.read) && c.read.length, `invalid case: ${c.task}`)
    const row = rows.get(c.route)
    assert(row, `missing question: ${c.route}`)
    const expected = c.read.map((id) => {
      assert(ids.has(id), `missing article for ${c.task}: ${id}`)
      return ids.get(id).path
    })
    assert.deepEqual(row, expected, `wrong reading route: ${c.task}`)
    exercised.add(c.route)
    checkedPaths += row.length
  }
  assert.equal(exercised.size, rows.size, 'untested reading route')
  return { checkedPaths, routes: rows.size }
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
    checkScope(name, value)
    if (!name.endsWith('.md')) continue
    assert(name === fixture.entry || !name.endsWith('/SKILL.md'), `nested entry: ${name}`)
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
  const routing = checkRoutes(files, entry, ids)
  const modules = [...ids.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'))
  const counts = Object.fromEntries(
    Object.values(kinds).map((k) => [k, modules.filter((m) => m.kind === k).length]),
  )
  return {
    ...routing,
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
  let checked = 0
  const check = (target, change, error) => {
    const modified = new Map(files)
    const value = change(files.get(target))
    assert.notEqual(value, files.get(target), `ineffective mutation: ${target}`)
    modified.set(target, value)
    assert.throws(() => inspect(modified), error)
    checked++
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
  check(first, (s) => s + '\n读取 `vehicle_package.inspection`。', /private API/)
  check(first, (s) => s + '\n参照 R54 的原笔记。', /historical dependency/)
  check(second, (s) => s + '\n按车型检查所有对象。', /domain-specific route/)
  check(first, (s) => s + '\n程序化材质必须烘焙。', /unscoped acceptance rule/)
  check(fixture.entry, (s) => s.replace('开孔后高光扭曲', 'missing'), /missing question/)
  check(
    fixture.entry,
    (s) => s.replace('methods/hard-surface-judgement.md', 'methods/registration.md'),
    /wrong reading route/,
  )
  check('references/helper.py', () => '# no scripts in the knowledge tree', /non-document resource/)
  check(first, (s) => s.replace('tags: [', 'tags: [false,'), /invalid tags/)
  check(
    first,
    (s) => s.replace('id: hard-surface-and-shading', 'id: misnamed-asset'),
    /id\/path mismatch/,
  )
  check(
    map,
    (s) => s.replace('[硬表面与着色](hard-surface-and-shading.md)', '缺少基础条目'),
    /missing from map/,
  )
  return checked
}

export function checkKnowledge(selfTest = false) {
  const files = collect()
  const report = inspect(files)
  const negative = selfTest ? negativeChecks(files) : 0
  return { ...report, negative, contentApproval: 'not assessed' }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = checkKnowledge(process.argv.includes('--self-test'))
  console.log(
    process.argv.includes('--json')
      ? JSON.stringify(report, null, 2)
      : JSON.stringify({ ...report, modules: report.modules.length }),
  )
}
