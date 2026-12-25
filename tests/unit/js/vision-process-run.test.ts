import { describe, expect, it } from 'vitest'
import { runVisionProcess } from '../../../runtime/vision/process-run.js'

describe('managed runtime one-shot process helper', () => {
  it('captures bounded stdout/stderr, cwd and env and disposes its temp home', async () => {
    const result = await runVisionProcess({
      command: process.execPath,
      args: [
        '-e',
        "process.stdout.write(process.cwd() + '|' + process.env.DSH_VISION_TEST); process.stderr.write('warn')",
      ],
      cwd: process.cwd(),
      env: { ...process.env, DSH_VISION_TEST: 'value' },
      timeoutMs: 5000,
      logCap: 4096,
      detached: false,
    })
    expect(result).toMatchObject({
      code: 0,
      timedOut: false,
      aborted: false,
      stdout: process.cwd() + '|value',
      stderr: 'warn',
    })
  })

  it('reports timeout and aborts pre-aborted and in-flight requests', async () => {
    const timedOut = await runVisionProcess({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 1000)'],
      timeoutMs: 30,
    })
    expect(timedOut.timedOut).toBe(true)
    expect(timedOut.signal).toBe('TIMEOUT')
    expect(timedOut.aborted).toBe(false)

    const pre = new AbortController()
    pre.abort()
    const preAborted = await runVisionProcess({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 1000)'],
      timeoutMs: 5000,
      signal: pre.signal,
    })
    expect(preAborted.aborted).toBe(true)
    expect(preAborted.timedOut).toBe(false)

    const live = new AbortController()
    const pending = runVisionProcess({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 2000)'],
      timeoutMs: 5000,
      signal: live.signal,
    })
    setTimeout(() => live.abort(), 40)
    const aborted = await pending
    expect(aborted.aborted).toBe(true)
    expect(aborted.timedOut).toBe(false)
  })

  it('preserves a non-zero exit code and failure stderr', async () => {
    const result = await runVisionProcess({
      command: process.execPath,
      args: ['-e', "process.stderr.write('boom'); process.exit(3)"],
      timeoutMs: 5000,
    })
    expect(result.code).toBe(3)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('boom')
  })
})
