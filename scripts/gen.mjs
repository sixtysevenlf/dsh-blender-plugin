#!/usr/bin/env node
// @ts-check
/**
 * scripts/gen.mjs — the single generation entry for every contract projection.
 *
 * Sources live in contracts/source/; each generator only renders (pure: source
 * JSON -> file contents) and this script owns reading arguments, writing files
 * and the --check comparison. Generated files stay next to their consumers and
 * carry the source path and source-sha256 in their provenance header.
 *
 * Order (fixed): protocol -> availability -> dispatch -> catalog -> routes ->
 * op-policy -> tools -> errors -> python-registry -> boot -> vision -> tripo -> counts. Later steps append their
 * generator here; no other entry may write a generated file.
 *
 * Usage:
 *   node scripts/gen.mjs            # write every generated file
 *   node scripts/gen.mjs --check    # compare without writing (exit 1 on drift)
 *   node scripts/gen.mjs --list     # print the generated file list
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { render as renderProtocol } from './gen-gateway-schema.mjs'
import { render as renderAvailability } from './gen-availability.mjs'
import { render as renderDispatch } from './gen-routes.mjs'
import { render as renderCatalog } from './gen/catalog.mjs'
import { render as renderHttpRoutes } from './gen/http-routes.mjs'
import { render as renderOpPolicy } from './gen/op-policy.mjs'
import { render as renderTools, errorCodes } from './gen/tools.mjs'
import { render as renderErrors } from './gen/errors.mjs'
import { render as renderPythonRegistry, ADDRESSES, addressDrift } from './gen/python-registry.mjs'
import { render as renderBoot } from './gen/boot.mjs'
import { render as renderCommands } from './gen/commands.mjs'
import { render as renderVision } from './gen/vision.mjs'
import { render as renderTripo } from './gen/tripo.mjs'
import { render as renderCounts } from './gen-counts.mjs'
import { renderDocs } from './gen-docs.mjs'
import { loadModeling, parseModeling } from './gen/modeling.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(HERE, '..')

/** Every file owned by the generator, in generation order. */
export const GENERATED = [
  'runtime/transport/gateway-schema.generated.ts',
  'blender/addon/dsh_blender_bridge/gateway_schema.py',
  'blender/addon/dsh_blender_bridge/generated/settings_schema.py',
  'shared/protocol/availability.generated.ts',
  'blender/addon/dsh_blender_bridge/availability_schema.py',
  'runtime/core/dispatcher/routes.generated.ts',
  'runtime/catalog/data.generated.ts',
  'runtime/http/routes.generated.ts',
  'shared/protocol/op-policy.generated.ts',
  'shared/protocol/tool-surface.generated.ts',
  'shared/protocol/failure-codes.generated.ts',
  'contracts/derived/addresses.json',
  'shared/protocol/addresses.generated.ts',
  'contracts/derived/ops.json',
  'blender/python/dsh_blender_runtime/generated/registry.py',
  'shared/protocol/boot.generated.ts',
  'blender/addon/dsh_blender_bridge/generated/commands.py',
  'runtime/catalog/commands.generated.ts',
  'runtime/vision/protocol.generated.ts',
  'runtime/vision/worker/protocol_generated.py',
  'runtime/tripo/capabilities.generated.ts',
  'contracts/derived/counts.json',
  'tests/fixtures/public-contract.json',
]

const STEPS = [
  { id: 'protocol', render: renderProtocol },
  { id: 'availability', render: renderAvailability },
  { id: 'dispatch', render: renderDispatch },
  { id: 'python-registry', render: renderPythonRegistry, modeling: true },
  { id: 'routes', render: renderHttpRoutes },
  { id: 'op-policy', render: renderOpPolicy, modeling: true },
  { id: 'tools', render: renderTools, modeling: true },
  { id: 'errors', render: renderErrors },
  { id: 'catalog', render: renderCatalog, modeling: true },
  { id: 'boot', render: renderBoot },
  { id: 'commands', render: renderCommands },
  { id: 'vision', render: renderVision },
  { id: 'tripo', render: renderTripo },
  { id: 'counts', render: renderCounts, modeling: true },
]

