import { describe, expect, it } from 'vitest'
import { readText } from '../../helpers/docs'

type YamlScalar = string | number | boolean | null
type YamlValue = YamlScalar | YamlValue[] | { [key: string]: YamlValue }
type YamlMap = { [key: string]: YamlValue }

const PRESET_ROW_ID = 'preset-blender-all'
const PRESET_ID = 'blender-all'
const PRESET_NAME = 'Blender 综合（建模 + 动画）'
const PRESET_ORDER = 40

const EXPECTED_PLUGIN_IDS = [
  'persona',
  'tool-registry-ptc',
  'tool-bash',
  'tool-pwsh',
  'tool-jobs',
  'tool-fs',
  'tool-fs-search',
  'tool-web',
  'compaction',
]

const FORBIDDEN_PLUGIN_IDS = [
  'skill-filesystem',
  'tool-skill',
  'agent-instructions',
  'time-context',
  'planning',
  'plan-mode',
  'tool-todo',
  'tool-goal',
  'command-goal',
  'tool-ask-user',
  'present',
  'tool-document',
  'delegation',
  'tool-subagent-control',
  'tool-subagent',
  'tool-subagent-fork',
  'tool-subagent-codex',
  'tool-subagent-claude-code',
  'workflow-ptc',
  'tool-workflow',
  'tool-ralph',
  'tool-schedule',
  'tool-plugin-manager',
  'tool-plugin-market',
]

const FORBIDDEN_PLUGIN_NAMES = [
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-tool-skill',
  '@deepseek-ai/dsh-agent-instructions',
  '@deepseek-ai/dsh-time-context',
  '@deepseek-ai/dsh-plan-mode',
  '@deepseek-ai/dsh-tool-todo',
  '@deepseek-ai/dsh-tool-goal',
  '@deepseek-ai/dsh-command-goal',
  '@deepseek-ai/dsh-tool-ask-user',
  '@deepseek-ai/dsh-tool-present',
  '@deepseek-ai/dsh-tool-document',
  '@deepseek-ai/dsh-tool-subagent',
  '@deepseek-ai/dsh-tool-schedule',
]

/** Minimal YAML subset parser for cordis.patch.yml: mappings, sequences, block scalars, !!js. */
class PatchYamlParser {
  private readonly lines: string[]
  private index = 0

  constructor(source: string) {
    this.lines = source.replace(/\r\n/g, '\n').split('\n')
  }

  parse(): YamlValue {
    return this.parseBlock(0)
  }

  private indentOf(line: string): number {
    return line.length - line.trimStart().length
  }

  private isIgnorable(line: string): boolean {
    const trimmed = line.trim()
    return trimmed === '' || trimmed.startsWith('#')
  }

  private skipIgnorable(): void {
    while (this.index < this.lines.length && this.isIgnorable(this.lines[this.index])) {
      this.index += 1
    }
  }

  private parseBlock(minIndent: number): YamlValue {
    this.skipIgnorable()
    if (this.index >= this.lines.length) throw new Error('unexpected end of YAML')
    const line = this.lines[this.index]
    const indent = this.indentOf(line)
    if (indent < minIndent) throw new Error(`unexpected indentation at line ${this.index + 1}`)
    const content = line.slice(indent)
    if (content === '-' || content.startsWith('- ')) return this.parseSequence(indent)
    return this.parseMapping(indent)
  }

  private parseSequence(indent: number): YamlValue[] {
    const items: YamlValue[] = []
    for (;;) {
      this.skipIgnorable()
      if (this.index >= this.lines.length) break
      const line = this.lines[this.index]
      if (this.indentOf(line) !== indent) break
      const content = line.slice(indent)
      if (!(content === '-' || content.startsWith('- '))) break
      const rest = content === '-' ? '' : content.slice(2).trimStart()
      this.index += 1
      if (rest === '') {
        items.push(this.parseBlock(indent + 1))
      } else if (splitMappingEntry(rest)) {
        items.push(this.parseSequenceItemMapping(indent, rest))
      } else {
        items.push(parseScalar(rest))
      }
    }
    return items
  }

  private parseSequenceItemMapping(seqIndent: number, firstEntry: string): YamlMap {
    const map: YamlMap = {}
    const keyIndent = seqIndent + 2
    this.parseMappingEntryInto(map, firstEntry, keyIndent)
    const continuation = this.parseMapping(keyIndent)
    return { ...map, ...continuation }
  }

  private parseMapping(indent: number): YamlMap {
    const map: YamlMap = {}
    for (;;) {
      this.skipIgnorable()
      if (this.index >= this.lines.length) break
      const line = this.lines[this.index]
      if (this.indentOf(line) !== indent) break
      const content = line.slice(indent)
      if (content === '-' || content.startsWith('- ')) break
      if (!splitMappingEntry(content)) break
      this.index += 1
      this.parseMappingEntryInto(map, content, indent)
    }
    return map
  }

