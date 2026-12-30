/** Verified retirement of a pre-3.1 legacy Gateway orphan. Host-side OS adapter; policy lives in supervisor.ts. */
import path from 'node:path'
import { GATEWAY_PATH } from '../../constants.js'
import { asRecord } from '../../contracts/dynamic.js'
import {
  winKillPids,
  winPortListenerPids,
  winProcessInfo,
  type WinProcessInfo,
  type WinProcessLookup,
} from '#shared/platform/win-proc.js'

export interface LegacyGatewayRequest {
  port: number
  health: Record<string, unknown>
}

export type LegacyGatewayRetirementCode =
  | 'legacy_identity_unavailable'
  | 'legacy_probe_failed'
  | 'legacy_process_mismatch'
  | 'legacy_owner_alive'
  | 'legacy_reclaim_unsupported'
  | 'legacy_reclaim_failed'

export type LegacyGatewayRetirement =
  | { ok: true; pid: number; alreadyExited: boolean }
  | {
      ok: false
      code: LegacyGatewayRetirementCode
      detail: string
      evidence: Record<string, unknown>
    }

export type LegacyGatewayRetirer = (
  request: LegacyGatewayRequest,
) => Promise<LegacyGatewayRetirement>

/** Internal OS seam. Production reads listeners/CIM and terminates one PID; tests inject a deterministic probe. */
export interface LegacyProcessProbe {
  listeners(port: number): number[]
  read(pid: number): WinProcessLookup
  terminate(pid: number): boolean
}

export interface CreateLegacyGatewayRetirerOptions {
  platform?: NodeJS.Platform
  expectedScript?: string
  expectedExecutable?: string
  maxWaitMs?: number
  pollIntervalMs?: number
  probe?: LegacyProcessProbe
  sleep?: (ms: number) => Promise<void>
}

interface RetirementPolicy {
  platform: NodeJS.Platform
  expectedScriptPath: string
  expectedExecutableBase: string
  maxWaitMs: number
  pollIntervalMs: number
  probe: LegacyProcessProbe
  sleep: (ms: number) => Promise<void>
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 160)
}

function failure(
  code: LegacyGatewayRetirementCode,
  detail: string,
  evidence: Record<string, unknown>,
): LegacyGatewayRetirement {
  return { ok: false, code, detail, evidence }
}

