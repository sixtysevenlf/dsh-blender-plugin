/**
 * 1.56 real JobQueue/JobStore wait + collect receipts through the host presenter.
 * No Blender, GUI, network or user files; temp queue homes are removed after each case.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatCollect, formatWait } from '../../../../src/tools/run/presenter.js'
import { JobQueue } from '../../../../runtime/services/jobs/queue.js'
import { JobStore } from '../../../../runtime/services/jobs/store.js'
import type {
  JobExecutionResult,
  JobExecutor,
  JobRecord,
} from '../../../../runtime/services/jobs/model.js'
import type { CallerIdentity } from '../../../../runtime/core/sessions/types.js'

const CALLER: CallerIdentity = {
  hostId: 'host-feedback',
  dshSessionId: 'session-feedback',
  agentId: 'agent-main',
  role: 'main',
}

const roots: string[] = []
const queues: JobQueue[] = []

afterEach(async () => {
  while (queues.length) await queues.pop()!.close()
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

function makeQueue(result: Partial<JobExecutionResult>): JobQueue {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-job-feedback-'))
  roots.push(home)
  const store = new JobStore({
    homeDir: home,
    queueFile: path.join(home, 'queue', 'queue.json'),
    id: () => 'job-feedback-1',
  })
  const executor: JobExecutor = {
    start(_job: JobRecord) {
      return {
        pid: 4242,
        done: Promise.resolve({
          exitCode: 0,
          signal: null,
          stdout: '',
          stderr: '',
          ...result,
        }),
        cancel: async () => undefined,
      }
    },
  }
  const queue = new JobQueue({ executor, store })
  queues.push(queue)
  return queue
}

async function runCompleted(result: Partial<JobExecutionResult>): Promise<{
  queue: JobQueue
  id: string
  job: Record<string, unknown>
  waitedMs: number
  waitTimedOut: boolean
}> {
  const queue = makeQueue(result)
  const submitted = queue.submit(CALLER, { kind: 'headless', script: 'print(1)' })
  const waited = await queue.wait(CALLER, submitted.id, 5000)
  return {
    queue,
    id: submitted.id,
    job: waited.job as Record<string, unknown>,
    waitedMs: Number(waited.waitedMs),
    waitTimedOut: waited.waitTimedOut === true,
  }
}

function parsedOf(text: string): unknown {
  const line = text.split('\n').find((item) => item.startsWith('result '))
  if (!line) throw new Error('result line missing')
  const at = line.indexOf('parsed=')
  if (at < 0) throw new Error('parsed field missing')
  return JSON.parse(line.slice(at + 'parsed='.length))
}

describe('job feedback through the real queue receipts (1.56)', () => {
  it('a completed wait is verifiable without a follow-up collect', async () => {
    const { queue, id, job, waitedMs, waitTimedOut } = await runCompleted({
      exitCode: 0,
      stdout: 'Blender 4.2.23\nSaved D:/out/scene.glb\nVERIFY: ok\n',
      parsed: { ok: true, summary: 'exported', output: 'D:/out/scene.glb' },
      artifacts: ['D:/out/scene.glb', 'D:/out/preview.png'],
    })
    expect(waitTimedOut).toBe(false)
    expect(job.state).toBe('completed')
    const text = formatWait(job, waitedMs, waitTimedOut)
    expect(text).toContain('到达终态 completed')
    expect(text).toContain('VERIFY: ok')
    expect(text).toContain('D:/out/scene.glb')
    expect(text).toContain('D:/out/preview.png')
    expect(text).not.toContain('action=collect')
    expect(parsedOf(text)).toEqual({ ok: true, summary: 'exported', output: 'D:/out/scene.glb' })

    const collected = queue.collect(CALLER, id, 4000)
    const collectText = formatCollect(collected.job as Record<string, unknown>)
    expect(collectText).toContain('--- stdout ---')
    expect(collectText).toContain('VERIFY: ok')
  })

  it('a failed wait keeps the queue failure, stderr tail and redaction', async () => {
    const { job, waitedMs, waitTimedOut } = await runCompleted({
      exitCode: 1,
      stdout: 'started\n' + 'o'.repeat(20000),
      stderr:
        'Blender output\nC:\\Users\\alice\\proj\\texture.png missing\n' +
        'e'.repeat(20000) +
        '\nRuntimeError: texture missing\n',
    })
    expect(job.state).toBe('failed')
    const text = formatWait(job, waitedMs, waitTimedOut)
    expect(text).toContain('到达终态 failed')
    expect(text).toContain('exit=1')
    expect(text).toContain('error   job_exit_nonzero')
    expect(text).toContain('RuntimeError: texture missing')
    expect(text).toContain('action=collect')
    expect(text.length).toBeLessThan(6000)
    expect(text).not.toContain('alice')
    expect(text).toContain('~\\proj')
  })

  it('large logs and many artifacts stay bounded in wait and fully reachable via collect', async () => {
    const head = 'HEAD-MARK: setup'
    const tail = 'TAIL-MARK: finished'
    const artifacts = Array.from({ length: 30 }, (_, i) =>
      i === 0
        ? 'C:\\Users\\bob\\out\\frame_000.png'
        : 'D:/out/frame_' + String(i).padStart(3, '0') + '.png',
    )
    const { queue, id, job, waitedMs, waitTimedOut } = await runCompleted({
      exitCode: 0,
      stdout: head + '\n' + 'x'.repeat(60000) + '\n' + tail + '\n',
      parsed: { ok: true, summary: 'many', blob: 'y'.repeat(4000) },
      artifacts,
    })
    const text = formatWait(job, waitedMs, waitTimedOut)
    expect(text.length).toBeLessThan(6000)
    expect(text).toContain('HEAD-MARK: setup')
    expect(text).toContain('TAIL-MARK: finished')
    expect(text).toContain('artifacts 30 个')
    expect(text).toContain('…另有 22 个')
    expect(text).toContain('action=collect')
    expect(text).toContain('~\\out\\frame_000.png')
    expect(text).not.toContain('bob')

    const collected = queue.collect(CALLER, id, 1200)
    const collectText = formatCollect(collected.job as Record<string, unknown>)
    expect(collectText).toContain('TAIL-MARK: finished')
    expect(collectText).toContain('artifacts 30 个')
    expect(collectText).toContain('frame_029.png')
    expect(collectText).not.toContain('bob')
  })
})
