import { asRecord } from '../contracts/dynamic.js'
import { checkGatewayOwnership, probeHealth, sleep } from '../host/backend/index.js'
import { hostIdentity } from '../host/backend/host-id.js'
import { spawnDetachedGateway, gatewayLogPath } from '../host/backend/spawn.js'
import { winKillPids } from '#shared/platform/win-proc.js'

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly code = 'gateway_unreachable',
    readonly fix = 'Check the Gateway port and log.',
  ) {
    super(message)
  }
}

export async function readyGateway(port: number, start: boolean) {
  let health = await probeHealth(port)
  if (!health && start && process.env.DSH_BLENDER_TEST_NO_SPAWN !== '1') {
    try {
      await spawnDetachedGateway(port)
    } catch (error) {
      throw new GatewayError(String(error))
    }
    for (let i = 0; i < 75 && !health; i++) {
      await sleep(100)
      health = await probeHealth(port)
    }
  }
  if (!health)
    throw new GatewayError(
      'Gateway unavailable on port ' + port,
      'gateway_unreachable',
      start ? 'Check the Gateway log at ' + gatewayLogPath() : 'Run dsh-blender gateway start.',
    )
  const failure = checkGatewayOwnership(health, hostIdentity(), port)
  if (failure) throw new GatewayError(failure.root_cause, failure.code, failure.fix)
  return health
}

// Startup and recovery share one in-flight spawn. Tools still perform their
// native ownership checks. A live Gateway PID avoids an extra HTTP round trip.
export function residentGateway(port: number, start: boolean) {
  let pid: number | undefined
  let pending: Promise<unknown> | undefined
  function check() {
    if (pid) {
      try {
        process.kill(pid, 0)
        return Promise.resolve()
      } catch {
        pid = undefined
      }
    }
    return (pending ??= readyGateway(port, start)
      .then((health) => {
        const ownerPid = asRecord(health.gateway).pid
        if (typeof ownerPid === 'number' && Number.isSafeInteger(ownerPid) && ownerPid > 1)
          pid = ownerPid
      })
      .finally(() => {
        pending = undefined
      }))
  }
  return {
    check,
    invalidate() {
      pid = undefined
    },
  }
}

export async function stopGateway(port: number, health: Record<string, unknown>) {
  const owner = asRecord(health.gateway)
  const pid = owner.pid
  if (
    owner.hostId !== hostIdentity() ||
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    pid === process.pid
  )
    throw new GatewayError(
      'Gateway health did not identify an owned process.',
      'gateway_owner_unknown',
    )
  try {
    // Some Windows hosts deny taskkill's tree enumeration even for a process
    // this user owns. Node can still terminate the identified Gateway itself.
    if (process.platform !== 'win32' || !winKillPids([pid]).length) process.kill(pid, 'SIGTERM')
  } catch (error) {
    throw new GatewayError(String(error))
  }
  for (let i = 0; i < 50; i++) {
    const current = await probeHealth(port)
    if (!current || asRecord(current.gateway).pid !== pid) return { stopped: pid }
    await sleep(100)
  }
  throw new GatewayError('Gateway is still running (pid ' + pid + ').')
}