function canonicalWindows(value: string): string {
  return value.replace(/\//g, '\\').toLowerCase()
}

function sameGeneration(expected: WinProcessInfo, current: WinProcessInfo): boolean {
  return (
    expected.pid === current.pid &&
    expected.startedAt !== null &&
    expected.startedAt === current.startedAt &&
    expected.commandLine === current.commandLine &&
    expected.executablePath === current.executablePath
  )
}

function resolvePolicy(options: CreateLegacyGatewayRetirerOptions): RetirementPolicy {
  const expectedScript =
    options.expectedScript ?? path.join(path.dirname(GATEWAY_PATH), 'server.js')
  const expectedExecutable = options.expectedExecutable ?? process.execPath
  return {
    platform: options.platform ?? process.platform,
    expectedScriptPath: canonicalWindows(path.win32.normalize(expectedScript)),
    expectedExecutableBase: path.win32.basename(expectedExecutable).toLowerCase(),
    maxWaitMs: Math.max(0, options.maxWaitMs ?? 5000),
    pollIntervalMs: Math.max(1, options.pollIntervalMs ?? 100),
    probe: options.probe ?? {
      listeners: (port) => winPortListenerPids(port),
      read: (pid) => winProcessInfo(pid),
      terminate: (pid) => winKillPids([pid]).includes(String(pid)),
    },
    sleep:
      options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
  }
}

function probeRead(policy: RetirementPolicy, pid: number): WinProcessLookup {
  try {
    return policy.probe.read(pid)
  } catch (error) {
    return { state: 'unknown', detail: errorText(error) }
  }
}

/** Check that the reported PID is the OS listener for this port and carries legacy v3.0.6 argv identity. */
function candidateFailure(
  info: WinProcessInfo,
  pid: number,
  port: number,
  policy: RetirementPolicy,
  evidence: Record<string, unknown>,
): LegacyGatewayRetirement | null {
  evidence.parentPid = info.parentPid
  if (info.pid !== pid) {
    evidence.probe = 'cim_pid_mismatch'
    return failure(
      'legacy_probe_failed',
      'candidate process identity does not match the requested PID',
      evidence,
    )
  }
  if (info.startedAt === null) {
    return failure('legacy_probe_failed', 'legacy process start identity is unavailable', evidence)
  }
  const actualExe = path.win32.basename(info.executablePath).toLowerCase()
  evidence.executableMatched =
    Boolean(policy.expectedExecutableBase) && actualExe === policy.expectedExecutableBase
  if (!evidence.executableMatched) {
    return failure(
      'legacy_process_mismatch',
      'candidate executable does not belong to this plugin host',
      evidence,
    )
  }
  const commandLine = canonicalWindows(info.commandLine)
  const scriptMatched =
    Boolean(policy.expectedScriptPath) && commandLine.includes(policy.expectedScriptPath)
  const portMatched = new RegExp('(?:^|\\s)--port\\s+' + String(port) + '(?=\\s|$)').test(
    commandLine,
  )
  evidence.scriptMatched = scriptMatched
  evidence.portArgMatched = portMatched
  if (!scriptMatched) {
    return failure(
      'legacy_process_mismatch',
      'candidate command line is not this plugin legacy runtime server',
      evidence,
    )
  }
  if (!portMatched) {
    return failure(
      'legacy_process_mismatch',
      'candidate command line does not carry this Gateway port',
      evidence,
    )
  }
  return null
}

/** Only an absent creator or a later process reusing its PID proves this backend is orphaned. */
function creatorFailure(
  info: WinProcessInfo,
  policy: RetirementPolicy,
  evidence: Record<string, unknown>,
): LegacyGatewayRetirement | null {
  const parentPid = info.parentPid
  if (parentPid === null || parentPid <= 0 || parentPid === info.pid) {
    return failure('legacy_probe_failed', 'legacy creator PID is unavailable', evidence)
  }
  const parent = probeRead(policy, parentPid)
  if (parent.state === 'unknown') {
    evidence.parentProbe = parent.detail
    return failure(
      'legacy_probe_failed',
      'legacy creator identity is unavailable: ' + parent.detail,
      evidence,
    )
  }
  if (parent.state === 'found') {
    if (parent.info.pid !== parentPid || parent.info.startedAt === null) {
      return failure(
        'legacy_probe_failed',
        'legacy creator start identity is unavailable',
        evidence,
      )
    }
    if (info.startedAt !== null && parent.info.startedAt <= info.startedAt) {
      evidence.parentState = 'alive'
      return failure(
        'legacy_owner_alive',
        'legacy creator process ' + String(parentPid) + ' is still alive',
        evidence,
      )
    }
  }
  evidence.parentState = parent.state === 'absent' ? 'absent' : 'reused'
  return null
}

/** Confirm the original process generation is gone within a bounded wait; uncertain metadata never proves exit. */
async function confirmExit(
  original: WinProcessInfo,
  policy: RetirementPolicy,
  evidence: Record<string, unknown>,
  terminateReported: boolean,
): Promise<LegacyGatewayRetirement> {
  const maxPolls = Math.ceil(policy.maxWaitMs / policy.pollIntervalMs)
  let lastState: 'found' | 'unknown' = 'found'
  let lastDetail = ''
  for (let poll = 0; poll <= maxPolls; poll += 1) {
    if (poll > 0) await policy.sleep(policy.pollIntervalMs)
    const check = probeRead(policy, original.pid)
    if (check.state === 'absent')
      return { ok: true, pid: original.pid, alreadyExited: !terminateReported }
    if (check.state === 'unknown') {
      lastState = 'unknown'
      lastDetail = check.detail
      continue
    }
    lastState = 'found'
    // Only a different non-null start identity proves this PID now names a newer generation.
    // Missing CIM fields during termination must never be mistaken for exit.
    if (check.info.startedAt !== null && check.info.startedAt !== original.startedAt) {
      return { ok: true, pid: original.pid, alreadyExited: false }
    }
  }
  return failure(
    'legacy_reclaim_failed',
    'legacy process exit was not confirmed within ' + String(policy.maxWaitMs) + 'ms',
    { ...evidence, terminateReported, lastState, lastProbe: lastDetail },
  )
}

type CandidateIdentity =
  | { ok: true; pid: number; evidence: Record<string, unknown> }
  | { ok: false; failure: LegacyGatewayRetirement }

function identifyCandidate(
  port: number,
  health: Record<string, unknown>,
  policy: RetirementPolicy,
): CandidateIdentity {
  const wire = asRecord(health)
  const gateway = asRecord(wire.gateway)
  const ownerHost = typeof gateway.hostId === 'string' ? gateway.hostId.trim() : ''
  if (ownerHost) {
    return {
      ok: false,
      failure: failure(
        'legacy_identity_unavailable',
        'health names a current Gateway owner; it is not a legacy orphan',
        { port, ownerHost: ownerHost.slice(0, 80) },
      ),
    }
  }
  const pid = asRecord(wire.backend).pid
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) {
    return {
      ok: false,
      failure: failure(
        'legacy_identity_unavailable',
        'health has no verifiable legacy backend.pid',
        {
          port,
          healthKeys: Object.keys(wire).slice(0, 16),
        },
      ),
    }
  }
  const evidence: Record<string, unknown> = { pid, port }
  let listeners: unknown
  try {
    listeners = policy.probe.listeners(port)
  } catch (error) {
    evidence.error = errorText(error)
    return {
      ok: false,
      failure: failure(
        'legacy_probe_failed',
        'listener ownership probe failed: ' + errorText(error),
        evidence,
      ),
    }
  }
  if (!Array.isArray(listeners)) {
    return {
      ok: false,
      failure: failure(
        'legacy_probe_failed',
        'listener ownership probe returned an invalid result',
        evidence,
      ),
    }
  }
  if (!listeners.includes(pid)) {
    evidence.listenerMatched = false
    evidence.listenerCount = listeners.length
    return {
      ok: false,
      failure: failure(
        'legacy_process_mismatch',
        'legacy PID is not the OS listener on this port',
        evidence,
      ),
    }
  }
  evidence.listenerMatched = true
  return { ok: true, pid, evidence }
}

