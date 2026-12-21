// Job executor facade: dispatch by kind, one supervised implementation behind both.
import type { JobExecutor, JobHandle, JobRecord } from '../model.js'
import { HeadlessJobExecutor, type HeadlessRun } from './headless.js'
import { RenderJobExecutor } from './render.js'
import type { SpawnExecutorOptions } from './types.js'

export class SpawnJobExecutor implements JobExecutor {
  private readonly render: RenderJobExecutor
  private readonly headless: HeadlessJobExecutor
  constructor(opts: SpawnExecutorOptions & { headlessRun?: HeadlessRun } = {}) {
    this.render = new RenderJobExecutor(opts)
    this.headless = new HeadlessJobExecutor(
      opts.headlessRun ??
        (() => {
          throw new Error('headless jobs require the shared headlessRun adapter')
        }),
    )
  }

  start(job: JobRecord): JobHandle {
    return job.kind === 'render' ? this.render.start(job) : this.headless.start(job)
  }
}

export { HeadlessJobExecutor, RenderJobExecutor }
export type { SpawnExecutorOptions }
