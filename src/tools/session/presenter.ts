/** blender_session 的呈现层：会话列表、动作回执、status/doctor 摘要。 */
import { asRecord, isRecord, text } from '../../contracts/dynamic.js'
import { sanitizeRaw, sanitizeValueWithMeta } from '#shared/observability/redact.js'
import type { SessionRow } from '../shared/session.js'

const LF = String.fromCharCode(10)
const CLIP = 6000
const MAX_ISSUES = 8
const ISSUE_TEXT_MAX = 300
const MAX_ADDON_LOGS = 5

type ReadinessState = 'ready' | 'not_ready' | 'unknown'
interface TypedReadiness {
  state: ReadinessState
  reason?: string
}

function clip(v: unknown, max = CLIP): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > max ? s.slice(0, max) + ' …' : s
}

function bounded(value: unknown, max = ISSUE_TEXT_MAX): string {
  return sanitizeRaw(value === undefined || value === null ? '' : value, max)
}

function reasonOf(record: Record<string, unknown>): string | undefined {
  for (const key of ['error', 'root_cause', 'message', 'reason']) {
    const value = bounded(record[key], 200).trim()
    if (value) return value
  }
  const evidence = asRecord(record.evidence)
  for (const key of ['error', 'reason', 'message']) {
    const value = bounded(evidence[key], 200).trim()
    if (value) return value
  }
  return undefined
}

/** Typed readiness: objects are inspected by meaning, never by JS truthiness. */
function typedFlag(value: unknown, keys: string[]): TypedReadiness {
  if (typeof value === 'boolean') return { state: value ? 'ready' : 'not_ready' }
  if (!isRecord(value)) return { state: 'unknown' }
  for (const key of keys) {
    if (value[key] === true) return { state: 'ready' }
    if (value[key] === false) return { state: 'not_ready', reason: reasonOf(value) ?? 'unknown' }
  }
  return { state: 'unknown' }
}

function readinessWord(state: ReadinessState): string {
  return state === 'ready' ? 'ready' : state === 'not_ready' ? 'not ready' : 'unknown'
}

function checkedAtText(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value)
    if (Number.isFinite(date.getTime())) return String(value) + ' (' + date.toISOString() + ')'
  }
  const raw = bounded(value, 80).trim()
  return raw || 'unknown'
}

function issueLine(raw: unknown): string {
  const row = asRecord(raw)
  const code = bounded(row.code, 64).trim() || '?'
  const severity = bounded(row.severity, 16).trim() || '?'
  const source = bounded(row.source, 64).trim()
  const message = bounded(row.message, ISSUE_TEXT_MAX).trim()
  let line = '· [' + severity + '] ' + code + (source ? ' · source=' + source : '')
  if (message) line += ' · ' + message
  const evidence = row.evidence
  if (evidence !== undefined && evidence !== null) {
    const sanitized = sanitizeValueWithMeta(evidence).value
    if (!isRecord(sanitized) || Object.keys(sanitized).length > 0) {
      const serialized = JSON.stringify(sanitized)
      if (serialized) line += ' · evidence=' + sanitizeRaw(serialized, ISSUE_TEXT_MAX)
    }
  }
  return line
}

function issueLines(issues: unknown[]): string[] {
  const lines = ['issues   ' + String(issues.length)]
  for (const raw of issues.slice(0, MAX_ISSUES)) lines.push(issueLine(raw))
  if (issues.length > MAX_ISSUES)
    lines.push('· … 还有 ' + String(issues.length - MAX_ISSUES) + ' 条 issue')
  return lines
}

