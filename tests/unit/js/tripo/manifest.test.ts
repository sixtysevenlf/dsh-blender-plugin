import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  TRIPO_CAPABILITY_IDS,
  TRIPO_DOCS_AS_OF,
  TRIPO_MANIFEST,
  TRIPO_OPERATION_IDS,
  TRIPO_SOURCE_PATH,
  TRIPO_SOURCE_SHA256,
} from '../../../../runtime/tripo/capabilities.generated.js'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const TRIPO_DIR = path.join(ROOT, 'runtime/tripo')

function sourceSha256(text: string): string {
  return crypto
    .createHash('sha256')
    .update(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), 'utf8')
    .digest('hex')
}

function hasPolicyEdge(config: string, fromLiteral: string, toLiteral: string): boolean {
  let index = config.indexOf(fromLiteral)
  while (index !== -1) {
    const window = config.slice(index, index + 900)
    const after = window.indexOf('allow:')
    if (after !== -1 && window.slice(after).includes(toLiteral)) return true
    index = config.indexOf(fromLiteral, index + 1)
  }
  return false
}

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...tsFiles(full))
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
  }
  return out.sort()
}

describe('Tripo module boundaries and manifest provenance', () => {
  it('registers runtime/tripo and the necessary core/gateway/root edges without waivers', () => {
    const config = fs.readFileSync(path.join(ROOT, 'eslint.config.mjs'), 'utf8')
    expect(config).toContain("{ type: 'runtime-trio', pattern: 'runtime/tripo' }")
    // Existing layers may reach the new module (assembly / owner wiring).
    expect(
      hasPolicyEdge(
        config,
        "from: { element: { type: 'runtime-gateway' } }",
        "'runtime-trio'",
      ),
    ).toBe(true)
    expect(
      hasPolicyEdge(
        config,
        "from: { element: { type: 'runtime-core' } }",
        "'runtime-trio'",
      ),
    ).toBe(true)
    expect(
      hasPolicyEdge(
        config,
        "from: { file: { categories: 'runtime-root' } }",
        "'runtime-trio'",
      ),
    ).toBe(true)
    // runtime/tripo may import only its own files and registered runtime root modules.
    expect(
      hasPolicyEdge(
        config,
        "from: { element: { type: 'runtime-trio' } }",
        "{ categories: 'runtime-root' }",
      ),
    ).toBe(true)
    // No per-file waiver or ignore for the new directory.
    const globalIgnores = /globalIgnores\(\[([\s\S]*?)\]\)/.exec(config)?.[1] ?? ''
    expect(globalIgnores).not.toContain('runtime/tripo')
    const ignores = [...config.matchAll(/ignores:\s*\[([^\]]*)\]/g)]
    for (const match of ignores) expect(match[1]).not.toContain('runtime/tripo')
    expect(config).not.toContain('runtime/tripo/**')
  })

  it('keeps runtime/tripo imports inside allowed node/local/root boundaries', () => {
    const files = tsFiles(TRIPO_DIR)
    expect(files.length).toBeGreaterThan(0)
    const importPattern = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(importPattern)) {
        const specifier = match[1]!
        if (specifier.startsWith('node:')) continue
        if (specifier === '@napi-rs/keyring') continue
        expect(specifier.startsWith('.'), `${file} imports bare module ${specifier}`).toBe(true)
        const resolved = path.resolve(path.dirname(file), specifier)
        const inTripo = resolved === TRIPO_DIR || resolved.startsWith(TRIPO_DIR + path.sep)
        const isRootModule = path.dirname(resolved) === path.join(ROOT, 'runtime')
        expect(inTripo || isRootModule, `${file} imports outside runtime/tripo: ${specifier}`).toBe(
          true,
        )
        expect(specifier).not.toMatch(/\/lib\/|^\w+:|\/src\//)
      }
    }
  })

  it('keeps generated manifest provenance aligned with contracts/source/tripo.json', () => {
    expect(TRIPO_SOURCE_PATH).toBe('contracts/source/tripo.json')
    expect(TRIPO_DOCS_AS_OF).toBe('2026-12-23')
    expect(TRIPO_MANIFEST.schemaVersion).toBe(1)
    expect(TRIPO_MANIFEST.operations).toHaveLength(30)
    expect(TRIPO_MANIFEST.capabilities).toHaveLength(20)
    expect(TRIPO_CAPABILITY_IDS).toHaveLength(20)
    expect(TRIPO_OPERATION_IDS).toHaveLength(30)
    const source = fs.readFileSync(path.join(ROOT, TRIPO_SOURCE_PATH), 'utf8')
    expect(TRIPO_SOURCE_SHA256).toBe(sourceSha256(source))
    const generated = fs.readFileSync(
      path.join(TRIPO_DIR, 'capabilities.generated.ts'),
      'utf8',
    )
    expect(generated).toContain(`source-sha256: ${TRIPO_SOURCE_SHA256}`)
    expect(generated).toContain(`Source: ${TRIPO_SOURCE_PATH}`)
    // All capability ids are present in the generated id list in order.
    expect([...TRIPO_CAPABILITY_IDS]).toEqual(
      TRIPO_MANIFEST.capabilities.map((capability) => capability.id),
    )
  })
})
