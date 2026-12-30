import { asRecord, isRecord, text } from '../contracts/dynamic.js'
import { sanitizeRaw, sanitizeValueWithMeta } from '#shared/observability/redact.js'

const MAX_ISSUES = 8
const MAX_ADDON_LOGS = 5

function bounded(value: unknown, max = 300): string {
  return sanitizeRaw(value === undefined || value === null ? '' : value, max)
}

interface HostHealthView {
  present: boolean
  degraded: boolean
  issueCount: number
  issues: unknown[]
  errors: string[]
  log: Record<string, unknown>
  addonLogs: unknown[]
  status: string
}

function collectHostHealth(state: Record<string, unknown>): HostHealthView {
  const diag = asRecord(state.diagnostics)
  const health = asRecord(diag.health ?? state.health)
  const issues = Array.isArray(health.issues)
    ? health.issues
    : Array.isArray(state.issues)
      ? state.issues
      : Array.isArray(diag.issues)
        ? diag.issues
        : []
  const errors = (Array.isArray(diag.errors) ? diag.errors : [])
    .map((value) => bounded(value, 200).trim())
    .filter(Boolean)
  const log = asRecord(diag.log)
  const addonLogs = Array.isArray(diag.addonLogs) ? diag.addonLogs : []
  const rawStatus = (text(state.status) || text(health.status)).trim()
  const status = ['ready', 'not_ready', 'degraded'].includes(rawStatus) ? rawStatus : 'unknown'
  const issueError = issues.some((raw) => {
    const severity = asRecord(raw).severity
    return severity === 'error' || severity === 'warn'
  })
  const degraded =
    diag.degraded === true ||
    state.degraded === true ||
    health.degraded === true ||
    status === 'degraded' ||
    log.degraded === true ||
    addonLogs.some((raw) => asRecord(raw).degraded === true) ||
    errors.length > 0 ||
    issueError
  const present =
    diag.degraded !== undefined ||
    Array.isArray(diag.errors) ||
    issues.length > 0 ||
    log.file !== undefined ||
    log.dir !== undefined
  return {
    present,
    degraded,
    issueCount: issues.length > 0 ? issues.length : errors.length,
    issues,
    errors,
    log,
    addonLogs,
    status,
  }
}

function issueText(raw: unknown): string {
  const row = asRecord(raw)
  const code = bounded(row.code, 64).trim() || '?'
  const severity = bounded(row.severity, 16).trim() || '?'
  const source = bounded(row.source, 64).trim()
  const message = bounded(row.message, 300).trim()
  let line = '· [' + severity + '] ' + code + (source ? ' · source=' + source : '')
  if (message) line += ' · ' + message
  const evidence = row.evidence
  if (evidence !== undefined && evidence !== null) {
    const sanitized = sanitizeValueWithMeta(evidence).value
    if (!isRecord(sanitized) || Object.keys(sanitized).length > 0) {
      const serialized = JSON.stringify(sanitized)
      if (serialized) line += ' · evidence=' + sanitizeRaw(serialized, 300)
    }
  }
  return line
}

function issueLines(issues: unknown[]): string[] {
  const lines = ['问题：' + String(issues.length)]
  for (const raw of issues.slice(0, MAX_ISSUES)) lines.push(issueText(raw))
  if (issues.length > MAX_ISSUES)
    lines.push('· … 还有 ' + String(issues.length - MAX_ISSUES) + ' 条 issue')
  return lines
}

function checkedAtText(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value)
    if (Number.isFinite(date.getTime())) return String(value) + ' (' + date.toISOString() + ')'
  }
  const raw = bounded(value, 80).trim()
  return raw || 'unknown'
}

function logLines(diag: Record<string, unknown>): string[] {
  const log = asRecord(diag.log)
  const gatewayPath = bounded(log.file || log.dir, 240).trim()
  const parts = ['gateway=' + (gatewayPath || 'unknown')]
  for (const key of ['ready', 'degraded'] as const) {
    if (typeof log[key] === 'boolean') parts.push(key + '=' + String(log[key]))
  }
  const lastError = bounded(log.lastError, 200).trim()
  if (lastError) parts.push('lastError=' + lastError)
  const lines = ['日志：' + parts.join(' · ')]
  const addonLogs = Array.isArray(diag.addonLogs) ? diag.addonLogs : []
  for (const raw of addonLogs.slice(0, MAX_ADDON_LOGS)) {
    const row = asRecord(raw)
    const path = bounded(row.logPath || row.logDir, 240).trim() || 'unknown'
    const id = bounded(row.instanceId, 64).trim() || '?'
    let line = '  addon[' + id + ']=' + path
    if (typeof row.degraded === 'boolean') line += ' · degraded=' + String(row.degraded)
    const err = bounded(row.lastError, 200).trim()
    if (err) line += ' · lastError=' + err
    lines.push(line)
  }
  if (addonLogs.length > MAX_ADDON_LOGS)
    lines.push('  … 还有 ' + String(addonLogs.length - MAX_ADDON_LOGS) + ' 个 addon 日志')
  return lines
}

