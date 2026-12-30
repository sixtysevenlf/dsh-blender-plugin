import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseTestSelection } from '../../../scripts/test.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'python-filter-'))
const dir = path.join(root, 'tests', 'unit', 'python')
const a = 'tests/unit/python/test_one.py'
const b = 'tests/unit/python/two words.py'
const link = 'tests/unit/python/escape'

beforeAll(() => {
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.join(root, 'other'))
  for (const name of [a, b, 'other/outside.py', 'tests/unit/python/note.md']) {
    fs.writeFileSync(path.join(root, name), '', 'utf8')
  }
  fs.mkdirSync(path.join(dir, 'folder.py'))
  fs.symlinkSync(
    path.join(root, 'other'),
    path.join(root, link),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

function select(...args: string[]) {
  return parseTestSelection(args, root)
}

describe('test runner argument contract', () => {
  it('accepts both npm-forwarded and explicit python separators, with standalone file argv', () => {
    expect(select('python', a, b)).toEqual({ mode: 'python', filters: [a, b] })
    expect(select('python', '--', a, b)).toEqual({ mode: 'python', filters: [a, b] })
    expect(select('python', path.join(root, a))).toEqual({ mode: 'python', filters: [a] })
    expect(select('python', './' + a, a).filters).toEqual([a])
  })
  it('does not narrow an unfiltered run or swallow a Vitest filter', () => {
    expect(select('python')).toEqual({ mode: 'python', filters: [] })
    expect(select()).toEqual({ mode: 'all', filters: [] })
    for (const mode of ['all', 'js', 'unit', 'integration', 'contract']) {
      expect(select(mode, '--', 'spec.ts', '-t', 'case name')).toEqual({
        mode,
        filters: ['spec.ts', '-t', 'case name'],
      })
    }
  })
  it.each([
    '-q',
    '--collect-only',
    '--',
    '',
    '@list.py',
    'tests/../other/outside.py',
    'tests/unit/python/missing.py',
    'other/outside.py',
    'tests/unit/python/folder.py',
    'tests/unit/python/note.md',
    link + '/outside.py',
    a + '::test_one',
    a + ';echo',
    a + '\0.py',
  ])('rejects invalid python file %j before spawning', (arg) => {
    expect(() => select('python', arg)).toThrow()
  })
  it('rejects paths outside the allowed tree before resolving their existence', () => {
    for (const name of ['other/outside.py', 'other/missing.py', 'tests/../other/missing.py']) {
      expect(() => select('python', name)).toThrow('Python selection must stay under tests/')
    }
  })
  it('rejects mixed option/separator injection and a partly valid list', () => {
    expect(() => select('python', a, '--', '-q')).toThrow()
    expect(() => select('python', '--', a, '--maxfail=1')).toThrow()
    expect(() => select('python', a, 'not-there.py')).toThrow()
    expect(() => select('python', path.join(root, 'other', 'outside.py'))).toThrow()
  })
  it.each(['python-contract', 'python-static', 'extension-unit', 'e2e', 'e2e:gui', 'bad-mode'])(
    'keeps non-Vitest mode %s closed to file selection',
    (mode) => {
      expect(() => select(mode, a)).toThrow()
      expect(() => select(mode, '--', a)).toThrow()
    },
  )
})
