#!/usr/bin/env node
// @ts-check
/**
 * scripts/gen-docs.mjs — render the three count/version marker blocks in docs.
 *
 * The markers are hand-placed and owned here; the generator never creates or
 * guesses an anchor. Each file must contain exactly one model -> addon ->
 * version sequence, contiguous and in that order, or rendering fails with the
 * file path and the offending marker.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/** Files that carry the three markers, with their language template. */
export const DOC_FILES = [
  { file: 'README.md', lang: 'en' },
  { file: 'docs/zh/README.md', lang: 'zh' },
  { file: 'docs/architecture.md', lang: 'en' },
  { file: 'AGENTS.md', lang: 'en' },
  { file: 'llms.txt', lang: 'zh' },
]

const TEMPLATES = {
  en: {
    model: (c) => `${c.tools} tools · ${c.families} families · ${c.ops} ops`,
    addon: (c) => `${c.commands} commands · ${c.wireCommands} wire · protocol ${c.protocol}`,
    version: (c, v) => `plugin ${v} · addon ${c.addonVersion}`,
  },
  zh: {
    model: (c) => `${c.tools} 个工具 · ${c.families} families · ${c.ops} ops`,
    addon: (c) => `${c.commands} 个命令 · ${c.wireCommands} 条 wire · protocol ${c.protocol}`,
    version: (c, v) => `插件 ${v} · addon ${c.addonVersion}`,
  },
}

const SEQUENCE =
  /<!-- dsh:counts:model:start -->\n.*?\n<!-- dsh:counts:model:end -->\n<!-- dsh:counts:addon:start -->\n.*?\n<!-- dsh:counts:addon:end -->\n<!-- dsh:counts:version:start -->\n.*?\n<!-- dsh:counts:version:end -->/s

function loadSources(root) {
  const counts = JSON.parse(
    fs.readFileSync(path.join(root, 'contracts/derived/counts.json'), 'utf8'),
  )
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  return { counts, version: pkg.version }
}

function renderBlock(name, text) {
  return `<!-- dsh:counts:${name}:start -->\n${text}\n<!-- dsh:counts:${name}:end -->`
}

function renderFile(rel, lang, counts, version, root) {
  const target = path.join(root, rel)
  const source = fs.readFileSync(target, 'utf8')
  for (const name of ['model', 'addon', 'version']) {
    const starts = source.match(new RegExp(`<!-- dsh:counts:${name}:start -->`, 'g')) || []
    const ends = source.match(new RegExp(`<!-- dsh:counts:${name}:end -->`, 'g')) || []
    if (starts.length !== 1 || ends.length !== 1) {
      throw new Error(
        `${rel}: marker ${name} must appear exactly once (start ${starts.length}, end ${ends.length})`,
      )
    }
  }
  const matches = [...source.matchAll(new RegExp(SEQUENCE.source, 'gs'))]
  if (matches.length !== 1) {
    throw new Error(`${rel}: model/addon/version markers must be one contiguous, ordered sequence`)
  }
  const t = TEMPLATES[lang]
  const block = [
    renderBlock('model', t.model(counts)),
    renderBlock('addon', t.addon(counts)),
    renderBlock('version', t.version(counts, version)),
  ].join('\n')
  return source.replace(SEQUENCE, block)
}

export function renderDocs(root = ROOT) {
  const { counts, version } = loadSources(root)
  return DOC_FILES.map(({ file, lang }) => ({
    file,
    content: renderFile(file, lang, counts, version, root),
  }))
}

function main() {
  const check = process.argv.includes('--check')
  let stale = 0
  for (const { file, content } of renderDocs()) {
    const target = path.join(ROOT, file)
    if (check) {
      const actual = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
      if (actual !== content) {
        console.error('gen-docs: ' + file + ' is stale')
        stale += 1
      }
    } else {
      fs.writeFileSync(target, content, 'utf8')
      console.log('gen-docs: wrote ' + file)
    }
  }
  if (check) {
    if (stale) process.exit(1)
    console.log('gen-docs: OK')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