async function retireLegacyGateway(
  request: LegacyGatewayRequest,
  policy: RetirementPolicy,
): Promise<LegacyGatewayRetirement> {
  const { port, health } = request
  if (policy.platform !== 'win32') {
    return failure(
      'legacy_reclaim_unsupported',
      'legacy Gateway retirement requires the Windows process verifier',
      { port, platform: policy.platform },
    )
  }
  const identity = identifyCandidate(port, health, policy)
  if (!identity.ok) return identity.failure
  const { pid, evidence } = identity
  const first = probeRead(policy, pid)
  if (first.state === 'absent') return { ok: true, pid, alreadyExited: true }
  if (first.state === 'unknown') {
    evidence.probe = first.detail
    return failure(
      'legacy_probe_failed',
      'candidate process identity is unavailable: ' + first.detail,
      evidence,
    )
  }
  const original = first.info
  const mismatch = candidateFailure(original, pid, port, policy, evidence)
  if (mismatch) return mismatch
  const owned = creatorFailure(original, policy, evidence)
  if (owned) return owned
  const latest = probeRead(policy, pid)
  if (latest.state === 'absent') return { ok: true, pid, alreadyExited: true }
  if (latest.state === 'unknown') {
    evidence.probe = latest.detail
    return failure(
      'legacy_probe_failed',
      'candidate identity changed to unknown before termination: ' + latest.detail,
      evidence,
    )
  }
  if (!sameGeneration(original, latest.info)) {
    return failure(
      'legacy_process_mismatch',
      'legacy PID changed generation before termination',
      evidence,
    )
  }
  let terminateReported = false
  try {
    terminateReported = policy.probe.terminate(pid)
  } catch (error) {
    evidence.error = errorText(error)
  }
  return confirmExit(original, policy, evidence, terminateReported)
}

export function createLegacyGatewayRetirer(
  options: CreateLegacyGatewayRetirerOptions = {},
): LegacyGatewayRetirer {
  const policy = resolvePolicy(options)
  return (request) => retireLegacyGateway(request, policy)
}
