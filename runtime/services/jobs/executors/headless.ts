// Headless jobs: the queue is only the lifecycle adapter around the canonical headless core.
import type { JobExecutor, JobHandle, JobRecord } from '../model.js'

export type HeadlessRun = (job: JobRecord) => JobHandle

export class HeadlessJobExecutor implements JobExecutor {
  constructor(private readonly run: HeadlessRun) {}

  start(job: JobRecord): JobHandle {
    if (job.kind !== 'headless') throw new Error('HeadlessJobExecutor only accepts headless jobs')
    return this.run(job)
  }
}