function healthLines(body: Record<string, unknown>, readiness: Record<string, unknown>): string[] {
  const readyRaw =
    typeof body.ready === 'boolean'
      ? body.ready
      : typeof readiness.ready === 'boolean'
        ? readiness.ready
        : undefined
  const rawStatus = (text(body.status) || text(readiness.status)).trim()
  const status = ['ready', 'not_ready', 'degraded'].includes(rawStatus)
    ? rawStatus
    : readyRaw === true
      ? 'ready'
      : readyRaw === false
        ? 'not_ready'
        : 'unknown'
  const readyText =
    readyRaw !== undefined
      ? String(readyRaw)
      : status === 'unknown'
        ? 'unknown'
        : String(status === 'ready')
  const issues = Array.isArray(body.issues)
    ? body.issues
    : Array.isArray(readiness.issues)
      ? readiness.issues
      : null
  const diag = asRecord(body.diagnostics)
  const log = asRecord(diag.log)
  const addonLogs = Array.isArray(diag.addonLogs) ? diag.addonLogs : []
  const explicitDegraded =
    body.degraded === true ||
    readiness.degraded === true ||
    diag.degraded === true ||
    log.degraded === true ||
    addonLogs.some((item) => asRecord(item).degraded === true)
  const errorIssue = Array.isArray(issues)
    ? issues.some((item) => {
        const severity = asRecord(item).severity
        return severity === 'error' || severity === 'warn'
      })
    : false
  const degraded =
    explicitDegraded ||
    status === 'degraded' ||
    (Array.isArray(issues) && issues.length > 0 && errorIssue)
      ? 'true'
      : status === 'unknown' && !Array.isArray(issues)
        ? 'unknown'
        : 'false'
  const lines = [
    'ready    ready=' +
      readyText +
      ' · status=' +
      status +
      ' · degraded=' +
      degraded +
      ' · checkedAt=' +
      checkedAtText(body.checkedAt ?? readiness.checkedAt),
  ]
  lines.push(...(issues ? issueLines(issues) : ['issues   unknown']))
  return lines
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
  const lines = ['logs     ' + parts.join(' · ')]
  const addonLogs = Array.isArray(diag.addonLogs) ? diag.addonLogs : []
  for (const raw of addonLogs.slice(0, MAX_ADDON_LOGS)) {
    const row = asRecord(raw)
    const path = bounded(row.logPath || row.logDir, 240).trim() || 'unknown'
    const id = bounded(row.instanceId, 64).trim() || '?'
    let line = '         addon[' + id + ']=' + path
    if (typeof row.degraded === 'boolean') line += ' · degraded=' + String(row.degraded)
    const err = bounded(row.lastError, 200).trim()
    if (err) line += ' · lastError=' + err
    lines.push(line)
  }
  if (addonLogs.length > MAX_ADDON_LOGS)
    lines.push('         … 还有 ' + String(addonLogs.length - MAX_ADDON_LOGS) + ' 个 addon 日志')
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
    return 'metrics  ' + parts.join(' · ')
  }
  const legacy = asRecord(body.metrics)
  const parts: string[] = []
  for (const key of ['calls', 'errors', 'timeouts', 'inflight']) {
    const value = legacy[key]
    if (typeof value === 'number' && Number.isFinite(value)) parts.push(key + '=' + String(value))
  }
  const lastCmd = bounded(legacy.lastCmd, 80).trim()
  if (lastCmd) parts.push('lastCmd=' + lastCmd)
  const diagnosis = asRecord(legacy.lastDiagnosis)
  const kind = bounded(diagnosis.kind, 64).trim()
  if (kind) parts.push('lastDiagnosis=' + kind)
  if (parts.length) return 'metrics  ' + parts.join(' · ')
  const keys = Object.keys(legacy)
  if (keys.length) return 'metrics  ' + sanitizeRaw(JSON.stringify(legacy), ISSUE_TEXT_MAX)
  return 'metrics  unknown'
}

export function formatSessionList(sessions: SessionRow[]): string {
  if (!sessions.length)
    return (
      'SESSION list · 0 个会话' +
      LF +
      '没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），' +
      '或经用户同意 action=start kind=virtual-gui。'
    )
  const lines = ['SESSION list · ' + String(sessions.length) + ' 个会话']
  for (const s of sessions) {
    const agents = Array.isArray(s.agents) ? s.agents.length : 0
    lines.push(
      '· ' +
        text(s.id) +
        ' · ' +
        text(s.kind) +
        ' · ' +
        text(s.status) +
        ' · instance=' +
        text(s.instanceId || '-') +
        ' · owner=' +
        text(asRecord(s.owner).agentId || '-') +
        ' · agents=' +
        String(agents) +
        (s.paused ? ' · PAUSED(human)' : '') +
        (s.humanModified ? ' · human_modified' : ''),
    )
  }
  return lines.join(LF)
}

export function formatSessionResult(action: string, body: Record<string, unknown>): string {
  const s = asRecord(body.session)
  const head = 'SESSION ' + action + ' ok'
  if (action === 'grants') return head + LF + clip(body.grants ?? [])
  if (action === 'presence') return head + LF + clip(body.presence ?? body.sessions ?? [])
  if (
    action === 'attach' ||
    action === 'claim' ||
    action === 'start' ||
    action === 'stop' ||
    action === 'detach' ||
    action === 'release'
  )
    return (
      head +
      (s.id
        ? LF +
          'session=' +
          text(s.id) +
          ' · kind=' +
          text(s.kind) +
          ' · status=' +
          text(s.status) +
          ' · instance=' +
          text(s.instanceId || '-') +
          ' · owner=' +
          text(asRecord(s.owner).agentId || '-')
        : LF + clip(body))
    )
  if (action === 'grant') return head + LF + clip(body.grant ?? body.grants ?? body)
  if (action === 'revoke') {
    if (Array.isArray(body.revoked))
      return (
        head + (body.revoked.length ? LF + clip({ revoked: body.revoked }) : ' · 未找到该 grant')
      )
    return head + (body.revoked === false ? ' · 未找到该 grant' : '')
  }
  const rest: Record<string, unknown> = {}
  for (const k of Object.keys(body)) if (k !== 'ok') rest[k] = body[k]
  return head + (Object.keys(rest).length ? LF + clip(rest) : '')
}

