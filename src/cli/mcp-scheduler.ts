import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

export function parallelSafe(def: ToolDefinition, args: unknown): boolean {
  try {
    return def.isConcurrencySafe?.(args) === true
  } catch {
    return false
  }
}

interface Job {
  safe: boolean
  run(): void
}

// Consecutive safe calls share the DSH pool. An exclusive call is a FIFO barrier.
export function scheduler() {
  const queue: Job[] = []
  let running = 0
  let exclusive = false
  function drain() {
    while (!exclusive && running < 10 && queue.length) {
      if (running && !queue[0].safe) return
      const job = queue.shift()!
      exclusive = !job.safe
      running++
      job.run()
    }
  }
  return function schedule<T>(safe: boolean, signal: AbortSignal, execute: () => Promise<T>) {
    return new Promise<T | undefined>((resolve, reject) => {
      function abandon() {
        queue.splice(queue.indexOf(job), 1)
        resolve(undefined)
        drain()
      }
      const job = {
        safe,
        run() {
          signal.removeEventListener('abort', abandon)
          void execute()
            .then(resolve, reject)
            .finally(() => {
              running--
              exclusive = false
              drain()
            })
        },
      }
      signal.addEventListener('abort', abandon, { once: true })
      queue.push(job)
      drain()
    })
  }
}
