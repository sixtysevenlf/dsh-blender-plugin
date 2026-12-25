import { expect, it } from 'vitest'
import { parseCatalog } from '../../../../src/modeling/guidance/catalog.js'

const root = 'references/foundation/README.md'
const first = 'references/foundation/plane.md'
const second = 'references/methods/check.md'
function article(id: string, kind: string) {
  return `---\nid: ${id}\nkind: ${kind}\ntitle: "${id}"\napplies_to: "flat"\nnot_for: "cloth"\nstability: draft\ntags: ["flat"]\n---\n\n# ${id}\n\nEvidence for ${id}.\n`
}
function files() {
  return new Map([
    [
      'SKILL.md',
      '---\nname: blender-modeling\ndescription: route\nlicense: MIT\n---\n[map](references/foundation/README.md) [plane](references/foundation/plane.md) [check](references/methods/check.md) [test](references/recipes/test.md)',
    ],
    [root, '[plane](plane.md) [check](../methods/check.md) [test](../recipes/test.md)'],
    [first, article('plane', 'foundation')],
    [second, article('check', 'method')],
    ['references/recipes/test.md', article('test', 'recipe')],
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
