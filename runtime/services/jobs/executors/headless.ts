// Headless jobs: the synchronous and queued paths share this one executor.
import type { JobExecutor, JobHandle, JobRecord } from '../model.js'
import { SupervisedJobExecutor } from './spawn.js'
import type { SpawnExecutorOptions } from './types.js'

export class HeadlessJobExecutor implements JobExecutor {
  private readonly inner: SupervisedJobExecutor
  constructor(opts: SpawnExecutorOptions = {}) {
    this.inner = new SupervisedJobExecutor(opts)
  }

  start(job: JobRecord): JobHandle {
    if (job.kind !== 'headless') throw new Error('HeadlessJobExecutor only accepts headless jobs')
    return this.inner.start(job)
  }
}
