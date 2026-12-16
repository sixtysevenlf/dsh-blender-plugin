/** Host identity shared by the caller headers and the Gateway owner record. */
import { createHash } from 'node:crypto'
import { readProcessStartedAt } from '../process-start.js'

export interface HostIdentityOptions {
  /** Profile label used to separate concurrent host profiles. */
  profile?: string
  pid?: number
  readStartedAt?: () => number | null
}

function clean(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * A stable per-process-cycle identity.
 *
 * DSH_HOST_ID wins when the host injects a per-instance id. Otherwise the id
 * is derived from profile + pid + process start time, so it survives a plugin
 * reload inside one process but changes when the process changes or the pid is
 * reused by another process. An unreadable start time fails closed.
 */
export function hostIdentity(
  env: NodeJS.ProcessEnv = process.env,
  options: HostIdentityOptions = {},
): string {
  const explicit = clean(env.DSH_HOST_ID)
  if (explicit) return explicit
  const pid = options.pid ?? process.pid
  const startedAt = options.readStartedAt
    ? options.readStartedAt()
    : readProcessStartedAt(pid)
  if (startedAt === null || !Number.isFinite(startedAt)) {
    throw new Error(
      'process_start_unavailable: cannot read start time for pid ' + String(pid),
    )
  }
  const profile =
    clean(options.profile) ||
    clean(env.DSH_BLENDER_PROFILE) ||
    clean(env.DSH_BLENDER_PROFILE_HOME) ||
    'legacy'
  const seed = profile + '|' + String(pid) + '|' + String(startedAt)
  return 'host-' + createHash('sha256').update(seed).digest('hex').slice(0, 12)
}
