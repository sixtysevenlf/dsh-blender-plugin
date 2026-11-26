// Gateway lifecycle helpers: fail closed on port conflict and own the
// diagnostic owner file. Listening and signals belong to App.start/stop.
import fs from 'node:fs'
import { gatewayHostId, readGatewayOwner } from './owner.js'
import type { GatewayOwner } from './owner.js'
import { portListenerPids } from '#shared/platform/ports.js'
import { tasklistImageName } from '#shared/platform/win-proc.js'

interface PortProbe {
  port: number
  pid: number | null
  process: string | null
}

function processName(pid: number | null): string | null {
  if (!pid) return null
  if (process.platform === 'win32') {
    const name = tasklistImageName(pid)
    return name || null
  }
  try {
    const comm = fs.readFileSync('/proc/' + String(pid) + '/comm', 'utf8').trim()
    if (comm) return comm
  } catch (e) {
    /* fall through */
  }
  return null
}

function ownerProbe(port: number): PortProbe {
  const pids = portListenerPids(port)
  const pid = pids.length ? pids[0] : null
  return { port, pid, process: processName(pid) }
}

export function conflictError(
  port: number,
  existing: GatewayOwner | null,
  probe: PortProbe,
): Record<string, unknown> {
  const currentHost = gatewayHostId()
  if (existing && existing.hostId !== currentHost) {
    return {
      stage: 'config',
      code: 'GATEWAY_IN_USE',
      port: port,
      root_cause:
        'Gateway 端口 ' +
        String(port) +
        ' 属于另一个 DSH host（hostId=' +
        String(existing.hostId) +
        '，pid=' +
        String(existing.pid) +
        '）；3.1 每个 host 一个 Gateway，不共享、不 attach、不复用。',
      fix: '停掉另一个 DSH host 的 Gateway，或为当前 host 显式设置另一个 DSH_BLENDER_GATEWAY_PORT。',
      fallback: 'Gateway 未启动；不会把请求路由到既有 Gateway。',
      evidence: { port: port, owner: existing, probe },
    }
  }
  return {
    stage: 'config',
    code: 'port_conflict',
    port: port,
    root_cause: 'Gateway 端口 ' + String(port) + ' 已被占用；3.1 不共享端口、不夺回。',
    fix:
      '停掉占用进程，或显式设置 DSH_BLENDER_GATEWAY_PORT 为另一个 loopback 端口。' +
      '占用者：' +
      JSON.stringify(probe) +
      (existing ? '；同 host 的旧 Gateway 仍在运行，插件重载必须先停止旧 Gateway。' : ''),
    fallback: 'Gateway 未启动；Blender 保持未连接，不会自动降级到旧拓扑。',
    evidence: { port: port, owner: existing, ownerFile: existing !== null, probe },
  }
}

/** Cheap ownership preflight; run it before building the app. */
export function portConflict(port: number): Record<string, unknown> | null {
  if (!(port > 0)) return null
  const existing = readGatewayOwner(port)
  const probe: PortProbe =
    existing && existing.pid ? { port, pid: existing.pid, process: null } : ownerProbe(port)
  return probe.pid === null ? null : conflictError(port, existing, probe)
}
