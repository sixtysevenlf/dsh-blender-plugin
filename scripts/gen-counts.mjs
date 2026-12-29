// @ts-check
/**
 * scripts/gen-counts.mjs — derive contracts/derived/counts.json and
 * tests/fixtures/public-contract.json from the contract sources.
 *
 * No hand-written counts: tools/families/ops come from contracts/source,
 * command counts from the generated command declaration, the
 * protocol/addon identity from protocol.json, and the legacy addon version plus
 * sha256 from the committed 2.1.0 fixture. scripts/gen.mjs owns writing and
 * --check, so two runs are byte-identical.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { loadModeling } from './gen/modeling.mjs'
import { errorCodes } from './gen/tools.mjs'

export const COUNTS_FILE = 'contracts/derived/counts.json'
export const FIXTURE_FILE = 'tests/fixtures/public-contract.json'
const SOURCE = 'contracts/source'
const REGISTRY = 'blender/addon/dsh_blender_bridge/protocol/commands.py'
const LEGACY_FIXTURE = 'tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip'

const fail = (message) => {
  throw new Error('gen-counts: ' + message)
}

const readText = (root, file) => {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8')
  } catch (error) {
    fail('cannot read ' + file + ': ' + (error instanceof Error ? error.message : String(error)))
  }
}

const readJson = (root, file) => {
  const raw = readText(root, file)
  try {
    return JSON.parse(raw)
  } catch (error) {
    fail(file + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
}

function readCommandCounts(root) {
  const text = readText(root, REGISTRY)
  const registered = text.match(/^REGISTERED_COMMAND_COUNT\s*=\s*(\d+)\s*$/m)
  const wire = text.match(/^WIRE_COMMAND_COUNT\s*=\s*(\d+)\s*$/m)
  if (!registered) fail(REGISTRY + ': REGISTERED_COMMAND_COUNT is missing')
  if (!wire) fail(REGISTRY + ': WIRE_COMMAND_COUNT is missing')
  return { registered: Number(registered[1]), wire: Number(wire[1]) }
}

function readLegacyAddon(root) {
  const name = path.basename(LEGACY_FIXTURE, '.zip')
  const version = name.replace(/^dsh_blender_bridge-/, '')
  if (!/^\d+\.\d+\.\d+$/.test(version))
    fail('legacy addon fixture name does not carry a version: ' + name)
  const bytes = fs.readFileSync(path.join(root, LEGACY_FIXTURE))
  return {
    version,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  }
}

function derive(root, modeling) {
  const tools = readJson(root, SOURCE + '/tools.json')
  const catalog = readJson(root, SOURCE + '/catalog.json')
  const routes = readJson(root, SOURCE + '/routes.json')
  const protocol = readJson(root, SOURCE + '/protocol.json')
  const commands = readCommandCounts(root)
  const legacy = readLegacyAddon(root)

  const families = catalog.families.length
  const ops = catalog.families.reduce((sum, family) => sum + (family.opOrder || []).length, 0)
  const counts = {
    version: 1,
    tools: tools.tools.length,
    families,
    ops,
    contractPaths: routes.contractPaths.length,
    routeDefs: routes.routes.length,
    commands: commands.registered,
    wireCommands: commands.wire,
    protocol: protocol.addon.protocol,
    addonVersion: protocol.addon.version,
    legacyAddonVersion: legacy.version,
    legacyAddonSha256: legacy.sha256,
    ...(modeling.actions.length ? { modeling: modeling.counts } : {}),
  }
  const fixture = {
    tools: counts.tools,
    toolNames: tools.tools.map((tool) => tool.name),
    toolActions: Object.fromEntries(tools.tools.map((tool) => [tool.name, [...tool.actions]])),
    routes: counts.contractPaths,
    routeDefs: counts.routeDefs,
    families: counts.families,
    ops: counts.ops,
    commands: counts.commands,
    wireCommands: counts.wireCommands,
    protocol: counts.protocol,
    addon: counts.addonVersion,
    legacyAddon: counts.legacyAddonVersion,
    legacyAddonSha256: counts.legacyAddonSha256,
  }
  return { counts, fixture }
}

export function render(root, modeling = loadModeling(root, new Set(errorCodes(root)))) {
  const { counts, fixture } = derive(root, modeling)
  return {
    files: [
      { file: COUNTS_FILE, content: JSON.stringify(counts, null, 2) + '\n' },
      { file: FIXTURE_FILE, content: JSON.stringify(fixture, null, 2) + '\n' },
    ],
    counts,
  }
}