export function formatStatus(body: Record<string, unknown>, sessions: SessionRow[]): string {
  const readiness = asRecord(body.readiness)
  const addon = asRecord(readiness.addon)
  const vg = asRecord(body.virtualGui)
  const diag = asRecord(body.diagnostics)
  const gw = typedFlag(readiness.gateway, ['live', 'ok'])
  const addonView = typedFlag(readiness.addon, ['connected', 'ok'])
  const bpy = typedFlag(readiness.bpy, ['ok'])
  const lines = ['SESSION status']
  lines.push(
    'gateway  ' +
      (gw.state === 'ready' ? 'up' : gw.state === 'not_ready' ? 'down' : 'unknown') +
      (gw.reason ? ' · ' + gw.reason : '') +
      (body.running ? ' · backend running' : ''),
  )
  lines.push(
    'addon    ' +
      (addonView.state === 'ready'
        ? 'connected'
        : addonView.state === 'not_ready'
          ? 'disconnected'
          : 'unknown') +
      ' · ready_instances=' +
      String(addon.ready_instances ?? 0) +
      (addonView.reason ? ' · ' + addonView.reason : '') +
      (addon.instanceId ? ' · instance=' + text(addon.instanceId) : '') +
      (addon.kind ? ' · kind=' + text(addon.kind) : '') +
      (addon.handshake_error ? ' · handshake_error=' + text(addon.handshake_error) : ''),
  )
  lines.push('bpy      ' + readinessWord(bpy.state) + (bpy.reason ? ' · ' + bpy.reason : ''))
  lines.push(...healthLines(body, readiness))
  lines.push(...logLines(diag))
  lines.push(metricsLine(body, diag))
  if (body.addonError) lines.push('addonError ' + text(body.addonError))
  if (vg.enabled !== undefined)
    lines.push(
      'virtual-gui ' +
        (vg.enabled ? 'enabled' : 'disabled') +
        (vg.ready ? ' · ready' : '') +
        (vg.preview ? ' · preview-only' : '') +
        (vg.reason ? ' · reason=' + text(vg.reason) : ''),
    )
  lines.push(formatSessionList(sessions))
  return lines.join(LF)
}

export function formatDoctor(body: Record<string, unknown>): string {
  const readiness = asRecord(body.readiness)
  const diag = asRecord(body.diagnostics)
  const bpy = typedFlag(readiness.bpy, ['ok'])
  const lines = [
    'SESSION doctor · ok=' +
      String(body.ok === true) +
      (body.kind ? ' · kind=' + text(body.kind) : '') +
      (body.protocol !== undefined ? ' · protocol=' + text(body.protocol) : ''),
  ]
  if (body.root_cause) lines.push('root_cause: ' + text(body.root_cause))
  if (body.fix) lines.push('fix: ' + text(body.fix))
  if (bpy.state !== 'unknown')
    lines.push('bpy      ' + readinessWord(bpy.state) + (bpy.reason ? ' · ' + bpy.reason : ''))
  lines.push(...healthLines(body, readiness))
  lines.push(...logLines(diag))
  lines.push(metricsLine(body, diag))
  const checks = body.checks
  if (Array.isArray(checks)) {
    for (const c of checks) {
      const row = asRecord(c)
      lines.push(
        '· ' +
          text(row.name || row.id || '?') +
          ' ' +
          (row.ok === false ? 'FAIL' : 'ok') +
          (row.detail ? ' · ' + text(row.detail) : ''),
      )
    }
  }
  const vg = asRecord(body.virtualGui)
  if (vg.enabled !== undefined)
    lines.push(
      'virtual-gui ' +
        (vg.enabled ? 'enabled' : 'disabled') +
        (vg.ready ? ' · ready' : '') +
        (vg.reason ? ' · reason=' + text(vg.reason) : ''),
    )
  if (!checks && !body.root_cause) lines.push(clip(body))
  return lines.join(LF)
}

export function sessionHelp(): string {
  return [
    'blender_session 动作（会话生命周期与归属；不含 Gateway 运维）：',
    '  list | status | doctor | attach | claim | detach | release',
    '  grant / revoke / grants（写权限 scope：exclusive | collection:名 | prefix:名 | object:名）',
    '  pause / resume（只有人类能暂停；agent 调用返回 human_action_required）',
    '  mark_read（清掉 human_modified 冲突）| presence | heartbeat',
    '  start / stop（只作用 virtual-gui；start 需人类先在 Blender Presence 面板允许，默认不允许）',
    '  txn（子动作 op=snapshot|restore|list|prune|mark|revert|marks|drop|help；写快照/回滚需 exclusive grant）',
    '旧工具迁移：blender_viewport → blender_session（status/doctor）+ blender_see；blender_rt_txn → blender_session action=txn。',
  ].join(LF)
}

export function isSessionRow(v: unknown): boolean {
  const r = asRecord(v)
  return isRecord(r) && typeof r.id === 'string'
}
