import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { closedPort, startFakeBackend, TINY_PNG } from '../../helpers/fake-backend.mjs'
import { pkgPath } from '../../helpers/pkg'

let backend: Awaited<ReturnType<typeof startFakeBackend>>
let dir: string
beforeEach(async () => {
  backend = await startFakeBackend()
  dir = mkdtempSync(path.join(os.tmpdir(), 'cli-process-'))
})
afterEach(async () => {
  await backend.close()
  rmSync(dir, { recursive: true, force: true })
})

function cli(args: string[], port = backend.port, stdin = '') {
  return new Promise<{ code: number; stdout: string }>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [pkgPath('lib', 'cli', 'main.js'), ...args],
      {
        timeout: 10000,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          DSH_BLENDER_GATEWAY_PORT: String(port),
          DSH_BLENDER_TEST_NO_SPAWN: '1',
          DSH_BLENDER_CLI_OUT: dir,
          DSH_BLENDER_CLI_AGENT: 'tester',
          DSH_BLENDER_HOLDER: 'cli-fixture',
          DSH_BLENDER_CLI_SESSION: 'test-session',
        },
      },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') reject(new Error(stderr || error.message))
        else resolve({ code: Number(error?.code ?? 0), stdout })
      },
    )
    child.stdin?.end(stdin)
  })
}

it('uses the DSH act request with CLI identity and emits the captured PNG', async () => {
  const headers: Record<string, unknown>[] = []
  backend.setHandler('POST /act', (_body: unknown, req: { headers: Record<string, unknown> }) => {
    headers.push(req.headers)
    return { body: JSON.stringify({ ok: true, stdout: 'ok', ms: 1 }) }
  })
  const file = path.join(dir, 'args.json')
  writeFileSync(file, JSON.stringify({ code: 'overridden', see: true }))
  const override = path.join(dir, 'override')
  const run = await cli(['py', '--code', 'print(1)', '--input', file, '--out-dir', override])
  expect(run.code).toBe(0)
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
    'x-dsh-agent-id': 'cli:tester',
    'x-dsh-session-id': 'test-session',
    'x-dsh-agent-role': 'main',
  })
  const image = run.stdout.trim().split('\nIMAGE ')[1]
  expect(path.dirname(image)).toBe(override)
  expect(readFileSync(image)).toEqual(TINY_PNG)
})

it('returns tool, usage and gateway errors with distinct status codes', async () => {
  const tool = await cli(['inspect', '--command', 'execute_code', '--json'])
  expect(tool.code).toBe(1)
  expect(JSON.parse(tool.stdout)).toMatchObject({
    tool: 'blender_inspect',
    ok: false,
    error: { code: 'wrong_tool' },
  })
  const port = await closedPort()
  const invalid = await cli(['py', '--json', '--input', '-'], port, '{"see":4}')
  expect(invalid.code).toBe(2)
  expect(JSON.parse(invalid.stdout).text).toContain('invalid arguments')
  expect((await cli(['inspect', '--no-start'], port)).code).toBe(3)
  backend.setHandler('GET /health', () => ({
    body: JSON.stringify({ ok: true, gateway: { hostId: 'foreign', pid: 400 } }),
  }))
  for (const args of [['inspect'], ['gateway', 'stop']]) {
    const result = await cli([...args, '--json'])
    expect(result.code).toBe(3)
    expect(JSON.parse(result.stdout).error.code).toBe('GATEWAY_IN_USE')
  }
})
