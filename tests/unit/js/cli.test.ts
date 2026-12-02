import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseToolArgs, toolHelp, resolveTool } from '../../../src/cli/arguments'
import { attachmentService, cliTools } from '../../../src/cli/host'
import { runCli } from '../../../src/cli/command'
import { toolOutput, renderOutput, toolExitCode } from '../../../src/cli/output'

const tools = cliTools(1)
const py = resolveTool(tools, 'py')
const see = resolveTool(tools, 'see')
const op = resolveTool(tools, 'op')

describe('command-line arguments from the registered definition', () => {
  it('resolves names and describes every declared flag', () => {
    expect(resolveTool(tools, 'blender_py')).toBe(py)
    expect(() => resolveTool(tools, 'typo')).toThrow('typo')
    const help = toolHelp(py)
    expect(help).toContain(py.description)
    for (const key of Object.keys(py.parameters.properties ?? {}))
      expect(help).toContain('--' + key)
  })
  it('coerces scalar, union and JSON parameters, including negative numbers', async () => {
    expect(
      await parseToolArgs(see, ['--camera=false', '--seconds', '0.5', '--ortho', '--area=-2']),
    ).toMatchObject({ camera: false, seconds: 0.5, ortho: true, area: -2 })
    expect(await parseToolArgs(see, ['--camera', 'Cam A', '--no-full'])).toEqual({
      camera: 'Cam A',
      full: false,
    })
    expect(await parseToolArgs(op, ['--args', '{"a":[0]}', '--groups', 'false'])).toEqual({
      args: { a: [0] },
      groups: false,
    })
  })
  it.each([
    ['--area=1.2'],
    ['--area=0x10'],
    ['--seconds=1foo'],
    ['--seconds=1e500'],
    ['--ortho=on'],
    ['--bad'],
    ['--area'],
    ['--no-full=true'],
  ])('rejects %s', async (...args) => {
    await expect(parseToolArgs(see, args)).rejects.toThrow()
  })
  it('validates input after flags override it, independent of order', async () => {
    const read = async () => '{"see":42,"code":"hello"}'
    expect(await parseToolArgs(py, ['--no-see', '--input', '-'], read)).toEqual({
      see: false,
      code: 'hello',
    })
    for (const raw of ['null', '[]', '{', '{"bad":1}', '{"max_size":"6"}'])
      await expect(parseToolArgs(py, ['--input=-'], async () => raw)).rejects.toThrow()
    await expect(parseToolArgs(resolveTool(tools, 'session'), [])).rejects.toThrow(
      'invalid arguments',
    )
    await expect(parseToolArgs(op, ['--args={'])).rejects.toThrow()
  })
})

it('writes independent PNG refs and renders only returned images', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-png-'))
  try {
    const service = attachmentService(dir)
    const data = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jO7sAAAAASUVORK5CYII=',
      'base64',
    )
    const input = { name: 'shot.png', mediaType: 'image/png', data }
    const ref = await service.saveImage(input)
    const other = await service.saveImage(input)
    expect(ref.attachmentId).not.toBe(other.attachmentId)
    expect(ref).toMatchObject({ width: 1, height: 1, bytes: data.length })
    expect(readFileSync(ref.attachmentId)).toEqual(data)
    const result = { text: 'frame', image: ref }
    const output = toolOutput(py.name, result)
    expect(renderOutput(output, false)).toBe('frame\nIMAGE ' + ref.attachmentId)
    expect(JSON.parse(renderOutput(output, true))).toEqual({
      tool: py.name,
      ok: true,
      text: 'frame',
      images: [ref.attachmentId],
      error: null,
      result,
    })
    expect(
      toolOutput(py.name, {
        text: 'bad',
        envelope: {
          error: { code: 'py_error', message: 'bad', next_action: 'retry' },
          fix: 'retry',
        },
      }),
    ).toMatchObject({ ok: false, error: { code: 'py_error', fix: 'retry' } })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('maps the tool envelope and parser failures to exit codes', async () => {
  expect(toolExitCode(toolOutput(py.name, { text: 'ok' }))).toBe(0)
  for (const [code, status] of [
    ['py_error', 1],
    ['gateway_unreachable', 3],
    ['backend_unreachable', 3],
    ['GATEWAY_IN_USE', 3],
  ] as const) {
    expect(
      toolExitCode(toolOutput(py.name, { text: 'failure', envelope: { error: { code } } })),
    ).toBe(status)
  }
  const invalid = await runCli(['session', '--json'])
  const native = resolveTool(tools, 'session')
  await expect(native.execute({}, {} as never)).rejects.toThrow(JSON.parse(invalid.stdout).text)
  expect(invalid.exitCode).toBe(2)
  expect(invalid.stderr).toBe('')
})

it('serves both help forms and version offline', async () => {
  const direct = await runCli(['help', 'py'])
  expect(await runCli(['blender_py', '--help'])).toEqual(direct)
  const listing = await runCli(['help'])
  for (const name of tools.keys()) expect(listing.stdout).toContain(name)
  const version = await runCli(['--version'])
  expect(py.description).toContain('[v' + version.stdout.trim() + ']')
  expect((await runCli(['bad', '--json'])).exitCode).toBe(2)
})
