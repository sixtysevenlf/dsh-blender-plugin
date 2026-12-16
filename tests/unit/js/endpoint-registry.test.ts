import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const tmpDirs: string[] = []

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-endpoint-registry-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

async function loadRegistry(): Promise<any | null> {
  try {
    return await import('../../../src/host/endpoint-registry.js')
  } catch {
    return null
  }
}

function fileName(hostId: string): string {
  return 'host-' + createHash('sha256').update(hostId, 'utf8').digest('hex').slice(0, 16) + '.json'
}

function record(hostId: string, overrides: Record<string, unknown> = {}) {
  const now = Date.now()
  return {
    schemaVersion: 1,
    hostId,
    profile: { label: 'web' },
    pid: process.pid,
    port: 29877,
    address: '127.0.0.1',
    startedAt: now - 1000,
    heartbeatAt: now,
    ...overrides,
  }
}

describe('shared endpoint registry', () => {
  it('derives the runtime directory from injected DSH_BLENDER_SHARED_HOME', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    expect(registry.endpointRegistryDir({ env })).toBe(path.join(shared, 'runtime'))
    expect(registry.endpointRegistryPath('host-a', { env })).toBe(
      path.join(shared, 'runtime', fileName('host-a')),
    )
  })

  it('writes the fixed schema atomically under the hashed host filename', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    const now = 1_700_000_000_000
    const written = registry.writeHostEndpoint(
      {
        hostId: 'host-a',
        profile: { label: 'web' },
        pid: process.pid,
        port: 29877,
        address: '127.0.0.1',
        startedAt: now - 500,
        heartbeatAt: now,
        gatewayId: 'gw-1',
      },
      { env, now: () => now },
    )
    expect(written).toEqual(
      record('host-a', {
        pid: process.pid,
        startedAt: now - 500,
        heartbeatAt: now,
        gatewayId: 'gw-1',
      }),
    )
    const file = path.join(shared, 'runtime', fileName('host-a'))
    expect(fs.existsSync(file)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(written)
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp'))).toEqual([])
    if (process.platform !== 'win32') {
      const mode = fs.statSync(file).mode & 0o777
      expect(mode & 0o600).toBe(0o600)
      expect(mode & 0o077).toBe(0)
    }
  })

  it('normalizes unsafe host ids into safe tokens without path traversal', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    const raw = '../CON host\u0000A'
    const normalized = registry.normalizeHostId(raw)
    expect(typeof normalized).toBe('string')
    expect(normalized).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)
    expect(normalized).not.toContain('..')
    expect(normalized).not.toContain('/')
    expect(normalized).not.toContain('\u0000')
    expect(registry.endpointFileName(normalized)).toBe(fileName(normalized))
    const written = registry.writeHostEndpoint(record(normalized), { env })
    expect(written.hostId).toBe(normalized)
    expect(fs.existsSync(path.join(shared, 'runtime', fileName(normalized)))).toBe(true)
    expect(fs.readdirSync(path.join(shared, 'runtime')).some((name) => name.includes('..'))).toBe(
      false,
    )
  })

  it('updates heartbeat and expires entries after the 20s TTL', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    const base = 1_700_000_000_000
    registry.writeHostEndpoint(
      {
        hostId: 'host-a',
        profile: { label: 'web' },
        pid: process.pid,
        port: 29877,
        address: '127.0.0.1',
        startedAt: base - 1000,
        heartbeatAt: base,
      },
      { env, now: () => base },
    )
    expect(registry.listActiveEndpoints({ env, now: () => base + 19_000 })).toHaveLength(1)
    expect(registry.listActiveEndpoints({ env, now: () => base + 20_001 })).toEqual([])
    expect(fs.existsSync(path.join(shared, 'runtime', fileName('host-a')))).toBe(false)

    registry.writeHostEndpoint(
      {
        hostId: 'host-a',
        profile: { label: 'web' },
        pid: process.pid,
        port: 29877,
        address: '127.0.0.1',
        startedAt: base - 1000,
        heartbeatAt: base,
      },
      { env, now: () => base },
    )
    const beat = registry.heartbeatHostEndpoint('host-a', { env, now: () => base + 15_000 })
    expect(beat?.heartbeatAt).toBe(base + 15_000)
    expect(beat?.startedAt).toBe(base - 1000)
    expect(registry.listActiveEndpoints({ env, now: () => base + 34_000 })).toHaveLength(1)
    expect(registry.listActiveEndpoints({ env, now: () => base + 35_001 })).toEqual([])
  })

  it('ignores and cleans corrupt, expired, non-regular and schema-invalid entries', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    const dir = path.join(shared, 'runtime')
    fs.mkdirSync(dir, { recursive: true })
    const now = 1_700_000_000_000
    const writeRaw = (name: string, value: unknown) =>
      fs.writeFileSync(
        path.join(dir, name),
        typeof value === 'string' ? value : JSON.stringify(value),
      )
    writeRaw(fileName('corrupt'), '{not json')
    writeRaw(fileName('expired'), record('expired', { heartbeatAt: now - 20_001 }))
    writeRaw(fileName('bad-port'), record('bad-port', { port: 0, heartbeatAt: now }))
    writeRaw(
      fileName('bad-address'),
      record('bad-address', { address: '0.0.0.0', heartbeatAt: now }),
    )
    writeRaw(fileName('extra'), { ...record('extra', { heartbeatAt: now }), unknown: true })
    writeRaw(
      fileName('oversize'),
      JSON.stringify({ ...record('oversize', { heartbeatAt: now }), padding: 'x'.repeat(5000) }),
    )
    writeRaw(fileName('nonregular'), record('nonregular', { heartbeatAt: now }))
    const nonregularPath = path.join(dir, fileName('nonregular'))
    fs.rmSync(nonregularPath)
    fs.mkdirSync(path.join(nonregularPath, 'child'), { recursive: true })

    const active = registry.listActiveEndpoints({ env, now: () => now })
    expect(active).toEqual([])
    for (const name of ['corrupt', 'expired', 'bad-port', 'bad-address', 'extra', 'oversize']) {
      expect(fs.existsSync(path.join(dir, fileName(name)))).toBe(false)
    }
    expect(fs.statSync(nonregularPath).isDirectory()).toBe(true)
  })

  it('hosts only write and remove their own entries', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    const now = 1_700_000_000_000
    const a = registry.writeHostEndpoint(
      { ...record('host-a', { heartbeatAt: now }), port: 29877 },
      { env, now: () => now },
    )
    const b = registry.writeHostEndpoint(
      { ...record('host-b', { heartbeatAt: now }), port: 29878 },
      { env, now: () => now },
    )
    expect(registry.readEndpointByHostId('host-a', { env, now: () => now })).toEqual(a)
    expect(registry.readEndpointByHostId('host-b', { env, now: () => now })).toEqual(b)
    expect(registry.removeHostEndpoint('host-b', { env })).toBe(true)
    expect(registry.readEndpointByHostId('host-a', { env, now: () => now })).toEqual(a)
    expect(registry.readEndpointByHostId('host-b', { env, now: () => now })).toBeNull()
    expect(registry.listActiveEndpoints({ env, now: () => now }).map((x: any) => x.hostId)).toEqual(
      ['host-a'],
    )
  })

  it('snapshots and restores endpoint records without leaving temp files', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    const now = 1_700_000_000_000
    const dir = path.join(shared, 'runtime')
    const file = path.join(dir, fileName('host-a'))

    expect(registry.snapshotHostEndpoint('host-a', { env })).toEqual({
      existed: false,
      bytes: null,
    })
    expect(registry.snapshotHostEndpoint('', { env })).toEqual({ existed: false, bytes: null })
    expect(registry.restoreHostEndpointSnapshot('', { existed: false, bytes: null }, { env })).toBe(
      true,
    )
    expect(
      registry.restoreHostEndpointSnapshot('', { existed: true, bytes: Buffer.from('x') }, { env }),
    ).toBe(false)

    registry.writeHostEndpoint(
      { ...record('host-a', { startedAt: now - 1000, heartbeatAt: now }) },
      { env, now: () => now },
    )
    const snap = registry.snapshotHostEndpoint('host-a', { env })
    expect(snap.existed).toBe(true)
    expect(snap.bytes).toBeInstanceOf(Buffer)
    fs.writeFileSync(file, 'changed')
    expect(registry.restoreHostEndpointSnapshot('host-a', snap, { env })).toBe(true)
    expect(fs.readFileSync(file)).toEqual(snap.bytes)
    expect(fs.readdirSync(dir).filter((name) => name.includes('.restore'))).toEqual([])

    const empty = registry.snapshotHostEndpoint('host-b', { env })
    registry.writeHostEndpoint(
      { ...record('host-b', { startedAt: now - 1000, heartbeatAt: now }) },
      { env, now: () => now },
    )
    expect(registry.restoreHostEndpointSnapshot('host-b', empty, { env })).toBe(true)
    expect(fs.existsSync(path.join(dir, fileName('host-b')))).toBe(false)
    expect(
      registry.restoreHostEndpointSnapshot(
        'host-b',
        { existed: true, bytes: Buffer.from('raw-record\n') },
        { env },
      ),
    ).toBe(true)
    expect(fs.readFileSync(path.join(dir, fileName('host-b')), 'utf8')).toBe('raw-record\n')
    expect(
      registry.restoreHostEndpointSnapshot('host-b', { existed: true, bytes: null }, { env }),
    ).toBe(true)
    expect(fs.existsSync(path.join(dir, fileName('host-b')))).toBe(false)

    const blocked = registry.endpointRegistryPath('host-c', { env })
    fs.mkdirSync(blocked, { recursive: true })
    expect(() => registry.snapshotHostEndpoint('host-c', { env })).toThrow()
  })

  it('rejects mismatched owners, wrong basenames and dead-owner records', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()
    const now = 1_700_000_000_000
    const dir = path.join(shared, 'runtime')
    fs.mkdirSync(dir, { recursive: true })

    fs.writeFileSync(
      path.join(dir, fileName('host-a')),
      JSON.stringify(record('host-b', { heartbeatAt: now })),
    )
    expect(registry.readEndpointByHostId('host-a', { env, now: () => now })).toBeNull()
    expect(fs.existsSync(path.join(dir, fileName('host-a')))).toBe(false)

    fs.writeFileSync(
      path.join(dir, fileName('host-dead')),
      JSON.stringify(record('host-dead', { pid: 2147483647, heartbeatAt: now })),
    )
    expect(registry.readEndpointByHostId('host-dead', { env, now: () => now })).toBeNull()
    expect(fs.existsSync(path.join(dir, fileName('host-dead')))).toBe(false)

    fs.writeFileSync(
      path.join(dir, fileName('host-b')),
      JSON.stringify(record('host-a', { heartbeatAt: now })),
    )
    expect(registry.listActiveEndpoints({ env, now: () => now })).toEqual([])
    expect(fs.existsSync(path.join(dir, fileName('host-b')))).toBe(false)
  })

  it('rejects invalid inputs and handles missing directories and restore failures', async () => {
    const shared = path.join(tmp(), 'shared')
    const env = { DSH_BLENDER_SHARED_HOME: shared } as NodeJS.ProcessEnv
    const registry = await loadRegistry()
    expect(registry).not.toBeNull()

    expect(() =>
      registry.writeHostEndpoint({ ...record('host-a'), schemaVersion: 2 }, { env }),
    ).toThrow(/invalid endpoint schemaVersion/)
    expect(() =>
      registry.writeHostEndpoint({ ...record('host-a'), hostId: '   ' }, { env }),
    ).toThrow(/invalid endpoint hostId/)
    expect(() => registry.writeHostEndpoint(record('host-a', { port: 0 }), { env })).toThrow(
      /invalid endpoint record/,
    )
    expect(registry.listActiveEndpoints({ sharedHome: path.join(tmp(), 'missing') })).toEqual([])
    expect(registry.removeHostEndpoint('missing-host', { env })).toBe(false)

    const blocker = path.join(tmp(), 'blocker')
    fs.writeFileSync(blocker, 'x')
    expect(
      registry.restoreHostEndpointSnapshot(
        'host-a',
        { existed: true, bytes: Buffer.from('x') },
        { sharedHome: blocker },
      ),
    ).toBe(false)
  })
})
