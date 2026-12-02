/**
 * Legacy add-on fixture.
 *
 * tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip is the negative fixture for
 * the 2.1.0 -> 2.1.1 migration. This test checks presence, non-empty payload and
 * the manifest version; the single-root layout is verified by build-extension,
 * not repeated here. It also compares the public-contract fixture with
 * capability.lock on their overlapping fields.
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { describe, expect, it } from 'vitest'

import { PKG_ROOT } from '../helpers/pkg'

interface PublicContract {
  tools: number
  toolNames: string[]
  toolActions: Record<string, string[]>
  families: number
  ops: number
  addon: string
  legacyAddon: string
  legacyAddonSha256: string
}

interface CapabilityLock {
  tools_count: number
  tools: string[]
  families_count: number
  ops_count: number
  families: Array<{ f: string; ops: number }>
}

const contractPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'public-contract.json')
const lockPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'capability.lock.json')
const zipPath = path.join(PKG_ROOT, 'tests', 'fixtures', 'addon', 'dsh_blender_bridge-2.1.0.zip')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as PublicContract
const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as CapabilityLock

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50

function zipEntry(buffer: Buffer, wanted: string): Buffer {
  let eocd = -1
  for (let index = buffer.length - 22; index >= 0; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD) {
      eocd = index
      break
    }
  }
  if (eocd < 0) throw new Error('zip: end of central directory not found')
  const entries = buffer.readUInt16LE(eocd + 10)
  let cursor = buffer.readUInt32LE(eocd + 16)
  for (let index = 0; index < entries; index += 1) {
    if (buffer.readUInt32LE(cursor) !== CENTRAL) throw new Error('zip: bad central directory')
    const method = buffer.readUInt16LE(cursor + 10)
    const compressed = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)
    if (name === wanted) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26)
      const localExtraLength = buffer.readUInt16LE(localOffset + 28)
      const start = localOffset + 30 + localNameLength + localExtraLength
      const data = buffer.subarray(start, start + compressed)
      return method === 0 ? Buffer.from(data) : inflateRawSync(data)
    }
    cursor += 46 + nameLength + extraLength + commentLength
  }
  throw new Error('zip: entry not found: ' + wanted)
}

describe('legacy addon fixture', () => {
  it('tracks a non-empty 2.1.0 extension zip', () => {
    const stat = statSync(zipPath)
    expect(stat.isFile(), zipPath + ' must be a file').toBe(true)
    expect(stat.size, zipPath + ' must be non-empty').toBeGreaterThan(0)

    const manifest = zipEntry(readFileSync(zipPath), 'dsh_blender_bridge/blender_manifest.toml')
    const text = manifest.toString('utf8')
    expect(/(^|\n)version = "2\.1\.0"(\n|$)/.test(text), zipPath + ' manifest version').toBe(true)
  })

  it('pins the legacy fixture and the current add-on identity', () => {
    expect(contract.addon, contractPath + '.addon').toBe('2.1.1')
    expect(contract.legacyAddon, contractPath + '.legacyAddon').toBe('2.1.0')
    const sha256 = createHash('sha256').update(readFileSync(zipPath)).digest('hex')
    expect(contract.legacyAddonSha256, contractPath + '.legacyAddonSha256').toBe(sha256)
  })

  it('matches capability.lock on every overlapping field', () => {
    expect(lock.tools_count, lockPath + '.tools_count vs ' + contractPath + '.tools').toBe(
      contract.tools,
    )
    expect(lock.tools, lockPath + '.tools vs ' + contractPath + '.toolNames').toEqual(
      contract.toolNames,
    )
    expect(
      Object.keys(contract.toolActions).sort(),
      contractPath + '.toolActions keys vs ' + lockPath + '.tools',
    ).toEqual([...lock.tools].sort())
    expect(lock.families_count, lockPath + '.families_count vs ' + contractPath + '.families').toBe(
      contract.families,
    )
    expect(lock.ops_count, lockPath + '.ops_count vs ' + contractPath + '.ops').toBe(contract.ops)
    const total = lock.families.reduce((sum, family) => sum + family.ops, 0)
    expect(total, lockPath + '.families[].ops sum vs ' + contractPath + '.ops').toBe(contract.ops)
  })
})
