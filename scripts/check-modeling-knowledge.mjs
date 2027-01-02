#!/usr/bin/env node
// Structural checks for the portable skill. No host registration or content approval.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  decodeKnowledgeText,
  getLinks,
  parseCatalog,
  prose,
  splitGuidanceEntry,
} from '../src/modeling/guidance/catalog.ts'

const repo = fileURLToPath(new URL('../', import.meta.url))
const root = path.join(repo, 'skills/blender-modeling')
const fixture = JSON.parse(
  decodeKnowledgeText(
    readFileSync(path.join(repo, 'tests/fixtures/modeling/knowledge-router.json')),
  ),
)
const map = 'references/foundation/README.md'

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
    else if (f.isFile()) files.set(name, decodeKnowledgeText(readFileSync(src)))
  }
  return files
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

function mapRoute(files, entry, example) {
  assert.equal(example.via, map, `unknown reading map: ${example.task}`)
  const mapLinks = getLinks(files, fixture.entry, prose(fixture.entry, entry))
  assert(mapLinks.includes(map), 'reading map is unreachable from the entry')
  const matches = prose(map, files.get(map))
    .split('\n')
    .filter((line) => line.startsWith(`- [${example.route}](`))
  assert.equal(matches.length, 1, `missing or ambiguous map route: ${example.task}`)
  return getLinks(files, map, matches[0])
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
  const mapped = new Set()
  let checkedPaths = 0
  assert(fixture.version === 2 && fixture.cases.length, 'empty router fixture')
  for (const c of fixture.cases) {
    assert(c.task && c.review && Array.isArray(c.read) && c.read.length, `invalid case: ${c.task}`)
    const row = Object.hasOwn(c, 'via') ? mapRoute(files, entry, c) : rows.get(c.route)
    assert(row, `missing question: ${c.route}`)
    const expected = c.read.map((id) => {
      assert(ids.has(id), `missing article for ${c.task}: ${id}`)
      return ids.get(id).path
    })
    assert.deepEqual(row, expected, `wrong reading route: ${c.task}`)
    if (Object.hasOwn(c, 'via')) mapped.add(c.route)
    else exercised.add(c.route)
    checkedPaths += row.length
  }
  assert.equal(exercised.size, rows.size, 'untested reading route')
  return { checkedPaths, routes: rows.size, mapRoutes: mapped.size }
}

function inspect(files) {
  for (const [name, value] of files) checkScope(name, value)
  const result = parseCatalog(files)
  assert(result.ok, result.reason)
  const { entry, modules, links } = result
  const ids = new Map(modules.map((item) => [item.id, item]))
  const views = splitGuidanceEntry(entry)
  assert(views, 'invalid guidance block or changed reading routes')
  const verify = (text) => checkRoutes(new Map(files).set(fixture.entry, text), text, ids)
  const routing = verify(views.base)
  assert.deepEqual(verify(views.guided), routing, 'inconsistent reading routes')
  const counts = Object.fromEntries(
    ['foundation', 'method', 'recipe'].map((k) => [k, modules.filter((m) => m.kind === k).length]),
  )
  return {
    ...routing,
    entryBytes: Buffer.byteLength(entry),
    counts,
    links,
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
  for (const example of fixture.cases.filter((item) => item.via === map)) {
    check(
      map,
      (s) => s.replace(`[${example.route}]`, '[unrelated]'),
      /missing or ambiguous map route/,
    )
  }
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
  check(first, (s) => s.replace(/^title: .*$/m, 'title: "   "'), /missing title/)
  const { base } = splitGuidanceEntry(files.get(fixture.entry))
  const start = '<!-- guidance:start -->'
  const end = '<!-- guidance:end -->'
  const wrap = (text) => `${start}\n${text}\n${end}`
  const invalid = /invalid guidance block or changed reading routes/
  for (const block of [
    `${wrap('A')}\n${wrap('B')}`,
    wrap(wrap('nested')),
    `${start}\nmissing end`,
    `missing start\n${end}`,
    `inline ${wrap('text')}`,
    wrap(`[again](${map})`),
  ]) {
    check(fixture.entry, () => `${base}\n${block}`, invalid)
  }
  check(fixture.entry, () => base.replace(/^\|.*(?:\n\|.*)*/m, wrap), invalid)
  check(fixture.entry, () => base.replace(/^\|.*$/m, wrap), invalid)
  check(fixture.entry, () => base.replace(/^\|.*$/m, `$&\n${wrap('break')}`), invalid)
  const anchor = '<a id="optional"></a>'
  check(fixture.entry, () => `${base}\n${wrap(anchor)}\n[link](#optional)`, /missing anchor/)
  check(fixture.entry, () => `${base}\n${anchor}\n${wrap(anchor)}`, /duplicate anchor/)
  assert.throws(() => decodeKnowledgeText(Buffer.from([0xff])), /invalid UTF-8/)
  checked++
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
