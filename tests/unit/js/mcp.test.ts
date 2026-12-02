import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { cliTools } from '../../../src/cli/host'
import { createSession } from '../../../src/cli/mcp-session'
import { parseToolArgs } from '../../../src/cli/arguments'

const tools = cliTools(1)
const py = tools.get('blender_py')!
const ready = async () => {}
const init = (protocolVersion: string) => ({
  protocolVersion,
  clientInfo: { name: 'unit', version: '1' },
  capabilities: {},
})
function wire(
  session: ReturnType<typeof createSession>,
  method: string,
  params = {},
  id: number | undefined = 1,
) {
  return session.handle(JSON.stringify({ jsonrpc: '2.0', method, params, id }))
}
function fixture(
  execute = vi.fn(py.execute),
  images: 'inline' | 'path' = 'inline',
  timeoutMs = 3000,
) {
  const def = {
    ...py,
    execute,
    timeoutMs,
    isConcurrencySafe: (args: unknown) => (args as { see?: boolean }).see === true,
  }
  return createSession({ tools: new Map([[py.name, def]]), ready, images })
}
const call = (session: ReturnType<typeof createSession>, args: object, id = 2) =>
  wire(session, 'tools/call', { name: py.name, arguments: args }, id)

it('negotiates supported versions, advertises the registered schemas and answers protocol errors', async () => {
  for (const version of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', 'future']) {
    const s = createSession({ tools, ready, images: 'inline' })
    expect(await wire(s, 'initialize', init(version))).toMatchObject({
      result: {
        protocolVersion: version === 'future' ? '2026-07-28' : version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'dsh-blender' },
      },
    })
    expect(await wire(s, 'tools/list')).toEqual({
      id: 1,
      jsonrpc: '2.0',
      result: {
        tools: [...tools.values()].map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: { ...t.parameters, additionalProperties: false },
        })),
      },
    })
    expect(await wire(s, 'ping')).toHaveProperty('result')
    expect(await wire(s, 'bad')).toMatchObject({ error: { code: -32601 } })
    expect(await wire(s, 'tools/call', { name: 'py' })).toMatchObject({ error: { code: -32602 } })
    expect(await wire(s, 'tools/call', { name: py.name, arguments: [] })).toMatchObject({
      error: { code: -32602 },
    })
    expect(await s.handle('{')).toMatchObject({ id: null, error: { code: -32700 } })
    expect(await s.handle('[]')).toMatchObject({ id: null, error: { code: -32600 } })
  }
})
it('keeps SDK diagnostics and tool error envelopes in tool results', async () => {
  const execute = vi.fn().mockResolvedValue({
    text: 'bad',
    envelope: { error: { code: 'py_error', message: 'bad' }, fix: 'retry' },
  })
  const s = fixture(execute)
  await wire(s, 'initialize', init('2025-06-18'))
  const error = await parseToolArgs(py, ['--input', '-'], async () => '{"unknown":1}').catch(
    (e) => e.message,
  )
  expect(await call(s, { unknown: 1 })).toMatchObject({
    result: {
      isError: true,
      content: [{ type: 'text', text: error }],
      structuredContent: { tool: py.name, error: { code: 'INVALID_ARGS' }, result: null },
    },
  })
  expect(execute).not.toHaveBeenCalled()
  expect(await call(s, { code: 'ok' })).toMatchObject({
    result: {
      isError: true,
      content: [{ type: 'text', text: 'bad' }],
      structuredContent: { error: { code: 'py_error', fix: 'retry' } },
    },
  })
})
it('returns image paths and optional inline bytes without duplicating base64', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-unit-'))
  const file = path.join(dir, 'frame.png')
  try {
    await writeFile(file, Buffer.from('png'))
    const raw = { text: 'frame', image: { attachmentId: file } }
    for (const images of ['path', 'inline'] as const) {
      const s = fixture(vi.fn().mockResolvedValue(raw), images)
      await wire(s, 'initialize', init('2025-06-18'))
      const content: object[] = [{ type: 'text', text: 'frame\nIMAGE ' + file }]
      if (images === 'inline') content.push({ type: 'image', mimeType: 'image/png', data: 'cG5n' })
      expect(await call(s, {})).toMatchObject({
        result: {
          isError: false,
          content,
          structuredContent: { ok: true, text: 'frame', images: [file], result: raw },
        },
      })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('overlaps safe calls, keeps FIFO exclusive barriers and suppresses cancelled replies', async () => {
  const signals: AbortSignal[] = []
  const done: (() => void)[] = []
  const execute = vi.fn().mockImplementation(async (_args, exec) => {
    signals.push(exec.signal)
    await new Promise<void>((resolve) => done.push(resolve))
    return { text: 'ok' }
  })
  const s = fixture(execute)
  await wire(s, 'initialize', init('2025-06-18'))
  const calls = [
    call(s, { see: true }, 1),
    call(s, { see: true }, 2),
    call(s, {}, 3),
    call(s, {}, 4),
    call(s, { see: true }, 5),
  ]
  await vi.waitFor(() => expect(done).toHaveLength(2))
  const cancel = (requestId: number) =>
    s.handle(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } }),
    )
  expect(await cancel(4)).toBeUndefined()
  await cancel(1)
  expect(signals[0].aborted).toBe(true)
  expect(await wire(s, 'ping', {}, 20)).toHaveProperty('result')
  done[1]()
  await calls[1]
  expect(done).toHaveLength(2)
  done[0]()
  expect(await calls[0]).toBeUndefined()
  await vi.waitFor(() => expect(done).toHaveLength(3))
  done[2]()
  await calls[2]
  await vi.waitFor(() => expect(done).toHaveLength(4))
  done[3]()
  await Promise.all(calls)
  expect(await calls[3]).toBeUndefined()
})
it('aborts on the definition timeout, and on EOF', async () => {
  const execute = vi.fn().mockImplementation(async (_args, exec) => {
    await new Promise((resolve) => exec.signal.addEventListener('abort', resolve, { once: true }))
    return { text: 'stopped' }
  })
  vi.useFakeTimers()
  try {
    const s = fixture(execute, 'path', 80)
    await wire(s, 'initialize', init('2025-06-18'))
    const first = call(s, {})
    await vi.advanceTimersByTimeAsync(80)
    expect(await first).toMatchObject({
      result: { isError: true, structuredContent: { error: { code: 'TOOL_TIMEOUT' } } },
    })
    const pending = call(s, {})
    await vi.advanceTimersByTimeAsync(0)
    expect(execute).toHaveBeenCalledTimes(2)
    s.close()
    expect(await pending).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('serves modern discovery and tool calls with per-request client metadata', async () => {
  const execute = vi.fn(py.execute).mockResolvedValue({ text: 'ok' } as never)
  const s = fixture(execute)
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': { name: 'modern', version: '1' },
  }
  expect(await wire(s, 'server/discover')).toMatchObject({ error: { code: -32602 } })
  expect(await wire(s, 'server/discover', { _meta })).toMatchObject({
    result: {
      supportedVersions: expect.arrayContaining(['2026-07-28']),
      resultType: 'complete',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'dsh-blender' } },
    },
  })
  expect(await wire(s, 'tools/list', { _meta })).toHaveProperty('result.tools')
  expect(await wire(s, 'tools/call', { name: py.name, _meta })).toMatchObject({
    result: { resultType: 'complete', isError: false },
  })
  expect((execute.mock.calls[0][1].agent as { id: string }).id).toBe(
    'mcp:' + (process.env.DSH_BLENDER_CLI_AGENT || 'modern'),
  )
  expect(
    await wire(s, 'tools/list', {
      _meta: { ..._meta, 'io.modelcontextprotocol/protocolVersion': 'future' },
    }),
  ).toMatchObject({ error: { code: -32022 } })
})
