import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EXEC_CTX } from '../../../src/host/exec-context.js'
import { recordAttemptRequestId } from '../../../src/contracts/exec-context.js'
import { toolError } from '../../../src/tools/errors.js'
import { gatewayFailure } from '../../../src/tools/shared/session.js'
import { executePy } from '../../../src/tools/py/execute.js'
import { createHostObservability } from '../../../src/host/observability/index.js'
import type { GatewayBinding } from '../../../src/host/gateway-binding.js'
import type { GatewayClient, GatewayResult } from '../../../src/gateway-client/index.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tool-obs-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()!
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

const CALLER = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main' as const,
}

const LONG_TRACEBACK =
  [
    'Traceback (most recent call last):',
    '  File "C:/work/script.py", line 12, in <module>',
    '    run()',
    'ValueError: password=supersecret123 Authorization: Bearer abcdefghijklmnop',
  ].join('\n') +
  '\n' +
  'frame filler '.repeat(1000)

describe('tool error observability', () => {
  it('preserves requestId/addonRequestId/jobId/evidence and bounded attempt list, sanitizes traceback', async () => {
    const home = tempDir()
    const obs = createHostObservability({ home })
    await obs.whenReady(5000)
    const out = await EXEC_CTX.run({ caller: CALLER } as never, async () => {
      recordAttemptRequestId('req-attempt-1')
      recordAttemptRequestId('req-attempt-2')
      return toolError('py_error', {
        message: 'PY 执行失败 · ValueError: bad',
        next_action: '修脚本后重试',
        evidence: {
          requestId: 'req-attempt-2',
          addonRequestId: 'addon-1',
          jobId: 'job-1',
          traceback: LONG_TRACEBACK,
          secret: 'sk-1234567890abcdef',
        },
      })
    })
    const env = out.envelope as unknown as Record<string, unknown>
    expect(env.code).toBe('py_error')
    expect(env.evidence).toMatchObject({
      requestId: 'req-attempt-2',
      addonRequestId: 'addon-1',
      jobId: 'job-1',
      attemptRequestIds: ['req-attempt-1', 'req-attempt-2'],
    })
    const traceback = String((env.evidence as Record<string, unknown>).traceback)
    expect(traceback.length).toBeLessThanOrEqual(4000)
    expect(traceback).toContain('Traceback')
    expect(traceback).toContain('File "C:/work/script.py"')
    expect(traceback).toContain('ValueError')
    expect(traceback).not.toContain('supersecret123')
    expect(traceback).not.toContain('abcdefghijklmnop')
    expect((env.evidence as Record<string, unknown>).secret).toBe('[REDACTED]')
    expect(out.text).toContain('requestId: req-attempt-2')
    expect(out.text).toContain('addonRequestId: addon-1')
    expect(out.text).toContain('jobId: job-1')
    expect(out.text).not.toContain('Traceback (most recent call last)')
    expect(await obs.logger.flush(2000)).toBe(true)
    await obs.close()
    const dir = path.join(home, 'logs', 'host')
    const lines = readdirSync(dir)
      .filter((f) => f.endsWith('.log'))
      .flatMap((f) => readFileSync(path.join(dir, f), 'utf8').trimEnd().split('\n'))
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const failed = lines.find((e) => e.event === 'tool_failed')
    expect(failed).toMatchObject({
      service: 'host',
      event: 'tool_failed',
      code: 'py_error',
      requestId: 'req-attempt-2',
      addonRequestId: 'addon-1',
      jobId: 'job-1',
    })
    expect(failed?.attemptRequestIds).toEqual(['req-attempt-1', 'req-attempt-2'])
  })

  it('uses the last recorded attempt as requestId when toolError has no explicit requestId', async () => {
    const out = await EXEC_CTX.run({ caller: CALLER } as never, async () => {
      recordAttemptRequestId('req-a')
      recordAttemptRequestId('req-failed')
      return toolError('backend_error', { message: 'boom', next_action: '重试' })
    })
    const env = out.envelope as unknown as Record<string, unknown>
    const evidence = env.evidence as Record<string, unknown>
    expect(evidence.requestId).toBe('req-failed')
    expect(evidence.attemptRequestIds).toEqual(['req-a', 'req-failed'])
    expect(out.text).toContain('requestId: req-failed')
  })

  it('keeps structured evidence and readable root cause when mapping Gateway failures', () => {
    const body = {
      ok: false,
      code: 'py_error',
      stage: 'addon',
      error: 'ValueError: boom',
      root_cause: 'ValueError: boom',
      fix: '修脚本',
      retryable: false,
      requestId: 'req-py',
      addonRequestId: 'addon-2',
      jobId: 'job-2',
      traceback: LONG_TRACEBACK,
      evidence: { traceback: LONG_TRACEBACK, stdout: 'print(1)', secret: 'password=abc' },
    }
    const failure = gatewayFailure(body, 'PY')
    const env = failure.envelope as unknown as Record<string, unknown>
    const evidence = env.evidence as Record<string, unknown>
    expect(env.code).toBe('py_error')
    expect(env.stage).toBe('addon')
    expect(env.retryable).toBe(false)
    expect(env.root_cause).toBe('ValueError: boom')
    expect(evidence.requestId).toBe('req-py')
    expect(evidence.addonRequestId).toBe('addon-2')
    expect(evidence.jobId).toBe('job-2')
    expect(evidence.traceback).toBeTruthy()
    expect(String(evidence.traceback)).not.toContain('supersecret123')
    expect(String(evidence.traceback).length).toBeLessThanOrEqual(4000)
    expect(String(evidence.secret)).toBe('[REDACTED]')
    expect(failure.text).toContain('requestId: req-py')
    expect(failure.text).toContain('addonRequestId: addon-2')
    expect(failure.text).not.toContain('File "C:/work/script.py"')
  })

  it('executePy returns py_error with requestId and sanitized traceback evidence', async () => {
    const failureBody = {
      ok: false,
      code: 'py_error',
      error: 'ValueError: bad script',
      root_cause: 'ValueError: bad script',
      hint: '修脚本',
      stage: 'addon',
      requestId: 'req-py-exec',
      addonRequestId: 'addon-exec',
      traceback: LONG_TRACEBACK,
      evidence: { traceback: LONG_TRACEBACK },
    }
    const result: GatewayResult<Record<string, unknown>> = {
      ok: false,
      failure: failureBody as never,
    }
    const client: GatewayClient = {
      health: async () => ({ ok: true }),
      requestJson: async () => result as never,
      requestNdjson: async () => ({ ok: true, value: undefined }),
      requestBytes: async () => ({
        ok: true,
        value: { status: 200, headers: {}, bytes: new Uint8Array() },
      }),
    }
    const binding = {
      client,
      ensureReady: async () => ({ ok: true, adopted: false }),
      endpoint: () => ({ port: 1, baseUrl: 'http://127.0.0.1:1' }),
      supervisor: {} as never,
    } as unknown as GatewayBinding
    const out = (await EXEC_CTX.run({ caller: CALLER } as never, () =>
      executePy(
        {} as never,
        binding,
        { code: 'raise ValueError("bad script")', see: false },
        {
          id: 'sess-1',
          instanceId: 'inst-1',
        },
      ),
    )) as { envelope?: Record<string, unknown>; text?: string }
    expect(out.envelope?.code).toBe('py_error')
    const evidence = out.envelope?.evidence as Record<string, unknown>
    expect(evidence.requestId).toBe('req-py-exec')
    expect(evidence.addonRequestId).toBe('addon-exec')
    expect(evidence.traceback).toBeTruthy()
    expect(String(evidence.traceback)).toContain('Traceback')
    expect(String(evidence.traceback)).toContain('ValueError')
    expect(String(evidence.traceback)).not.toContain('supersecret123')
    expect(String(evidence.traceback).length).toBeLessThanOrEqual(4000)
    expect(String(out.text)).toContain('requestId: req-py-exec')
    expect(String(out.text)).not.toContain('File "C:/work/script.py"')
  })
})
