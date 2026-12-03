// HTTP 请求统计；端口由组合根解析（resolveHttpConfig），模块加载不读配置。
import { parsePortArg } from '#shared/platform/ports.js'

export function resolveHttpConfig(input: {
  argv: readonly string[]
  env: NodeJS.ProcessEnv
  httpPort: number
}): { PORT: number; HOST: string } {
  return {
    PORT: parsePortArg([...input.argv]) ?? Number(input.env.VIEWPORT_PORT || input.httpPort),
    HOST: '127.0.0.1',
  }
}

export interface HttpStats {
  [k: string]: unknown
  frames: number
  acts: number
  cmds: number
  loops: number
  views: number
  headless: number
  plan: number
  worker: number
  txn: number
  preset: number
  job: number
  selections: number
  lastSelectionMs: number | null
  lastPlanMs: number | null
  lastViewMs: number | null
  lastHeadlessMs: number | null
  lastFrameMs: number | null
  lastActMs: number | null
  lastError: string | null
  startedAt: number
  launches?: number
  lastLaunchMs?: number | null
  perf?: number
  opt?: number
  staleLeasesReclaimed?: number
  lastLeaseNote?: string | null
}