  private parseMappingEntryInto(map: YamlMap, entry: string, keyIndent: number): void {
    const split = splitMappingEntry(entry)
    if (!split) throw new Error(`invalid mapping entry at line ${this.index}`)
    const key = parseScalar(split[0].trim())
    if (typeof key !== 'string') throw new Error(`invalid mapping key at line ${this.index}`)
    map[key] = this.parseValueAfterColon(split[1].trim(), keyIndent)
  }

  private parseValueAfterColon(rest: string, keyIndent: number): YamlValue {
    const blockMatch = /^([|>])([+-]?)\s*(?:#.*)?$/.exec(rest)
    if (blockMatch) return this.parseBlockScalar(blockMatch[1], blockMatch[2], keyIndent)
    const value = stripInlineComment(rest).trim()
    if (value === '') {
      this.skipIgnorable()
      if (this.index >= this.lines.length) return null
      const nextIndent = this.indentOf(this.lines[this.index])
      if (nextIndent <= keyIndent) return null
      return this.parseBlock(nextIndent)
    }
    if (value.startsWith('!!js')) return value
    if (value === '{}') return {}
    return parseScalar(value)
  }

  private parseBlockScalar(style: string, chomp: string, keyIndent: number): string {
    if (style !== '|') throw new Error('folded block scalars are not supported in this parser')
    const collected: string[] = []
    let blockIndent: number | null = null
    while (this.index < this.lines.length) {
      const line = this.lines[this.index]
      if (line.trim() === '') {
        collected.push('')
        this.index += 1
        continue
      }
      const indent = this.indentOf(line)
      if (indent <= keyIndent) break
      if (blockIndent === null) blockIndent = indent
      if (indent < blockIndent) break
      collected.push(line.slice(blockIndent))
      this.index += 1
    }
    while (collected.length > 0 && collected[collected.length - 1] === '') collected.pop()
    const text = collected.join('\n')
    return chomp === '-' ? text : text + '\n'
  }
}

function parseYamlSubset(source: string): YamlValue {
  return new PatchYamlParser(source).parse()
}

function isMap(value: YamlValue | undefined): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asMap(value: YamlValue | undefined, label: string): YamlMap {
  if (!isMap(value)) throw new Error(`${label} must be a mapping`)
  return value
}

function asList(value: YamlValue | undefined, label: string): YamlValue[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be a list`)
  return value
}

function findMappingColon(entry: string): number {
  let quote: string | null = null
  for (let i = 0; i < entry.length; i += 1) {
    const ch = entry[i]
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && entry[i + 1] === "'") i += 1
        else quote = null
      } else if (ch === '\\' && quote === '"') {
        i += 1
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ':' && (i === entry.length - 1 || /\s/.test(entry[i + 1]))) return i
  }
  return -1
}

function splitMappingEntry(entry: string): [string, string] | null {
  const colon = findMappingColon(entry)
  if (colon < 0) return null
  return [entry.slice(0, colon), entry.slice(colon + 1)]
}

function stripInlineComment(value: string): string {
  let quote: string | null = null
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && value[i + 1] === "'") i += 1
        else quote = null
      } else if (ch === '\\' && quote === '"') {
        i += 1
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(value[i - 1]))) return value.slice(0, i)
  }
  return value
}

function parseScalar(raw: string): YamlScalar {
  const value = stripInlineComment(raw).trim()
  if (value === '') return null
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string
    } catch {
      return value.slice(1, -1)
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === '~') return null
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value)
  return value
}

function loadPatchEntries(): YamlMap[] {
  const patch = parseYamlSubset(readText('cordis.patch.yml'))
  if (!Array.isArray(patch)) throw new Error('cordis.patch.yml must be a top-level list')
  const inserted: YamlMap[] = []
  for (const entry of patch) {
    if (!isMap(entry)) continue
    const list = entry.insert
    if (!Array.isArray(list)) continue
    for (const row of list) {
      if (isMap(row)) inserted.push(row)
    }
  }
  return inserted
}

function requirePresetRow(): YamlMap {
  const row = loadPatchEntries().find((entry) => entry.id === PRESET_ROW_ID)
  expect(
    row,
    `blender-all preset row (${PRESET_ROW_ID} / @deepseek-ai/dsh-agent-preset) not found in cordis.patch.yml`,
  ).toBeDefined()
  if (!row) throw new Error('unreachable')
  return row
}

function presetConfig(): { config: YamlMap; plugins: YamlMap[] } {
  const row = requirePresetRow()
  expect(row.name).toBe('@deepseek-ai/dsh-agent-preset')
  const config = asMap(row.config as YamlValue | undefined, `${PRESET_ROW_ID}.config`)
  const plugins = asList(config.plugins, `${PRESET_ROW_ID}.config.plugins`).map((plugin, index) =>
    asMap(plugin, `${PRESET_ROW_ID}.config.plugins[${index}]`),
  )
  return { config, plugins }
}

function personaText(): { prefix: string; suffix: string; text: string } {
  const { plugins } = presetConfig()
  const persona = plugins.find((plugin) => plugin.id === 'persona')
  const config = asMap(persona?.config, 'persona.config')
  const { prefix, suffix } = config
  expect(typeof prefix, 'persona.prefix must be a string').toBe('string')
  expect(typeof suffix, 'persona.suffix must be a string').toBe('string')
  if (typeof prefix !== 'string' || typeof suffix !== 'string') throw new Error('unreachable')
  return { prefix, suffix, text: `${prefix}\n${suffix}` }
}

function estimateTokensConservative(text: string): number {
  let ascii = 0
  let nonAscii = 0
  for (const char of text) {
    if ((char.codePointAt(0) ?? 0) < 128) ascii += 1
    else nonAscii += 1
  }
  return nonAscii + Math.ceil(ascii / 3)
}

function collectKeys(value: YamlValue, keys: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys)
  } else if (isMap(value)) {
    for (const [key, child] of Object.entries(value)) {
      keys.push(key)
      collectKeys(child, keys)
    }
  }
  return keys
}

describe('blender-all preset contract', () => {
  it('declares preset-blender-all with id, display name and order', () => {
    const { config } = presetConfig()
    expect(config.id).toBe(PRESET_ID)
    expect(config.name).toBe(PRESET_NAME)
    expect(config.order).toBe(PRESET_ORDER)
    expect(Array.isArray(config.plugins)).toBe(true)
  })

  it('keeps the existing plugin row alongside the preset', () => {
    const entries = loadPatchEntries()
    const existing = entries.find((entry) => entry.id === 'dsh-blender-plugin')
    expect(existing, 'dsh-blender-plugin row must remain in cordis.patch.yml').toBeDefined()
    expect(existing?.name).toBe('dsh-blender-plugin')
  })

  it('mounts only the agreed native plugins and configurations', () => {
    const { plugins } = presetConfig()
    const ids = plugins.map((plugin) => plugin.id)
    expect([...ids].sort()).toEqual([...EXPECTED_PLUGIN_IDS].sort())

    const byId = new Map(plugins.map((plugin) => [plugin.id as string, plugin]))
    expect(byId.get('persona')?.name).toBe('@deepseek-ai/dsh-persona')
    expect(byId.get('tool-registry-ptc')?.name).toBe('@deepseek-ai/dsh-tool-registry-ptc')
    expect(byId.get('tool-bash')?.name).toBe('@deepseek-ai/dsh-tool-bash')
    expect(byId.get('tool-pwsh')?.name).toBe('@deepseek-ai/dsh-tool-pwsh')
    expect(byId.get('tool-jobs')?.name).toBe('@deepseek-ai/dsh-tool-jobs')
    expect(byId.get('tool-fs')?.name).toBe('@deepseek-ai/dsh-tool-fs')
    expect(byId.get('tool-fs-search')?.name).toBe('@deepseek-ai/dsh-tool-fs-search')
    expect(byId.get('tool-web')?.name).toBe('@deepseek-ai/dsh-tool-web')
    expect(byId.get('compaction')?.name).toBe('cordis:group')

    const bashDisabled = String(byId.get('tool-bash')?.disabled ?? '')
    const pwshDisabled = String(byId.get('tool-pwsh')?.disabled ?? '')
    expect(bashDisabled).toMatch(/process\.platform\s*===\s*['"]win32['"]/)
    expect(pwshDisabled).toMatch(/process\.platform\s*!==\s*['"]win32['"]/)

    const fsConfig = asMap(byId.get('tool-fs')?.config, 'tool-fs.config')
    expect(fsConfig.applyPatch).toBe(false)
    const searchConfig = asMap(byId.get('tool-fs-search')?.config, 'tool-fs-search.config')
    expect(searchConfig.sampleOverCapGlobResults).toBe(false)
    const webConfig = asMap(byId.get('tool-web')?.config, 'tool-web.config')
    expect(webConfig.fetch).toBe(true)
  })

  it('mounts the compaction group with the agreed pruner thresholds', () => {
    const { plugins } = presetConfig()
    const compaction = plugins.find((plugin) => plugin.id === 'compaction')
    expect(compaction?.name).toBe('cordis:group')
    expect(compaction?.group).toBe(true)
    const children = asList(compaction?.config, 'compaction.config').map((child, index) =>
      asMap(child, `compaction.config[${index}]`),
    )
    expect(children.map((child) => child.id)).toEqual([
      'compaction-basic',
      'command-compact',
      'tool-result-pruner',
    ])
    expect(children[0].name).toBe('@deepseek-ai/dsh-compaction-basic')
    expect(children[1].name).toBe('@deepseek-ai/dsh-command-compact')
    expect(children[2].name).toBe('@deepseek-ai/dsh-compaction-tool-result-pruner')
    expect(asMap(children[2].config, 'tool-result-pruner.config')).toEqual({
      thresholdChars: 8192,
      headChars: 4096,
      tailChars: 1024,
    })
  })

  it('excludes other DSH built-in tool rows', () => {
    const { plugins } = presetConfig()
    const allIds: string[] = []
    const allNames: string[] = []
    const visit = (plugin: YamlMap): void => {
      if (typeof plugin.id === 'string') allIds.push(plugin.id)
      if (typeof plugin.name === 'string') allNames.push(plugin.name)
      const config = plugin.config
      if (!Array.isArray(config)) return
      for (const child of config) {
        if (isMap(child)) visit(child)
      }
    }
    for (const plugin of plugins) visit(plugin)

    for (const forbidden of FORBIDDEN_PLUGIN_IDS) {
      expect(allIds, `forbidden plugin id ${forbidden}`).not.toContain(forbidden)
    }
    expect(allIds.some((id) => id.startsWith('tool-subagent'))).toBe(false)
    for (const forbidden of FORBIDDEN_PLUGIN_NAMES) {
      expect(allNames, `forbidden plugin name ${forbidden}`).not.toContain(forbidden)
    }
  })

  it('does not declare global or third-party tool filters', () => {
    const row = requirePresetRow()
    const config = asMap(row.config, `${PRESET_ROW_ID}.config`)
    expect(config).not.toHaveProperty('tools')
    const offending = collectKeys(row).filter((key) =>
      /(allow|deny|restrict|whitelist|blacklist|filter)/i.test(key),
    )
    expect(offending).toEqual([])
  })
})

describe('blender-all persona prompt contract', () => {
  it('keeps persona prefix + suffix within the 16,000-token conservative budget', () => {
    const { prefix, suffix } = personaText()
    const estimate = estimateTokensConservative(prefix) + estimateTokensConservative(suffix)
    console.log(`[preset-contract] persona conservative token estimate: ${estimate}`)
    expect(estimate).toBeLessThanOrEqual(16_000)
  })

  it('is written in English without CJK characters', () => {
    const { text } = personaText()
    expect(text).not.toMatch(/[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/u)
  })

  it('covers modeling, animation and delivery topics with key identifiers', () => {
    const { text } = personaText()
    const normalized = text.toLowerCase()
    for (const marker of ['modeling', 'animation', 'delivery', 'blender_py', 'animation_report']) {
      expect(normalized, `persona prompt must mention ${marker}`).toContain(marker)
    }
  })

  it('does not require the skill tool to load blender-modeling', () => {
    const { text } = personaText()
    expect(text).not.toContain('blender-modeling')
    expect(text).not.toMatch(/\bskill\b/i)
  })

  it('does not inline skill pitfalls or deep-experience lists', () => {
    const { text } = personaText()
    expect(text).not.toMatch(/pitfall/i)
  })

  it('prioritizes DSH Blender plugin tools for Blender and 3D work', () => {
    const { text } = personaText()
    expect(text).toMatch(/DSH Blender plugin/i)
    for (const marker of [
      'blender_session',
      'blender_op',
      'blender_py',
      'blender_see',
      'blender_run',
      'blender_inspect',
    ]) {
      expect(text, `persona prompt must mention ${marker}`).toContain(marker)
    }
    expect(text).toContain('blender_run(kind="headless")')
    expect(text).toContain('3D')
    const lower = text.toLowerCase()
    expect(lower).toMatch(/prioritize|prioritizes|prefer|prefers/)
    expect(lower).toContain('shell')
    expect(lower).toContain('fallback')
  })

  it('only uses whitelisted template variables', () => {
    const { text } = personaText()
    const allowed = new Set(['provider', 'model'])
    const variables = [...text.matchAll(/\{\{([^{}]+)\}\}/g)].map((match) => match[1].trim())
    for (const variable of variables) {
      expect(allowed.has(variable), `unregistered persona template variable ${variable}`).toBe(true)
    }
    expect(text.replace(/\{\{[^{}]+\}\}/g, '')).not.toMatch(/\{\{|\}\}/)
  })
})