const fail = (message) => {
  console.error('gen: ' + message)
  process.exit(1)
}

async function renderAll(root, modeling) {
  const files = []
  const seen = new Set()
  for (const step of STEPS) {
    let rendered
    try {
      rendered = step.modeling ? await step.render(root, modeling) : await step.render(root)
    } catch (error) {
      throw new Error(step.id + ': ' + (error instanceof Error ? error.message : String(error)), {
        cause: error,
      })
    }
    for (const entry of rendered.files) {
      if (seen.has(entry.file)) throw new Error('duplicate generated path: ' + entry.file)
      if (!GENERATED.includes(entry.file))
        throw new Error('generated path is not registered in GENERATED: ' + entry.file)
      seen.add(entry.file)
      files.push({ ...entry, step: step.id })
    }
  }
  const missing = GENERATED.filter((file) => !seen.has(file))
  if (missing.length) throw new Error('registered but never generated: ' + missing.join(', '))
  return files
}

/** Pure render with explicit modeling source text: same chain as generate(), no writes. */
export async function renderContracts(root = DEFAULT_ROOT, modelingSourceText) {
  return renderAll(root, parseModeling(modelingSourceText, new Set(errorCodes(root))))
}

/**
 * Render every projection and optionally compare it with the worktree.
 * Returns { ok, files, stale, written } where files is [{ file, content, step }].
 */
export async function generate(root = DEFAULT_ROOT, { check = false } = {}) {
  const files = await renderAll(root, loadModeling(root, new Set(errorCodes(root))))
  const stale = []
  const written = []
  const docs = renderDocs(root)
  for (const entry of files) {
    const target = path.join(root, entry.file)
    if (check) {
      let actual
      try {
        actual = fs.readFileSync(target, 'utf8')
      } catch {
        stale.push({ file: entry.file, reason: 'missing' })
        continue
      }
      if (actual !== entry.content) stale.push({ file: entry.file, reason: 'stale' })
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, entry.content, 'utf8')
      written.push(entry.file)
    }
  }
  for (const entry of docs) {
    const target = path.join(root, entry.file)
    if (check) {
      let actual
      try {
        actual = fs.readFileSync(target, 'utf8')
      } catch {
        stale.push({ file: entry.file, reason: 'missing' })
        continue
      }
      if (actual !== entry.content) stale.push({ file: entry.file, reason: 'stale' })
    } else {
      fs.writeFileSync(target, entry.content, 'utf8')
      written.push(entry.file)
    }
  }
  return { ok: stale.length === 0, files, stale, written }
}

async function main() {
  const args = process.argv.slice(2)
  let check = false
  let root = DEFAULT_ROOT
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--check') check = true
    else if (arg === '--list') {
      for (const file of GENERATED) console.log(file)
      return
    } else if (arg === '--root') {
      const value = args[index + 1]
      if (!value) fail('--root needs a directory')
      root = path.resolve(value)
      index += 1
    } else fail('unknown argument ' + arg)
  }
  try {
    const result = await generate(root, { check })
    if (check) {
      if (!result.ok) {
        for (const entry of result.stale)
          console.error('gen: ' + entry.file + ' is ' + entry.reason)
        const rendered = result.files.find((entry) => entry.file === ADDRESSES)
        if (rendered) {
          try {
            const actual = JSON.parse(fs.readFileSync(path.join(root, ADDRESSES), 'utf8'))
            const drift = addressDrift(actual, JSON.parse(rendered.content))
            for (const address of drift.removed)
              console.error('gen: address removed from ' + ADDRESSES + ': ' + address)
            for (const address of drift.added)
              console.error('gen: address added to ' + ADDRESSES + ': ' + address)
          } catch {
            // A missing or unreadable document is already reported as stale.
          }
        }
        process.exit(1)
      }
      console.log('gen: OK (' + result.files.length + ' files)')
      return
    }
    for (const file of result.written) console.log('gen: wrote ' + file)
    console.log('gen: OK (' + result.files.length + ' files)')
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
