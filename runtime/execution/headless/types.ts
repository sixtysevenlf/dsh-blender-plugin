import type { RuntimePaths } from '../../app-context.js'
import type { AvailabilityFailure } from '../../core/availability.js'
import type { ChildProcess } from 'node:child_process'
import type { StageRecord } from '../../core/progress.js'
import type { StagingInfo } from '../../staging.js'
import type { ProcessSupervisor } from '../../capabilities/process-supervisor.js'

export interface HeadlessOpts {
  [k: string]: unknown
}

/** Structural queued-job view: keeps runtime/execution free of runtime/services imports. */
export interface HeadlessJobRecord {
  id: string
  kind: string
  params: Record<string, unknown>
}

export interface HeadlessJobResult {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  artifacts?: string[]
  parsed?: unknown
  error?: AvailabilityFailure
  stdoutCapture?: import('../capture.js').CaptureSummary
  stderrCapture?: import('../capture.js').CaptureSummary
  logCaptureFailures?: LogCaptureFailure[]
}

export interface HeadlessJobHandle {
  pid: number | null
  done: Promise<HeadlessJobResult>
  cancel: () => Promise<void>
}

export interface HeadlessJobStore {
  newId(): string
  put(record: object): void
  applyTransition(id: string, to: 'completed' | 'failed', meta: object): unknown
}

export interface SpawnedHandle {
  pid: number | null
  cancel: () => Promise<void>
}

export interface LogCaptureFailure {
  stream: 'stdout' | 'stderr' | 'logs'
  code: 'log_capture_failed'
  message: string
  at: number
}

export interface SpawnResult {
  so: string
  se: string
  exitCode: number | null
  signal: NodeJS.Signals | null
  spawnErr: Error | null
  timedOut: boolean
  canceled?: boolean
  stdoutCapture?: import('../capture.js').CaptureSummary
  stderrCapture?: import('../capture.js').CaptureSummary
  logCaptureFailures?: LogCaptureFailure[]
}

export interface HeadlessRunRec extends StageRecord {
  [k: string]: unknown
  pathWarnings: unknown[]
  artifacts: string[]
  logs: { stdout: string; stderr: string; stdoutWsl: string; stderrWsl: string } | null
  scriptStaging: StagingInfo | null
  child: ChildProcess | null
  pid: number | null | undefined
  logCaptureFailures?: LogCaptureFailure[]
}

export interface HeadlessDeps {
  kernelBootstrap: string
  paths: RuntimePaths
  blenderExe: string | null
  HERE: string
  LEDGER: string
  SESSION_NAME: string
  dumpResult: (
    obj: unknown,
    runId?: string,
  ) => { path: string | null; bytes: number; error?: string }
  ledgerAppend: (rec: Record<string, unknown>) => void
  metrics: { headlessRuns: number; lastHeadlessMs?: number | null; [k: string]: unknown }
  pyImportExpr: (addr: string) => string
  readScriptPath: (p: unknown) => { win: string; wsl: string }
  /** Minimal JobStore view; keeps the execution layer free of a services import. */
  jobStore?: HeadlessJobStore
  supervisor?: ProcessSupervisor
}

export interface ScriptFileInfo {
  given: string
  resolved: string
  bytes: number
  auto_from_file: boolean
}

export interface PreparedHeadless {
  kernelBootstrap: string
  paths: RuntimePaths
  blenderExe: string | null
  opts: HeadlessOpts
  outdirArg: string | null
  outdirWsl: string | null
  outdirWin: string
  scriptFileInfo: ScriptFileInfo | null
  fileOpt: string | undefined
  fileLooksPython: boolean
  inputFileInfo: unknown
  script: string
  mods: unknown[]
  shotsSpec: Record<string, unknown> | null
  shotsWanted: boolean
  engineMode: string
  gpuOff: boolean
  gpuManual: boolean
  runId: string
  envPairs: Record<string, string | null>
  envOpt: Record<string, unknown> | null
  exp: Record<string, unknown> | null
  pre: string
  gpuPre: string
  timeoutMs: number
  supervisor?: ProcessSupervisor
}
