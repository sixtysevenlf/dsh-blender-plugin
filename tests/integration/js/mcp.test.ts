import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { expect, it } from 'vitest'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'
import { pkgPath } from '../../helpers/pkg'

it('drives the native py request from a resident client and exits on EOF', async () => {
  const backend = await startFakeBackend()
  const child = spawn(process.execPath, [pkgPath('lib', 'cli', 'main.js'), 'mcp', '--no-start'], {
    windowsHide: true,
    env: {
      ...process.env,
      DSH_BLENDER_TEST_NO_SPAWN: '1',
      DSH_HOST_ID: 'test-mcp-host',
      DSH_BLENDER_GATEWAY_PORT: String(backend.port),
      DSH_BLENDER_CLI_AGENT: '',
      DSH_BLENDER_CLI_SESSION: '',
      DSH_BLENDER_HOLDER: 'cli-fixture',
    },
  })
  const exit = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function request(method: string, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const line = await lines.next()
    expect(line.done).toBe(false)
    const msg = JSON.parse(line.value!)
    expect(msg.id).toBe(id)
    return msg.result
  }
  try {
    const headers: unknown[] = []
    backend.setHandler('POST /act', (_body: unknown, req: { headers: unknown }) => {
      headers.push(req.headers)
      return { body: JSON.stringify({ ok: true, stdout: 'hello', ms: 1 }) }
    })
    await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'integration', version: '1' },
    })
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    expect((await request('tools/list')).tools).toHaveLength(6)
    const result = await request('tools/call', {
      name: 'blender_py',
      arguments: { code: 'print(1)' },
    })
    expect(result.isError).toBe(false)
    expect(result.content[0].text).toContain('hello')
    expect(backend.requests.find((r: { path: string }) => r.path === '/act')?.body).toEqual({
      holder: 'cli-fixture',
      code: 'print(1)',
      file: null,
      py: true,
      instanceId: 'inst-1',
      sessionId: 'sess-1',
      waitMs: 0,
      timeoutMs: 180000,
    })
    expect(headers[0]).toMatchObject({
      'x-dsh-host-id': 'test-mcp-host',
      'x-dsh-agent-id': 'mcp:integration',
      'x-dsh-session-id': expect.stringMatching(/^mcp-.+/),
      'x-dsh-agent-role': 'main',
    })
    backend.setHandler('GET /health', () => ({
      body: JSON.stringify({ ok: true, gateway: { hostId: 'foreign' } }),
    }))
    const foreign = await request('tools/call', { name: 'blender_py', arguments: { code: 'pass' } })
    expect(foreign.structuredContent.error.code).toBe('GATEWAY_IN_USE')
    expect(headers).toHaveLength(1)
    child.stdin.end()
    expect((await exit)[0]).toBe(0)
  } finally {
    child.kill()
    await backend.close()
  }
})

it('shuts down when the client closes its response pipe during a call', async () => {
  const child = spawn(process.execPath, [pkgPath('lib', 'cli', 'main.js'), 'mcp', '--no-start'], {
    windowsHide: true,
  })
  const exited = once(child, 'exit')
  try {
    child.stdout.destroy()
    child.stdin.write('{"jsonrpc":"2.0","method":"ping","id":1}\n')
    expect((await exited)[0]).toBe(0)
  } finally {
    child.kill()
  }
})
