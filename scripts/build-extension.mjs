#!/usr/bin/env node
/**
 * Build the Blender extension package blender/addon/dsh_blender_bridge.zip.
 *
 * The zip has a single package root (dsh_blender_bridge/) containing
 * blender_manifest.toml, the license/notice files and every .py module, so
 * Blender installs it as one extension. Entries are stored (no compression) and use a fixed
 * DOS timestamp so identical trees produce identical bytes. No __pycache__ /
 * .pyc files are included.
 *
 * Usage:
 *   node scripts/build-extension.mjs [--check]
 *
 * --check only verifies the existing zip manifest and embedded versions.
 */

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXTENSION_DIR = join(ROOT, 'blender', 'addon')
const PACKAGE_DIR = join(EXTENSION_DIR, 'dsh_blender_bridge')
const ZIP_PATH = join(EXTENSION_DIR, 'dsh_blender_bridge.zip')
const PACKAGE_ROOT = 'dsh_blender_bridge'
const CHECK_ONLY = process.argv.includes('--check')
// The manifest ships inside the extension package; the license files are declared
// at the extension folder root and copied into the package root by the build.
const ROOT_EXTRAS = [
  { name: 'LICENSE', path: join(EXTENSION_DIR, 'LICENSE') },
  { name: 'NOTICE', path: join(EXTENSION_DIR, 'NOTICE') },
]

function fail(message) {
  console.error('build-extension: ' + message)
  process.exit(1)
}

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      if (name === '__pycache__') continue
      out.push(...walk(path))
    } else if (stat.isFile() && name.endsWith('.py')) {
      out.push(path)
    }
  }
  return out
}

function zipName(path) {
  return PACKAGE_ROOT + '/' + relative(PACKAGE_DIR, path).split(sep).join('/')
}

function manifestPath() {
  return join(PACKAGE_DIR, 'blender_manifest.toml')
}

function readVersions() {
  const init = readFileSync(join(PACKAGE_DIR, '__init__.py'), 'utf8')
  const manifest = readFileSync(join(PACKAGE_DIR, 'blender_manifest.toml'), 'utf8')
  const schema = readFileSync(join(PACKAGE_DIR, 'gateway_schema.py'), 'utf8')
  const config = JSON.parse(
    readFileSync(join(ROOT, 'contracts', 'source', 'protocol.json'), 'utf8'),
  )
  const manifestVersion = manifest.match(/^version\s*=\s*"([^"]+)"/m)
  const manifestId = manifest.match(/^id\s*=\s*"([^"]+)"/m)
  const manifestSchema = manifest.match(/^schema_version\s*=\s*"([^"]+)"/m)
  const manifestType = manifest.match(/^type\s*=\s*"([^"]+)"/m)
  const blenderMin = manifest.match(/^blender_version_min\s*=\s*"([^"]+)"/m)
  const manifestLicense = manifest.match(/^license\s*=\s*\[([^\]]+)\]/m)
  // bl_info is optional: the extension manifest is the install metadata now.
  // Keep the check while a release still carries the legacy registration path.
  const blInfoVersion = init.match(/["']version["']\s*:\s*\((\d+),\s*(\d+),\s*(\d+)\)/)
  const addonVersion = schema.match(/^ADDON_VERSION\s*=\s*"([^"]+)"/m)
  const protocolVersion = schema.match(/^ADDON_PROTOCOL_VERSION\s*=\s*(\d+)/m)
  if (!manifestVersion || !manifestId || !manifestSchema || !addonVersion || !protocolVersion) {
    fail('could not read manifest/gateway_schema versions from the package')
  }
  if (manifestId[1] !== 'dsh_blender_bridge' || manifestSchema[1] !== '1.0.0') {
    fail('blender_manifest id/schema_version is not dsh_blender_bridge/1.0.0')
  }
  if (!manifestType || manifestType[1] !== 'add-on') {
    fail('blender_manifest type must be "add-on"')
  }
  if (!blenderMin || !/^\d+\.\d+\.\d+$/.test(blenderMin[1])) {
    fail('blender_manifest blender_version_min must be a dotted version')
  }
  if (!manifestLicense || !manifestLicense[1].includes('SPDX:')) {
    fail('blender_manifest license must contain an SPDX identifier')
  }
  const schemaVersion = addonVersion[1].split('.').map(Number)
  const manifestParts = manifestVersion[1].split('.').map(Number)
  const expectedVersion = String(config.addon.version).split('.').map(Number)
  const blInfoParts = blInfoVersion
    ? [Number(blInfoVersion[1]), Number(blInfoVersion[2]), Number(blInfoVersion[3])]
    : null
  const result = {
    bl_info_version: blInfoParts,
    manifest_version: manifestParts,
    manifest_type: manifestType[1],
    blender_version_min: blenderMin[1],
    addon_version: schemaVersion,
    protocol_version: Number(protocolVersion[1]),
  }
  if (blInfoParts && JSON.stringify(blInfoParts) !== JSON.stringify(schemaVersion)) {
    fail('bl_info.version and gateway_schema.ADDON_VERSION disagree')
  }
  if (JSON.stringify(manifestParts) !== JSON.stringify(schemaVersion)) {
    fail('blender_manifest.version and gateway_schema.ADDON_VERSION disagree')
  }
  if (JSON.stringify(schemaVersion) !== JSON.stringify(expectedVersion)) {
    fail('gateway_schema.ADDON_VERSION and contracts/source/protocol.json addon.version disagree')
  }
  if (result.protocol_version !== config.addon.protocol || result.protocol_version !== 13) {
    fail(
      'gateway_schema protocol ' +
        result.protocol_version +
        ' must equal contracts/source/protocol.json (' +
        config.addon.protocol +
        ') and the 13 wire protocol',
    )
  }
  return result
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function buildZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0
  const dosTime = 0
  const dosDate = 33 // 1980-01-01

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = entry.data
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, name, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(dosTime, 12)
    central.writeUInt16LE(dosDate, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, name)

    offset += local.length + name.length + data.length
  }

  const centralBuffer = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralBuffer, end])
}

