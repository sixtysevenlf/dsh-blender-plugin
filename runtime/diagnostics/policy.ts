/** Shared offline diagnostics limits: summary, trace and collect use the same values. */
export interface DiagnosticsPolicy {
  collectPerFileMaxBytes: number
  collectTotalMaxBytes: number
  summaryTailEvents: number
  summaryTailBytes: number
  rawTailBytes: number
}

export const DIAGNOSTICS_POLICY: DiagnosticsPolicy = Object.freeze({
  collectPerFileMaxBytes: 1048576,
  collectTotalMaxBytes: 10485760,
  summaryTailEvents: 50,
  summaryTailBytes: 65536,
  rawTailBytes: 65536,
})

export const COLLECT_PER_FILE_MAX_BYTES = DIAGNOSTICS_POLICY.collectPerFileMaxBytes
export const COLLECT_TOTAL_MAX_BYTES = DIAGNOSTICS_POLICY.collectTotalMaxBytes
export const SUMMARY_TAIL_EVENTS = DIAGNOSTICS_POLICY.summaryTailEvents
export const SUMMARY_TAIL_BYTES = DIAGNOSTICS_POLICY.summaryTailBytes
export const RAW_TAIL_BYTES = DIAGNOSTICS_POLICY.rawTailBytes

export const TRACE_DEFAULT_LIMIT = 500
export const TRACE_MAX_LIMIT = 5000
export const MANIFEST_SCHEMA_VERSION = 1

export const DIAGNOSTICS_OFFLINE_NOTICE =
  '离线快照，不含运行中进程内存指标/实时健康；不探测端口、不调用 Gateway、不上报'
export const TRACE_ROTATION_NOTE =
  '部分日志可能已被轮转（rotated）或截断（truncated），时间线可能不完整（incomplete）。'
export const BOOTSTRAP_RAW_NOTE =
  'bootstrap/emergency 文件为 raw 文本，未纳入结构化时间线（raw text, not parsed）。'
export const REGISTRATION_FAILED_NOTE =
  'host_rpc_registration_failed 事件无 requestId，不参与按 ID 时间线；请在 summary 或 collect 中查看。'
