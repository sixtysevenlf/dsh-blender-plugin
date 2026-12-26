import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { pkgPath } from '../../../helpers/pkg'
import {
  loadCatalog,
  parseCatalog,
  splitGuidanceEntry,
} from '../../../../src/modeling/guidance/catalog.js'

const root = 'references/foundation/README.md'
const first = 'references/foundation/plane.md'
const second = 'references/methods/check.md'
function article(id: string, kind: string) {
  return `---\nid: ${id}\nkind: ${kind}\ntitle: "${id}"\napplies_to: "flat"\nnot_for: "cloth"\nstability: draft\ntags: ["flat"]\n---\n\n# ${id}\n\nEvidence for ${id}.\n`
}
const header = '---\nname: blender-modeling\ndescription: route\nlicense: MIT\n---\n'
const recipe = 'references/recipes/test.md'
const routes = `[map](${root}) [plane](${first}) [check](${second}) [test](${recipe})`
function files(entry = header + routes) {
  return new Map([
    ['SKILL.md', entry],
    [root, '[plane](plane.md) [check](../methods/check.md) [test](../recipes/test.md)'],
    [first, article('plane', 'foundation')],
    [second, article('check', 'method')],
    [recipe, article('test', 'recipe')],
  ])
}

it('keeps one copy of each typed leaf with metadata and local links', () => {
  const result = parseCatalog(files())
  expect(result.ok).toBe(true)
  if (!result.ok) throw Error(result.reason)
  expect(result.modules.map((m) => m.kind).sort()).toEqual(['foundation', 'method', 'recipe'])
  expect(result.modules.find((m) => m.id === 'plane')).toMatchObject({
    path: first,
    tags: ['flat'],
    applies_to: 'flat',
    not_for: 'cloth',
    stability: 'draft',
  })
})

it.each([
  ['duplicate id', article('plane', 'method')],
  ['missing kind', article('check', 'method').replace('kind: method\n', '')],
  ['wrong kind', article('check', 'recipe')],
  [
    'blank title with a matching heading',
    article('check', 'method')
      .replace('title: "check"', 'title: "   "')
      .replace('# check', '#    '),
  ],
  [
    'duplicate body',
    article('check', 'method').replace('Evidence for check', 'Evidence for plane'),
  ],
  ['broken link', article('check', 'method') + '[missing](absent.md)'],
  ['outside', article('check', 'method') + '[escape](../../../outside.md)'],
  ['bad anchor', article('check', 'method') + '[anchor](#absent)'],
  ['unclosed fence', article('check', 'method') + '```typescript'],
  ['bad tags', article('check', 'method').replace('["flat"]', '[true]')],
  ['malformed yaml', '---\nkind: method\n---\n# check'],
])('returns a diagnostic for %s without crashing the host', (_, text) => {
  const data = files()
  data.set(second, text)
  expect(parseCatalog(data)).toMatchObject({ ok: false, reason: expect.any(String) })
})

it('fails on empty entries, unlinked leaves, extra Skill registrations and missing indexes', () => {
  for (const key of ['SKILL.md', root, first]) {
    const data = files()
    data.delete(key)
    expect(parseCatalog(data).ok).toBe(false)
  }
  const data = files()
  data.set('references/recipes/hidden.md', article('hidden', 'recipe'))
  expect(parseCatalog(data).ok).toBe(false)
  const other = files()
  other.set('references/extra/SKILL.md', 'second entry')
  expect(parseCatalog(other).ok).toBe(false)
})

const start = '<!-- guidance:start -->'
const end = '<!-- guidance:end -->'
const tableHeader = '| Problem | Read in order |\n| --- | --- |'
const row = `| Plane | [plane](${first}) → [check](${second}) |`
const table = `${tableHeader}\n${row}`

it('projects optional prose while preserving routes, blank lines and the final newline', () => {
  const tail = `\n${table}\n${routes}\n`
  const entry = `${header}${start}\nOptional\n${end}\n${tail}`
  const base = header + tail
  const guided = `${header}Optional\n${tail}`
  expect(parseCatalog(files(entry))).toMatchObject({ ok: true, entry })
  expect(splitGuidanceEntry(entry)).toEqual({ base, guided })
  expect(splitGuidanceEntry(base)).toEqual({ base, guided: base })
})

it.each([
  ['two separate blocks', `${start}\nA\n${end}\n${start}\nB\n${end}`],
  ['nested blocks', `${start}\n${start}\nA\n${end}\n${end}`],
  ['missing end', `${start}\nA`],
  ['missing start', `A\n${end}`],
  ['inline marker', `Before ${start}\nA\n${end}`],
])('rejects malformed guidance with %s', (_, block) => {
  const entry = `${header}${routes}\n${block}`
  expect(parseCatalog(files(entry))).toMatchObject({ ok: false, reason: expect.any(String) })
  expect(splitGuidanceEntry(entry)).toBeNull()
})

it.each([
  ['all direct links', routes, ''],
  ['the reading table even when every target is linked elsewhere', table, routes],
  ['only the reading table header', tableHeader, `${row}\n${routes}`],
  ['one additional local link', `[again](${second})`, routes],
])('rejects guidance that hides %s when disabled', (_, hidden, visible) => {
  const plain = `${header}${hidden}\n${visible}`
  const entry = `${header}${start}\n${hidden}\n${end}\n${visible}`
  expect(parseCatalog(files(plain)).ok).toBe(true)
  expect(parseCatalog(files(entry))).toMatchObject({ ok: false, reason: expect.any(String) })
  expect(splitGuidanceEntry(entry)).toBeNull()
})

it('rejects invalid UTF-8 bytes in an otherwise readable knowledge package', () => {
  const parent = pkgPath('temp', 'test-artifacts')
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(path.join(parent, 'guidance-catalog-'))
  try {
    for (const [name, text] of files()) {
      const file = path.join(dir, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, text, 'utf8')
    }
    expect(loadCatalog(dir).ok).toBe(true)
    appendFileSync(path.join(dir, second), Buffer.from([0xff]))
    expect(loadCatalog(dir)).toMatchObject({ ok: false, reason: expect.any(String) })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
