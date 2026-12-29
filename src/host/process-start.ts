/**
 * Process start time helper shared by host identity and profile locks.
 *
 * The value is normalized to whole epoch milliseconds (floored to a second) so
 * Windows, Linux and macOS comparisons agree. Any query failure returns null
 * and callers must fail closed instead of guessing.
 */
import { execFileSync as realExecFileSync } from 'node:child_process'
import fs from 'node:fs'

export interface ProcessStartAdapter {
  platform: NodeJS.Platform
  readFileSync?: (path: string, encoding: 'utf8') => string
  execFileSync?: (
    file: string,
    args: string[],
    options?: { encoding?: 'utf8'; timeout?: number; windowsHide?: boolean },
  ) => string
  clockTicksPerSecond?: number
}

const POSIX_PS_TIMEOUT_MS = 5000
const WINDOWS_START_TIME_TIMEOUT_MS = 15000

function defaultAdapter(): ProcessStartAdapter {
  return {
    platform: process.platform,
    readFileSync: (file, encoding) => fs.readFileSync(file, encoding),
    execFileSync: (file, args, options) =>
      realExecFileSync(file, args, options) as unknown as string,
  }
}

function floorSecond(ms: number): number | null {
  if (!Number.isFinite(ms)) return null
  return Math.floor(ms / 1000) * 1000
}

function parseDateToSecond(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  // PowerShell's "o" format may carry 7 fractional digits; normalize to ms.
  const normalized = trimmed.replace(/\.(\d{3})\d+/, '.$1')
  const ms = Date.parse(normalized)
  return floorSecond(ms)
}

function readLinux(pid: number, adapter: ProcessStartAdapter): number | null {
  const read =
    adapter.readFileSync || ((file: string, encoding: 'utf8') => fs.readFileSync(file, encoding))
  const stat = read('/proc/' + String(pid) + '/stat', 'utf8')
  const closeParen = stat.lastIndexOf(')')
  if (closeParen < 0) return null
  const fields = stat
    .slice(closeParen + 1)
    .trim()
    .split(/\s+/)
  // fields[0] is field 3 (state); starttime is field 22 -> index 19.
  const ticks = Number(fields[19])
  if (!Number.isFinite(ticks) || ticks < 0) return null
  const procStat = read('/proc/stat', 'utf8')
  const match = /^btime\s+(\d+)/m.exec(procStat)
  if (!match) return null
  const btime = Number(match[1])
  if (!Number.isFinite(btime) || btime <= 0) return null
  const hz = adapter.clockTicksPerSecond || 100
  if (!Number.isFinite(hz) || hz <= 0) return null
  return floorSecond((btime + ticks / hz) * 1000)
}

function readPosixPs(pid: number, adapter: ProcessStartAdapter): number | null {
  const exec =
    adapter.execFileSync ||
    ((file: string, args: string[], options?: Record<string, unknown>) =>
      realExecFileSync(file, args, options) as unknown as string)
  const out = exec('ps', ['-p', String(pid), '-o', 'lstart='], {
    encoding: 'utf8',
    timeout: POSIX_PS_TIMEOUT_MS,
  })
  return parseDateToSecond(String(out))
}

function readWindows(pid: number, adapter: ProcessStartAdapter): number | null {
  const exec =
    adapter.execFileSync ||
    ((file: string, args: string[], options?: Record<string, unknown>) =>
      realExecFileSync(file, args, options) as unknown as string)
  const command =
    '(Get-Process -Id ' +
    String(pid) +
    " -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')"
  const out = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    timeout: WINDOWS_START_TIME_TIMEOUT_MS,
    windowsHide: true,
  })
  return parseDateToSecond(String(out))
}

const productionStartCache = new Map<number, number>()

export function readProcessStartedAt(pid: number, adapter?: ProcessStartAdapter): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const custom = adapter !== undefined
  if (!custom) {
    const cached = productionStartCache.get(pid)
    if (cached !== undefined) return cached
  }
  const active = adapter || defaultAdapter()
  try {
    let value: number | null
    switch (active.platform) {
      case 'linux':
        value = readLinux(pid, active)
        break
      case 'darwin':
      case 'freebsd':
      case 'openbsd':
      case 'sunos':
        value = readPosixPs(pid, active)
        break
      case 'win32':
        value = readWindows(pid, active)
        break
      default:
        value = readPosixPs(pid, active)
        break
    }
    if (value !== null && !custom) productionStartCache.set(pid, value)
    return value
  } catch {
    return null
  }
}

/** Current host process start time; throws with a stable code if unreadable. */
export function selfProcessStartedAt(pid: number = process.pid): number {
  const value = readProcessStartedAt(pid)
  if (value === null) {
    throw new Error('process_start_unavailable: cannot read start time for pid ' + String(pid))
  }
  return value
}
