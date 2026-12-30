/**
 * 1.56 blender_run feedback: one terminal wait carries a concise, verifiable
 * summary; explicit collect stays the on-demand log/artifact entry.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as plugin from '../../../src/index'
import { formatCollect, formatWait } from '../../../src/tools/run/presenter.js'
import { createFakeContext, type CapturedTool } from '../../helpers/fake-context'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

function job(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'job-1',
    kind: 'headless',
    state: 'completed',
    slot: 'cpu',
    priority: 0,
    createdAt: 1,
    updatedAt: 2,
    startedAt: 1,
    finishedAt: 2,
    pid: null,
    decision: null,
    result: { exitCode: 0, signal: null, ms: 1200 },
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
    ...extra,
  }
}

function parsedOf(text: string): unknown {
  const line = text.split('\n').find((item) => item.startsWith('result '))
  if (!line) throw new Error('result line missing')
  const at = line.indexOf('parsed=')
  if (at < 0) throw new Error('parsed field missing')
  return JSON.parse(line.slice(at + 'parsed='.length))
}

describe('blender_run wait terminal feedback (1.56)', () => {
  it('one completed wait gives state, artifacts, valid parsed and small logs without collect', () => {
    const done = job({
      id: 'job-ok',
      result: {
        exitCode: 0,
        signal: null,
        ms: 1200,
        parsed: { ok: true, summary: 'built cube', output: 'D:/out/cube.glb' },
      },
      artifacts: ['D:/out/cube.glb', 'D:/out/preview.png'],
      logs: { stdout: 'Blender 4.2.23\nSaved D:/out/cube.glb\nVERIFY: ok\n', stderr: '' },
    })
    const text = formatWait(done, 1210, false)
    expect(text).toContain('RUN job-ok · headless · completed')
    expect(text).toContain('到达终态 completed')
    expect(text).toContain('exit=0')
    expect(text).toContain('D:/out/cube.glb')
    expect(text).toContain('D:/out/preview.png')
    expect(text).toContain('VERIFY: ok')
    expect(text).toContain('logs    stdout')
    expect(text).not.toContain('action=collect')
    expect(parsedOf(text)).toEqual({ ok: true, summary: 'built cube', output: 'D:/out/cube.glb' })
  })

  it('large parsed stays valid JSON, keeps key fields and points to collect', () => {
    const parsed = {
      ok: true,
      summary: 'kept-key',
      objects: Array.from({ length: 20 }, (_, i) => ({ name: 'obj' + i, note: 'n'.repeat(120) })),
      blob: 'x'.repeat(5000),
      error: null,
    }
    const text = formatWait(
      job({
        id: 'job-big-parsed',
        result: { exitCode: 0, signal: null, ms: 10, parsed },
        logs: { stdout: 'done\n', stderr: '' },
      }),
      20,
      false,
    )
    const summary = parsedOf(text) as Record<string, unknown>
    expect(summary._truncated).toBe(true)
    expect(summary.ok).toBe(true)
    expect(summary.summary).toBe('kept-key')
    expect(text).not.toContain('x'.repeat(5000))
    expect(text).toContain('action=collect')
    expect(text).toContain('id=job-big-parsed')
  })

  it('large logs are bounded in wait and remain available through explicit collect', () => {
    const head = 'HEAD-MARK: setup'
    const tail = 'TAIL-MARK: finished'
    const stdout = head + '\n' + 'x'.repeat(60000) + '\n' + tail + '\n'
    const stderr = 'WARN-HEAD\n' + 'e'.repeat(9000) + '\nWARN-TAIL\n'
    const big = job({
      id: 'job-big-log',
      result: { exitCode: 0, signal: null, ms: 5000, parsed: { ok: true } },
      artifacts: ['D:/out/a.png'],
      logs: { stdout, stderr },
    })
    const text = formatWait(big, 5010, false)
    expect(text.length).toBeLessThan(6000)
    expect(text).toContain('logs    stdout')
    expect(text).toContain(head)
    expect(text).toContain(tail)
    expect(text).toContain('WARN-TAIL')
    expect(text).toContain('action=collect')
    expect(text).toContain('id=job-big-log')
    expect(text).not.toContain('x'.repeat(1000))

    const collected = formatCollect(
      job({
        ...big,
        logs: { stdout: head + '\n…tail…\n' + tail + '\n', stderr: 'WARN-TAIL\n' },
      }),
    )
    expect(collected).toContain('--- stdout ---')
    expect(collected).toContain(tail)
    expect(collected).toContain('--- stderr ---')
    expect(collected).toContain('WARN-TAIL')
  })

  it('failures keep error details and a bounded stderr tail with path and secret redaction', () => {
    const secret = 'supersecret12345'
    const failed = job({
      id: 'job-fail',
      state: 'failed',
      slot: null,
      result: { exitCode: 1, signal: null, ms: 2500, parsed: { ok: false, error: 'boom' } },
      logs: {
        stdout: 'started\n' + 'o'.repeat(20000),
        stderr:
          'Blender output\nC:\\Users\\alice\\proj\\texture.png missing\n' +
          'e'.repeat(30000) +
          '\nRuntimeError: texture missing\n',
      },
      error: {
        code: 'job_exit_nonzero',
        stage: 'spawn',
        root_cause:
          'Blender exited with code 1 while reading C:\\Users\\alice\\proj and API_KEY=' + secret,
        fix: 'Read the job logs and fix the reported Blender error (API_KEY=' + secret + ').',
      },
    })
    const text = formatWait(failed, 2510, false)
    expect(text).toContain('到达终态 failed')
    expect(text).toContain('exit=1')
    expect(text).toContain('error   job_exit_nonzero · stage=spawn')
    expect(text).toContain('fix     ')
    expect(text).toContain('RuntimeError: texture missing')
    expect(text).toContain('action=collect')
    expect(text).toContain('~\\proj')
    expect(text).not.toContain('alice')
    expect(text).not.toContain(secret)
    expect(text).toContain('[secret]')
    expect(text.length).toBeLessThan(6000)
  })

  it('long logs and large parsed keep failure evidence after path and secret redaction', () => {
    const secret = 'sk-abcdefghijklmnopqrstuv'
    const failed = job({
      id: 'job-long-fail',
      state: 'failed',
      slot: null,
      result: {
        exitCode: 1,
        signal: null,
        ms: 99,
        parsed: {
          ok: false,
          error: 'Missing texture C:\\Users\\alice\\proj\\tex.png',
          token: secret,
          blob: 'z'.repeat(5000),
          detail: 'render failed at frame 1',
        },
      },
      logs: {
        stdout: 'ok\n' + 'a'.repeat(40000),
        stderr:
          'HEAD\n' +
          'b'.repeat(30000) +
          '\nFATAL: missing texture C:\\Users\\alice\\proj\\tex.png\n',
      },
      error: {
        code: 'job_exit_nonzero',
        stage: 'spawn',
        root_cause:
          'Blender exited with code 1: FATAL missing texture C:\\Users\\alice\\proj\\tex.png',
        fix: 'Fix the missing texture and resubmit.',
      },
    })
    const text = formatWait(failed, 100, false)
    expect(text).toContain('到达终态 failed')
    expect(text).toContain('error   job_exit_nonzero · stage=spawn')
    expect(text).toContain('FATAL missing texture')
    expect(text).toContain('fix     Fix the missing texture and resubmit.')
    expect(text).toContain('FATAL: missing texture')
    expect(text).toContain('action=collect')
    expect(text.length).toBeLessThan(6000)
    expect(text).not.toContain('alice')
    expect(text).not.toContain(secret)
    expect(text).toContain('[secret]')
    const parsed = parsedOf(text) as Record<string, unknown>
    expect(parsed._truncated).toBe(true)
    expect(parsed.ok).toBe(false)
    expect(parsed.token).toBe('[secret]')
    expect(parsed.detail).toBe('render failed at frame 1')
    expect(String(parsed.error)).toContain('Missing texture')
    expect(String(parsed.error)).toContain('~\\proj\\tex.png')
  })

  it('timeout, malformed and non-terminal jobs never claim terminal completion', () => {
    const running = job({
      id: 'job-run',
      state: 'running',
      pid: 1234,
      result: null,
      finishedAt: null,
      logs: { stdout: 'partial log line\n', stderr: '' },
    })
    const timedOut = formatWait(running, 5000, true)
    expect(timedOut).toContain('RUN job-run · headless · running')
    expect(timedOut).toContain('仍在 running')
    expect(timedOut).toContain('未到终态')
    expect(timedOut).toContain('等待超时')
    expect(timedOut).not.toContain('到达终态')
    expect(timedOut).not.toContain('completed')
    expect(timedOut).not.toContain('partial log line')

    const queued = job({
      id: 'job-q',
      state: 'queued',
      slot: null,
      result: null,
      finishedAt: null,
    })
    const notDone = formatWait(queued, 1000, false)
    expect(notDone).toContain('RUN job-q · headless · queued')
    expect(notDone).not.toContain('到达终态')
    expect(notDone).toContain('未到终态')

    const malformed = formatWait({ id: 'job-x' }, 10, false)
    expect(malformed).not.toContain('到达终态')
    expect(malformed).toContain('未到终态')
  })

  it('many artifacts are bounded in wait, fully listed by explicit collect and redacted', () => {
    const artifacts = Array.from({ length: 40 }, (_, i) =>
      i === 0
        ? 'C:\\Users\\bob\\out\\frame_000.png'
        : 'D:/out/frame_' + String(i).padStart(3, '0') + '.png',
    )
    const many = job({
      id: 'job-many',
      result: { exitCode: 0, signal: null, ms: 100, parsed: { ok: true, count: 40 } },
      artifacts,
      logs: { stdout: 'done\n', stderr: '' },
    })
    const waited = formatWait(many, 100, false)
    expect(waited).toContain('artifacts 40 个')
    expect(waited).toContain('…另有 32 个')
    expect(waited).toContain('action=collect')
    expect(waited).toContain('~\\out\\frame_000.png')
    expect(waited).not.toContain('bob')
    expect(waited).not.toContain('frame_039.png')

    const collected = formatCollect(many)
    expect(collected).toContain('artifacts 40 个')
    expect(collected).toContain('frame_039.png')
    expect(collected).not.toContain('bob')
  })

  it('redacts secrets and home paths from wait logs and parsed values', () => {
    const redacted = job({
      id: 'job-redact',
      result: {
        exitCode: 0,
        signal: null,
        ms: 1,
        parsed: { token: 'tok-123456789', note: '/home/alice/out/a.png' },
      },
      artifacts: ['/home/alice/out/a.png'],
      logs: {
        stdout: 'Authorization: Bearer abcdefghijklmnop\nAPI_KEY=supersecret123\nnote alice\n',
        stderr: '',
      },
    })
    const text = formatWait(redacted, 2, false)
    expect(text).not.toContain('abcdefghijklmnop')
    expect(text).not.toContain('supersecret123')
    expect(text).not.toContain('tok-123456789')
    expect(text).not.toContain('/home/alice')
    expect(text).toContain('~/out/a.png')
    expect(text).toContain('[secret]')
  })
})

describe('blender_run collect diagnostics budget (1.56)', () => {
  it('collect keeps the true final lines of long stdout and stderr with redaction', () => {
    const secret = 'sk-abcdefghijklmnopqrstuv'
    const stdout =
      'STDOUT-HEAD\n' +
      'o'.repeat(9000) +
      '\nAuthorization: Bearer abcdefghijklmnop\n' +
      'leak ' +
      secret +
      '\nSTDOUT-LAST-LINE: finished\n'
    const stderr =
      'STDERR-HEAD\n' +
      'e'.repeat(9000) +
      '\nAPI_KEY=supersecret12345\n' +
      'C:\\Users\\alice\\proj\\final.png missing\n' +
      'STDERR-LAST-LINE: fatal error\n'
    const text = formatCollect(
      job({
        id: 'job-collect-tail',
        state: 'failed',
        result: { exitCode: 1, signal: null, ms: 1500, parsed: { ok: false } },
        logs: { stdout, stderr },
      }),
    )
    expect(text).toContain('--- stdout ---')
    expect(text).toContain('STDOUT-LAST-LINE: finished')
    expect(text).toContain('--- stderr ---')
    expect(text).toContain('STDERR-LAST-LINE: fatal error')
    expect(text).toContain('[secret]')
    expect(text).toContain('~\\proj\\final.png')
    expect(text).not.toContain('abcdefghijklmnop')
    expect(text).not.toContain('supersecret12345')
    expect(text).not.toContain(secret)
    expect(text).not.toContain('alice')
  })

  function parsedBudgetJob(): Record<string, unknown> {
    const parsed: Record<string, unknown> = {
      ok: true,
      summary: 'needs-collect-budget',
    }
    for (let i = 0; i < 18; i++) parsed['field_' + i] = ('v' + i + ':').padEnd(150, 'p')
    parsed.tail_field = 'TAIL-PARSED-FIELD: collect-only'
    const encoded = JSON.stringify(parsed)
    expect(encoded.length).toBeGreaterThan(2500)
    expect(encoded.length).toBeLessThan(4000)
    return job({
      id: 'job-parsed-budget',
      result: { exitCode: 0, signal: null, ms: 1800, parsed },
      logs: { stdout: 'done\n', stderr: '' },
    })
  }

  it('wait keeps a bounded parsed summary with a collect hint and does not overpromise', () => {
    const waitText = formatWait(parsedBudgetJob(), 1810, false)
    const waitParsed = parsedOf(waitText) as Record<string, unknown>
    expect(waitParsed._truncated).toBe(true)
    expect(waitParsed.ok).toBe(true)
    expect(waitParsed.summary).toBe('needs-collect-budget')
    expect(JSON.stringify(waitParsed).length).toBeLessThanOrEqual(1300)
    expect(waitText).toContain('action=collect')
    expect(waitText).toContain('id=job-parsed-budget')
    expect(waitText).not.toMatch(/完整日志|完整\s*parsed/)
  })

  it('collect uses a larger parsed budget and exposes trailing fields', () => {
    const collectText = formatCollect(parsedBudgetJob())
    const collectParsed = parsedOf(collectText) as Record<string, unknown>
    expect(collectParsed.tail_field).toBe('TAIL-PARSED-FIELD: collect-only')
    expect(collectText).toContain('TAIL-PARSED-FIELD: collect-only')
  })
})

describe('blender_run wait/collect runtime feedback (1.56)', () => {
  let backend: Awaited<ReturnType<typeof startFakeBackend>>
  let fake: ReturnType<typeof createFakeContext>
  let tools: CapturedTool[]

  function tool(name: string): CapturedTool {
    const t = tools.find((x) => x.name === name)
    if (!t) throw new Error('missing tool ' + name)
    return t
  }
  async function run(args: unknown): Promise<Record<string, any>> {
    return (await (tool('blender_run').execute as any)(args, {})) as Record<string, any>
  }
  function response(body: unknown): any {
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(body)),
    }
  }
  function jobSince(mark: number): any[] {
    return backend.requests.slice(mark).filter((r: any) => r.path === '/job')
  }
  function unrelatedSince(mark: number): any[] {
    return backend.requests
      .slice(mark)
      .filter((r: any) => !['/job', '/status', '/health'].includes(r.path))
  }

  beforeAll(async () => {
    backend = await startFakeBackend()
    fake = createFakeContext()
    plugin.apply(fake.ctx, { autoStart: false, tui: false, port: backend.port })
    tools = fake.tools
  })
  afterAll(async () => {
    fake.dispose()
    await backend.close()
  })

  it('terminal wait needs one /job request and never issues an implicit collect or scene call', async () => {
    const done = job({
      id: 'job-1',
      result: {
        exitCode: 0,
        signal: null,
        ms: 1200,
        parsed: { ok: true, summary: 'built cube' },
      },
      artifacts: ['D:/out/cube.glb'],
      logs: { stdout: 'Saved D:/out/cube.glb\nVERIFY: ok\n', stderr: '' },
    })
    backend.setHandler('POST /job', (body: any) =>
      body.op === 'wait'
        ? response({ ok: true, op: 'wait', waitedMs: 1234, waitTimedOut: false, job: done })
        : response({ ok: false, error: 'unexpected op ' + String(body.op) }),
    )
    const mark = backend.requests.length
    const out = await run({ action: 'wait', id: 'job-1', timeout_ms: 3000 })
    expect(out.text).toContain('到达终态 completed')
    expect(out.text).toContain('D:/out/cube.glb')
    expect(out.text).toContain('VERIFY: ok')
    const reqs = jobSince(mark)
    expect(reqs).toHaveLength(1)
    expect(reqs[0]).toMatchObject({
      method: 'POST',
      path: '/job',
      body: { op: 'wait', id: 'job-1', timeout_ms: 3000 },
    })
    expect(reqs.some((r) => r.body.op === 'collect')).toBe(false)
    expect(unrelatedSince(mark)).toEqual([])
    backend.setHandler('POST /job')
  })

  it('timeout wait stays non-terminal with one request and no false completion', async () => {
    const running = job({
      id: 'job-run',
      state: 'running',
      pid: 4321,
      result: null,
      finishedAt: null,
      logs: { stdout: 'partial-log-should-not-repeat\n', stderr: '' },
    })
    backend.setHandler('POST /job', () =>
      response({
        ok: true,
        op: 'wait',
        waitedMs: 5000,
        waitTimedOut: true,
        job: running,
      }),
    )
    const mark = backend.requests.length
    const out = await run({ action: 'wait', id: 'job-run', timeout_ms: 5000 })
    expect(out.text).toContain('仍在 running')
    expect(out.text).toContain('未到终态')
    expect(out.text).toContain('等待超时')
    expect(out.text).not.toContain('到达终态')
    expect(out.text).not.toContain('partial-log-should-not-repeat')
    expect(jobSince(mark)).toHaveLength(1)
    expect(unrelatedSince(mark)).toEqual([])
    backend.setHandler('POST /job')
  })

  it('unknown job wait and collect return queue_unknown_job without claiming a state', async () => {
    backend.setHandler('POST /job', (body: any) =>
      response({
        ok: false,
        op: body.op,
        code: 'queue_unknown_job',
        error: 'No job has id missing',
      }),
    )
    for (const action of ['wait', 'collect']) {
      const mark = backend.requests.length
      const out = await run({ action, id: 'missing' })
      expect(out.envelope?.code, action).toBe('queue_unknown_job')
      expect(out.text, action).toContain('没有这个 jobId')
      expect(out.text, action).not.toContain('到达终态')
      expect(jobSince(mark), action).toHaveLength(1)
      expect(unrelatedSince(mark), action).toEqual([])
    }
    backend.setHandler('POST /job')
  })

  it('explicit collect still retrieves on-demand logs and forwards tail', async () => {
    const done = job({
      id: 'job-1',
      logs: { stdout: 'collected tail\nTAIL-MARK: collected\n', stderr: 'stderr-line\n' },
    })
    backend.setHandler('POST /job', (body: any) =>
      body.op === 'collect'
        ? response({ ok: true, op: 'collect', job: done })
        : response({ ok: false, error: 'unexpected op' }),
    )
    const mark = backend.requests.length
    const out = await run({ action: 'collect', id: 'job-1', tail: 6000 })
    expect(out.text).toContain('--- stdout ---')
    expect(out.text).toContain('TAIL-MARK: collected')
    expect(out.text).toContain('--- stderr ---')
    const reqs = jobSince(mark)
    expect(reqs).toHaveLength(1)
    expect(reqs[0].body).toMatchObject({ op: 'collect', id: 'job-1', tail: 6000 })
    expect(unrelatedSince(mark)).toEqual([])
    backend.setHandler('POST /job')
  })
})
