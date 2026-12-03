// Render jobs: one fresh `blender -b` per job through the supervisor.
import type { JobExecutor, JobHandle, JobRecord } from '../model.js'
import { SupervisedJobExecutor } from './spawn.js'
import type { SpawnExecutorOptions } from './types.js'

export class RenderJobExecutor implements JobExecutor {
  private readonly inner: SupervisedJobExecutor
  constructor(opts: SpawnExecutorOptions = {}) {
    this.inner = new SupervisedJobExecutor(opts)
  }

  start(job: JobRecord): JobHandle {
    if (job.kind !== 'render') throw new Error('RenderJobExecutor only accepts render jobs')
    return this.inner.start(job)
  }
}
