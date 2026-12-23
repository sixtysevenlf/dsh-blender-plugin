import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  TRIPO_CAPABILITY_IDS,
  TRIPO_DOCS_AS_OF,
  TRIPO_MANIFEST,
  TRIPO_OPERATION_IDS,
  TRIPO_SOURCE_SHA256,
} from '../../../../runtime/tripo/capabilities.generated.js'
import { validateConfig } from '../../../../scripts/gen/tripo.mjs'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const sourceConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'contracts/source/tripo.json'), 'utf8'),
) as Record<string, any>
const oracle = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/fixtures/tripo/official-oracle.json'), 'utf8'),
) as {
  docsAsOf: string
  baseUrl: string
  operations: Array<Record<string, any>>
}

function projection(op: Record<string, any>) {
  return {
    id: op.id,
    category: op.category,
    group: op.group,
    method: op.method,
    path: op.path,
    entry: op.entry,
    taskCapability: op.taskCapability,
    retryClass: op.retryClass,
    sourceUrls: [...op.sourceUrls].sort(),
  }
}

function mutated(mutate: (config: Record<string, any>) => void): Record<string, any> {
  const clone = JSON.parse(JSON.stringify(sourceConfig))
  mutate(clone)
  return clone
}

describe('Tripo manifest core', () => {
  it('pins the official documentation snapshot and source hash', () => {
    expect(TRIPO_DOCS_AS_OF).toBe('2026-12-23')
    expect(oracle.docsAsOf).toBe(TRIPO_DOCS_AS_OF)
    expect(TRIPO_MANIFEST.baseUrl).toBe(oracle.baseUrl)
    expect(TRIPO_SOURCE_SHA256).toMatch(/^[0-9a-f]{64}$/)
    expect(TRIPO_OPERATION_IDS).toHaveLength(30)
    expect(new Set(TRIPO_OPERATION_IDS).size).toBe(30)
    expect(TRIPO_CAPABILITY_IDS).toHaveLength(20)
    expect(new Set(TRIPO_CAPABILITY_IDS).size).toBe(20)
  })

  it('matches the independently handwritten 30-entry official oracle', () => {
    const manifest = TRIPO_MANIFEST.operations.map((op) => projection(op))
    const expected = oracle.operations.map((op) => projection(op))
    expect(manifest).toEqual(expected)
  })

  it('groups the full index as 20 async / 4 sessions / 2 queries / 2 uploads / 2 account', () => {
    const counts: Record<string, number> = {}
    for (const op of oracle.operations) {
      counts[op.category] = (counts[op.category] || 0) + 1
    }
    expect(counts).toEqual({
      'async-task': 20,
      'mask-session': 4,
      'task-query': 2,
      'file-upload': 2,
      account: 2,
    })
    const tasks = oracle.operations.filter((op) => op.taskCapability !== null)
    expect(tasks).toHaveLength(20)
    expect(new Set(tasks.map((op) => op.taskCapability)).size).toBe(20)
    expect(tasks.every((op) => op.entry === 'submit' && op.method === 'POST')).toBe(true)
    const nonTasks = oracle.operations.filter((op) => op.taskCapability === null)
    expect(nonTasks.some((op) => op.entry === 'submit')).toBe(false)
    expect(
      oracle.operations.some((op) => String(op.path).includes('print-autofix')),
    ).toBe(true)
  })

  it('sources every operation from the declared snapshot and excludes Console/CLI-only APIs', () => {
    const known = new Set(TRIPO_MANIFEST.sources.map((source) => source.url))
    for (const op of TRIPO_MANIFEST.operations) {
      expect(op.sourceUrls.length).toBeGreaterThan(0)
      for (const url of op.sourceUrls) expect(known.has(url)).toBe(true)
    }
    const paths = TRIPO_MANIFEST.operations.map((op) => op.path)
    for (const forbidden of ['/webhook', '/sso', '/recharge', '/login', '/device']) {
      expect(paths.some((entry) => entry.toLowerCase().includes(forbidden))).toBe(false)
    }
  })

  it('rejects malformed manifest declarations before generation', () => {
    expect(() => validateConfig(sourceConfig)).not.toThrow()
    expect(() =>
      validateConfig(
        mutated((config) => {
          config.operations[1].id = config.operations[0].id
        }),
      ),
    ).toThrow(/duplicates/)
    expect(() =>
      validateConfig(
        mutated((config) => {
          config.operations[0].sourceUrls.push('https://example.com/no-such-source')
        }),
      ),
    ).toThrow(/unknown source/)
    expect(() =>
      validateConfig(
        mutated((config) => {
          config.operations[0].method = 'PUT'
        }),
      ),
    ).toThrow(/method/)
    expect(() =>
      validateConfig(
        mutated((config) => {
          config.operations[0].path = 'generation/text-to-model'
        }),
      ),
    ).toThrow(/start with \//)
    expect(() =>
      validateConfig(
        mutated((config) => {
          config.operations[0].path = '/generation/../text-to-model'
        }),
      ),
    ).toThrow(/\.\./)
    expect(() =>
      validateConfig(
        mutated((config) => {
          config.operations[0].sourceUrls = []
        }),
      ),
    ).toThrow(/sourceUrls/)
    expect(() =>
      validateConfig(
        mutated((config) => {
          config.operations.pop()
        }),
      ),
    ).toThrow(/category account must have 2 operations/)
  })
})
