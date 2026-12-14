import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { buildGatewayApp } from '../../../runtime/gateway/build.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { ensureHomeLayout } from '../../../runtime/home.js'
import type { App } from '../../../runtime/app.js'
import {
  gatewayStatePath,
  readGatewayOwner,
  writeGatewayOwner,
} from '../../../runtime/gateway/owner.js'
import { useIsolatedHome } from '../../helpers/isolated-home'

useIsolatedHome('dsh-gateway-lifecycle-')

const apps: App[] = []

function make(port = 0): App {
  const app = buildGatewayApp({
    runtime: createRuntimeEnv(),
    port,
    host: '127.0.0.1',
    homeLayout: ensureHomeLayout(),
  })
  apps.push(app)
  return app
}

afterEach(async () => {
  for (const app of apps.splice(0)) {
    try {
      app.stop()
    } catch (e) {
      /* ignore */
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 20))
})

describe('Gateway single-host lifecycle', () => {
  it('exposes the single owner through /health', async () => {
    const app = make()
    const started = await app.start()
    expect(started.ok).toBe(true)
    const health = (await (
      await fetch('http://127.0.0.1:' + String(app.port) + '/health')
    ).json()) as any
    expect(health.ok).toBe(true)
    expect(health.gateway).toMatchObject({
      port: app.port,
      pid: process.pid,
      gatewayId: app.owner?.gatewayId,
      hostId: app.owner?.hostId,
    })
    expect(health.gateway.endpoint).toBe('ws://127.0.0.1:' + String(app.port) + '/addon')
  })

  it('writes the owner file on start and removes it on stop', async () => {
    const app = make()
    const started = await app.start()
    expect(started.ok).toBe(true)
    const port = app.port
    expect(port).toBeGreaterThan(0)
    const owner = readGatewayOwner(port)
    expect(owner).toMatchObject({
      pid: process.pid,
      port,
      endpoint: 'ws://127.0.0.1:' + port + '/addon',
    })
    expect(owner?.hostId).toBeTruthy()
    expect(owner?.gatewayId).toBeTruthy()

    app.stop()
    expect(readGatewayOwner(port)).toBeNull()
  })

  it('closes an open connection when the app stops', async () => {
    const app = make()
    const started = await app.start()
    expect(started.ok).toBe(true)
    const socket = net.connect({ host: '127.0.0.1', port: app.port })
    await once(socket, 'connect')
    const closed = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1000)
      socket.once('close', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    await app.stop()
    await expect(closed).resolves.toBe(true)
  })

  it('lets a reloaded host stop the old Gateway and take the port again', async () => {
    const first = make()
    const started = await first.start()
    expect(started.ok).toBe(true)
    const port = first.port
    const oldId = first.owner?.gatewayId
    first.stop()
    expect(readGatewayOwner(port)).toBeNull()

    const second = make(port)
    const restarted = await second.start()
    expect(restarted.ok).toBe(true)
    expect(second.port).toBe(port)
    expect(second.owner?.gatewayId).not.toBe(oldId)
    const health = (await (
      await fetch('http://127.0.0.1:' + String(port) + '/health')
    ).json()) as any
    expect(health.gateway.gatewayId).toBe(second.owner?.gatewayId)
  })

  it('fails closed with GATEWAY_IN_USE for another host within 3s', async () => {
    const first = make()
    const started = await first.start()
    expect(started.ok).toBe(true)
    const port = first.port
    const owner = readGatewayOwner(port)
    expect(owner).not.toBeNull()
    writeGatewayOwner({ ...(owner as NonNullable<typeof owner>), hostId: 'another-dsh-host' })

    const second = make(port)
    const startedAt = Date.now()
    const result = await second.start()
    expect(Date.now() - startedAt).toBeLessThan(3000)
    expect(result.ok).toBe(false)
    expect(result.error).toMatchObject({
      stage: 'config',
      code: 'GATEWAY_IN_USE',
      port,
      evidence: { owner: { hostId: 'another-dsh-host' } },
    })
    // The failed attempt must not replace the original owner's identity.
    expect(readGatewayOwner(port)?.hostId).toBe('another-dsh-host')
  })

  it('ignores an owner file left behind by a dead Gateway', async () => {
    const first = make()
    const started = await first.start()
    expect(started.ok).toBe(true)
    const port = first.port
    first.stop()
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise<void>((resolve) => child.once('exit', () => resolve()))
    const alive = readGatewayOwner(port)
    expect(alive).toBeNull()
    fs.writeFileSync(
      gatewayStatePath(port),
      JSON.stringify({ gatewayId: 'gw-dead', hostId: 'gone-host', pid: child.pid, port }),
      'utf8',
    )
    // The crashed Gateway's file must not turn a plain port conflict into GATEWAY_IN_USE.
    expect(readGatewayOwner(port)).toBeNull()
    fs.rmSync(gatewayStatePath(port), { force: true })
  })

  it('reports port_conflict with the occupying pid/process when no owner file exists', async () => {
    const first = make()
    const started = await first.start()
    expect(started.ok).toBe(true)
    const port = first.port
    first.stop()
    // Re-listen without the owner file to emulate an unrelated process holding the port.
    const holder = make()
    holder.port = port
    await new Promise<void>((resolve, reject) => {
      holder.server.once('error', reject)
      holder.server.listen(port, '127.0.0.1', () => resolve())
    })

    const second = make(port)
    const startedAt = Date.now()
    const result = await second.start()
    expect(Date.now() - startedAt).toBeLessThan(3000)
    expect(result.ok).toBe(false)
    expect(result.error).toMatchObject({ stage: 'config', code: 'port_conflict', port })
    const evidence = result.error?.evidence as
      { probe?: { pid?: number | null; process?: string | null } } | undefined
    expect(evidence?.probe).toBeTruthy()
    expect(
      evidence?.probe?.pid === undefined || evidence.probe.pid === null || evidence.probe.pid > 0,
    ).toBe(true)
    holder.close()
  })
})