function metricSum(metrics: unknown[], name: string): number | undefined {
  let found = false
  let sum = 0
  for (const raw of metrics) {
    const entry = asRecord(raw)
    if (entry.name !== name || !Array.isArray(entry.values)) continue
    for (const item of entry.values) {
      const value = Number(asRecord(item).value)
      if (Number.isFinite(value)) {
        sum += value
        found = true
      }
    }
  }
  return found ? sum : undefined
}

function metricsLine(body: Record<string, unknown>, diag: Record<string, unknown>): string {
  const snap = asRecord(diag.metrics)
  const metrics = Array.isArray(snap.metrics) ? snap.metrics : null
  if (metrics) {
    const parts = [String(metrics.length) + ' 项']
    const collected = bounded(snap.collectedAt, 80).trim()
    if (collected) parts.push('collectedAt=' + collected)
    for (const name of [
      'dsh_gateway_http_requests_total',
      'dsh_gateway_http_inflight_requests',
      'dsh_gateway_addon_inflight',
      'dsh_gateway_queue_depth',
      'dsh_gateway_health_ready',
      'dsh_gateway_health_issues',
    ]) {
      const value = metricSum(metrics, name)
      if (value !== undefined) parts.push(name + '=' + String(value))
    }
    return '指标：' + parts.join(' · ')
  }
  const legacy = asRecord(body.metrics)
  const parts: string[] = []
  for (const key of ['calls', 'errors', 'timeouts', 'inflight']) {
    const value = legacy[key]
    if (typeof value === 'number' && Number.isFinite(value)) parts.push(key + '=' + String(value))
  }
  const lastCmd = bounded(legacy.lastCmd, 80).trim()
  if (lastCmd) parts.push('lastCmd=' + lastCmd)
  const kind = bounded(asRecord(legacy.lastDiagnosis).kind, 64).trim()
  if (kind) parts.push('lastDiagnosis=' + kind)
  if (parts.length) return '指标：' + parts.join(' · ')
  const keys = Object.keys(legacy)
  if (keys.length) return '指标：' + sanitizeRaw(JSON.stringify(legacy), 300)
  return '指标：unknown'
}

export interface FooterDiagnostics {
  degraded: boolean
  issues: number
  suffix: string
  detail: string
}

/** Footer diagnostics: null when host state has no degradation/issues (keeps legacy footer text). */
export function footerDiagnostics(state: unknown): FooterDiagnostics | null {
  if (!isRecord(state)) return null
  const view = collectHostHealth(state)
  if (!view.degraded && view.issueCount === 0) return null
  const parts: string[] = []
  if (view.issueCount > 0) parts.push('问题 ' + view.issueCount)
  if (view.degraded) parts.unshift('降级')
  const sample = view.errors.length
    ? view.errors
    : view.issues.map((raw) => bounded(asRecord(raw).message, 120).trim()).filter(Boolean)
  const detail =
    '诊断' +
    (view.degraded ? '降级' : '') +
    '（degraded=' +
    String(view.degraded) +
    ' · issues=' +
    String(view.issueCount) +
    '）' +
    (sample.length ? '：' + sample.slice(0, 3).join('；') : '')
  return {
    degraded: view.degraded,
    issues: view.issueCount,
    suffix: ' · ' + parts.join(' · '),
    detail: bounded(detail, 300),
  }
}

/** /blender status diagnostics lines from /host/state. */
export function hostDiagnosticsLines(state: unknown): string[] {
  if (!isRecord(state)) return []
  const view = collectHostHealth(state)
  const degraded = view.present || view.issueCount > 0 ? String(view.degraded) : 'unknown'
  const issues = view.present || view.issueCount > 0 ? String(view.issueCount) : 'unknown'
  const lines = ['诊断：degraded=' + degraded + ' · issues=' + issues]
  if (view.issues.length > 0) {
    const formatted = issueLines(view.issues)
    lines.push(formatted[0])
    for (const line of formatted.slice(1, 4)) lines.push('  ' + line)
  } else if (view.errors.length > 0) {
    for (const error of view.errors.slice(0, 3)) lines.push('  问题：' + error)
  }
  return lines
}

/** /blender doctor diagnostics lines from /doctor. */
export function doctorDiagnosticsLines(body: Record<string, unknown>): string[] {
  const readiness = asRecord(body.readiness)
  const diag = asRecord(body.diagnostics)
  const view = collectHostHealth(body)
  const readyRaw =
    typeof body.ready === 'boolean'
      ? body.ready
      : typeof readiness.ready === 'boolean'
        ? readiness.ready
        : undefined
  const readyText =
    readyRaw !== undefined
      ? String(readyRaw)
      : ['ready', 'not_ready', 'degraded'].includes(view.status)
        ? String(view.status === 'ready')
        : 'unknown'
  const lines = [
    '就绪：ready=' +
      readyText +
      ' · status=' +
      view.status +
      ' · degraded=' +
      String(view.degraded) +
      ' · checkedAt=' +
      checkedAtText(body.checkedAt ?? readiness.checkedAt),
  ]
  if (Array.isArray(body.issues)) lines.push(...issueLines(body.issues))
  else lines.push('问题：unknown')
  lines.push(...logLines(diag))
  lines.push(metricsLine(body, diag))
  return lines
}
