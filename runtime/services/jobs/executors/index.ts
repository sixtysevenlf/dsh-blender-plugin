// Job executor facade: dispatch by kind, one supervised implementation behind both.
import type { JobExecutor, JobHandle, JobRecord } from '../model.js'
import { HeadlessJobExecutor } from './headless.js'
import { RenderJobExecutor } from './render.js'
import type { SpawnExecutorOptions } from './types.js'

export class SpawnJobExecutor implements JobExecutor {
  private readonly render: RenderJobExecutor
  private readonly headless: HeadlessJobExecutor
  constructor(opts: SpawnExecutorOptions = {}) {
    this.render = new RenderJobExecutor(opts)
    this.headless = new HeadlessJobExecutor(opts)
  }

  start(job: JobRecord): JobHandle {
    return job.kind === 'render' ? this.render.start(job) : this.headless.start(job)
  }
}

export { HeadlessJobExecutor, RenderJobExecutor }
export type { SpawnExecutorOptions }
