// 轨迹 JSONL（拆分入口）
import path from 'node:path'
import { winToWsl } from '../../config/platform.js'
import type { EventLogger } from '#shared/observability/types.js'
import type { TrajWriteDeps, TrajectoryStatus } from './record.js'
import { createTrajectoryWrapper } from './read.js'

export function createTrajectory(E: {
  paths: { WIN_TMP: string }
  logger?: EventLogger
  clock?: () => number
  now?: () => number
}) {
  // deps: none
  const TRAJ_DIR = path.join(winToWsl(E.paths.WIN_TMP), 'trajectory')
  const TRAJ_OFF = process.env.DSH_TRAJ === '0' || process.env.DSH_TRAJ === 'false'
  const TRAJ_FULL = process.env.DSH_TRAJ_FULL === '1'
  const TRAJ_MAX_BYTES = Number(process.env.DSH_TRAJ_MAX_BYTES || 16000000)
  const now = E.clock ?? E.now
  const status: TrajectoryStatus = {
    failures: 0,
    writeFailures: 0,
    lastError: null,
    lastErrorAt: null,
  }
  const deps: TrajWriteDeps = {
    TRAJ_OFF,
    TRAJ_DIR,
    TRAJ_FULL,
    TRAJ_MAX_BYTES,
    ...(now ? { now } : {}),
    ...(E.logger ? { logger: E.logger } : {}),
    onFailure: (info) => {
      status.failures++
      status.writeFailures = status.failures
      status.lastError = info.message
      status.lastErrorAt = info.at
    },
  }
  return {
    withTrajectory: createTrajectoryWrapper(deps),
    TRAJ_DIR,
    TRAJ_OFF,
    TRAJ_FULL,
    status,
    getStatus: (): TrajectoryStatus => ({ ...status }),
  }
}
