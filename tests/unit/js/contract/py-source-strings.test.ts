// 门禁契约：多行 Python 源码常量必须住在 `.py` 文件里（3.4）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ALLOWED, check, findPythonBlocks } from '../../../../scripts/check-py-source-strings.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-py-strings-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

function seed(tree: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(tmp, 'case-'))
  for (const [rel, body] of Object.entries(tree)) {
    const file = path.join(root, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body, 'utf8')
  }
  return root
}

const PY_BLOCK = [
  'export const SRC = [',
  "  'import bpy',",
  "  'def probe():',",
  "  '    for area in bpy.context.screen.areas:',",
  '  \'        if area.type == "VIEW_3D":\',',
  "  '            return area',",
  "  '    return None',",
  "].join('\\n')",
  '',
].join('\n')

describe('findPythonBlocks', () => {
  it('counts a joined Python array and ignores a plain string table', () => {
    expect(findPythonBlocks(PY_BLOCK)).toEqual([{ line: 2, length: 6 }])
    const table = [
      'export const OPS = [',
      "  'a_b',",
      "  'c_d',",
      "  'e_f',",
      "  'g_h',",
      "  'i_j',",
      "  'k_l',",
      "].join('\\n')",
      '',
    ].join('\n')
    expect(findPythonBlocks(table)).toEqual([])
  })

  it('ignores short snippets', () => {
    const short = ['const s = [', "  'import bpy',", "].join('\\n')", ''].join('\n')
    expect(findPythonBlocks(short)).toEqual([])
  })
})

describe('check', () => {
  it('accepts the repository (every block is registered with a reason)', () => {
    const result = check()
    expect(result.failures).toEqual([])
    for (const rel of ALLOWED.keys()) expect(rel).toMatch(/^(runtime|src)\//)
  })

  it('fails an unregistered runtime file and names the line', () => {
    const root = seed({ 'runtime/core/new_probe.ts': PY_BLOCK })
    const result = check(root)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toContain('runtime/core/new_probe.ts:2')
    expect(result.failures[0]).toContain('blender/python/dsh_blender_runtime/')
  })

  it('lets a registered file through', () => {
    const root = seed({ 'runtime/core/kernel/bootstrap.ts': PY_BLOCK })
    expect(check(root).failures).toEqual([])
  })
})