function readZipManifest(buffer) {
  if (buffer.readUInt32LE(0) !== 0x04034b50) fail('zip has no local file header')
  let offset = 0
  const names = []
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const flags = buffer.readUInt16LE(offset + 6)
    const size = buffer.readUInt32LE(offset + 18)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8')
    names.push({ name, size, flags })
    offset += 30 + nameLength + extraLength + size
  }
  return names
}

function collectEntries() {
  const files = walk(PACKAGE_DIR)
  if (files.length === 0) fail('package contains no Python files')
  const sources = [
    ...files.map((path) => ({ name: zipName(path), path })),
    { name: PACKAGE_ROOT + '/blender_manifest.toml', path: manifestPath() },
    ...ROOT_EXTRAS.map((extra) => ({ name: PACKAGE_ROOT + '/' + extra.name, path: extra.path })),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const required of [
    PACKAGE_ROOT + '/__init__.py',
    PACKAGE_ROOT + '/blender_manifest.toml',
    PACKAGE_ROOT + '/LICENSE',
    PACKAGE_ROOT + '/NOTICE',
  ]) {
    if (!sources.some((source) => source.name === required))
      fail('package root ' + required + ' is missing')
  }
  // Normalize line endings so the committed zip is reproducible across checkouts
  // (Git may materialize the Python sources with CRLF on Windows).
  return sources.map((source) => ({
    name: source.name,
    data: Buffer.from(readFileSync(source.path, 'utf8').replace(/\r\n/g, '\n'), 'utf8'),
  }))
}

/** Build the zip that the current extension sources must produce (exported for tests). */
export function buildExpectedZip() {
  return buildZip(collectEntries())
}

function main() {
  if (!existsSync(join(PACKAGE_DIR, '__init__.py'))) fail('package __init__.py is missing')
  if (!existsSync(join(PACKAGE_DIR, 'blender_manifest.toml')))
    fail('blender_manifest.toml is missing')
  const versions = readVersions()
  if (CHECK_ONLY) {
    if (!existsSync(ZIP_PATH)) fail('zip does not exist')
    const buffer = readFileSync(ZIP_PATH)
    const entries = readZipManifest(buffer)
    if (!entries.some((entry) => entry.name === PACKAGE_ROOT + '/__init__.py')) {
      fail('zip does not contain the package __init__.py at its root')
    }
    if (!entries.some((entry) => entry.name === PACKAGE_ROOT + '/blender_manifest.toml')) {
      fail('zip does not contain blender_manifest.toml at its root')
    }
    for (const extra of ['LICENSE', 'NOTICE']) {
      if (!entries.some((entry) => entry.name === PACKAGE_ROOT + '/' + extra)) {
        fail('zip does not contain ' + extra + ' at its root')
      }
    }
    for (const entry of entries) {
      if (!entry.name.startsWith(PACKAGE_ROOT + '/'))
        fail('zip entry outside package root: ' + entry.name)
      if (entry.name.includes('__pycache__') || entry.name.endsWith('.pyc')) {
        fail('zip contains a generated cache file: ' + entry.name)
      }
    }
    const names = entries.map((entry) => entry.name)
    if (JSON.stringify(names) !== JSON.stringify([...names].sort())) {
      fail('zip entries are not in deterministic sorted order')
    }
    const actualSha256 = createHash('sha256').update(buffer).digest('hex')
    const expected = buildExpectedZip()
    if (!buffer.equals(expected)) {
      fail(
        'zip is stale: rebuild with `npm run build:extension` (committed sha256 ' +
          actualSha256 +
          ', current sources produce ' +
          createHash('sha256').update(expected).digest('hex') +
          ')',
      )
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          check: true,
          kind: 'blender-extension',
          extension: relative(ROOT, ZIP_PATH).split(sep).join('/'),
          package_root: PACKAGE_ROOT,
          entries: entries.length,
          versions,
          sha256: actualSha256,
        },
        null,
        2,
      ),
    )
    return
  }

  const entries = collectEntries()
  const zip = buildZip(entries)
  writeFileSync(ZIP_PATH, zip)

  const sha256 = createHash('sha256').update(zip).digest('hex')
  console.log(
    JSON.stringify(
      {
        ok: true,
        kind: 'blender-extension',
        extension: relative(ROOT, ZIP_PATH).split(sep).join('/'),
        package_root: PACKAGE_ROOT,
        entries: entries.length,
        bytes: zip.length,
        sha256,
        versions,
      },
      null,
      2,
    ),
  )
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
