import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { pkgPath } from '../../helpers/pkg.js'
import { startBackend } from '../../helpers/backend.js'
import {
  createGatewayLogger,
  createLegacyLoggerAdapter,
  gatewayLogPaths,
  writeGatewayEmergencySync,
} from '../../../runtime/core/observability/gateway-logger.js'

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-obs-http-'))
}

function readAllLogs(dir: string): string {
  if (!fs.existsSync(dir)) return ''
  return fs
    .readdirSync(dir)
    .map((name) => path.join(dir, name))
    .filter((p) => fs.statSync(p).isFile())
    .map((p) => fs.readFileSync(p, 'utf8'))
    .join('\n')
}

describe('Gateway local observability files and HTTP logs', () => {
  it('writes gateway events to logs/gateway and emergency only to gateway-emergency.log', async () => {
    const home = tempHome()
    const paths = gatewayLogPaths(home)
    expect(paths.gatewayDir).toBe(path.join(home, 'logs', 'gateway'))
    expect(paths.emergencyFile).toBe(path.join(home, 'logs', 'bootstrap', 'gateway-emergency.log'))
    const logger = createGatewayLogger({ home })
    await logger.whenReady(3000)
    logger.info('gateway_started', { port: 1234 })
    await logger.flush(3000)
    await logger.close(3000)
    const gatewayText = readAllLogs(paths.gatewayDir)
    expect(gatewayText).toContain('gateway_started')
    expect(gatewayText).toContain('"service":"gateway"')

    const broken = tempHome()
    fs.mkdirSync(path.join(broken, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(broken, 'logs', 'gateway'), 'not a directory')
    const brokenLogger = createGatewayLogger({ home: broken })
    brokenLogger.error('gateway_start_failed', { error: 'dir blocked' })
    await brokenLogger.close(1000)
    const emergency = gatewayLogPaths(broken).emergencyFile
    expect(fs.readFileSync(emergency, 'utf8')).toContain('gateway_start_failed')
    expect(fs.existsSync(path.join(broken, 'logs', 'bootstrap', 'gateway-bootstrap.log'))).toBe(
      false,
    )
    expect(fs.existsSync(path.join(broken, 'logs', 'bootstrap', 'host-emergency.log'))).toBe(false)
  })

  it('legacy logger adapter emits one bounded text line per event', () => {
    const lines: string[] = []
    const logger = createLegacyLoggerAdapter((line) => lines.push(line))
    logger.info('http_request_completed', {
      requestId: 'req-legacy',
      status: 200,
      outcome: 'success',
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('http_request_completed')
    expect(lines[0]).toContain('req-legacy')
    expect(lines[0].length).toBeLessThan(2048)
  })

  async function expectGracefulGatewayShutdown(message: unknown, requestId: string) {
    const backend = await startBackend()
    try {
      const res = await fetch(backend.base + '/missing', {
        headers: { 'x-request-id': requestId },
      })
      expect(res.status).toBe(404)
      expect(res.headers.get('x-request-id')).toBe(requestId)
      const body = await res.json()
      expect(body).toMatchObject({
        ok: false,
        code: 'not_found',
        evidence: { requestId },
      })
      const child = backend.child as typeof backend.child & {
        send?: (message: unknown) => boolean
      }
      expect(typeof child.send).toBe('function')
      // An ordinary IPC message must not consume the shutdown listener or close
      // the Gateway; current regression is `process.once('message')` swallowing
      // the first non-control message and ignoring the real shutdown that follows.
      expect(child.send?.({ type: 'keep_alive', value: 1 })).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(backend.child.exitCode).toBeNull()
      expect(child.send?.(message)).toBe(true)
      await Promise.race([
        new Promise((resolve) => backend.child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ])
      // Windows child.kill('SIGTERM') force-terminates without invoking JS signal
      // handlers, so graceful logging shutdown must be driven over the IPC control
      // channel, exit cleanly, and flush before logs are inspected.
      expect(backend.child.exitCode).toBe(0)
      const logs = readAllLogs(gatewayLogPaths(backend.home).gatewayDir)
      expect(logs).toContain('gateway_started')
      expect(logs).toContain('gateway_listening')
      expect(logs).toContain('http_request_completed')
      expect(logs).toContain(requestId)
      expect(logs).not.toContain('gateway_shutdown_timeout')
      const lines = logs
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      for (const line of lines) expect(() => JSON.parse(line)).not.toThrow()
    } finally {
      await backend.stop()
    }
  }

  it('real Gateway process flushes http_request_completed on stop', async () => {
    await expectGracefulGatewayShutdown({ type: 'shutdown' }, 'req-proc-1')
  })

  it('accepts the compatible bare shutdown string without closing on ordinary messages', async () => {
    await expectGracefulGatewayShutdown('shutdown', 'req-proc-string')
  })

  it('early port conflict writes sync gateway emergency without touching other bootstrap files', async () => {
    const port = 49311
    const blocker = await new Promise<net.Server>((resolve, reject) => {
      const s = net.createServer()
      s.once('error', reject)
      s.listen(port, '127.0.0.1', () => resolve(s))
    })
    const home = tempHome()
    let output = ''
    const child = spawn(
      process.execPath,
      [pkgPath('lib', 'runtime', 'gateway.js'), '--port', String(port)],
      {
        cwd: pkgPath(),
        env: { ...process.env, DSH_BLENDER_HOME: home, DSH_BLENDER_GATEWAY_PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    child.stdout.on('data', (chunk) => (output += chunk.toString()))
    child.stderr.on('data', (chunk) => (output += chunk.toString()))
    const exitCode = await new Promise<number | null>((resolve) => child.on('exit', resolve))
    blocker.close()
    expect(exitCode).toBe(1)
    expect(output).toContain('port_conflict')
    const paths = gatewayLogPaths(home)
    const emergency = readAllLogs(path.dirname(paths.emergencyFile))
    expect(emergency).toContain('port_conflict')
    expect(fs.existsSync(path.join(home, 'logs', 'bootstrap', 'gateway-bootstrap.log'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'logs', 'bootstrap', 'host-emergency.log'))).toBe(false)
    writeGatewayEmergencySync(home, 'synthetic_record')
    expect(fs.readFileSync(paths.emergencyFile, 'utf8')).toContain('synthetic_record')
  })
})
