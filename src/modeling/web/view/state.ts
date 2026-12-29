import type {
  ModelingReadSnapshot,
  ModelingReadStaleReason,
  ModelingReadTaskStatus,
} from '../host-read-transport-contract.js'

export type TaskViewPhase = 'loading' | 'live' | 'reconnecting' | 'unavailable'

export interface TaskViewState {
  sessionId: string | null
  profileKey: string
  phase: TaskViewPhase
  snapshot: ModelingReadSnapshot | null
  lastSuccessAt: number | null
  error: string | null
}

export interface FlatTaskNode {
  node: Record<string, unknown>
  depth: number
}

export interface EvidenceRow {
  id: string
  kind: string
  ref: string
  fresh: boolean
  staleReasons: string
  coverage: string
  owner: string
  ruleVersion: string
  acceptanceVersion: string
}

export interface ReopenEventRow {
  seq: number
  taskId: string
  reason: string
  actor: string
  at: number
}

const STATUS_LABELS: Record<ModelingReadTaskStatus, string> = {
  done: '已完成',
  stale_done: '已过期',
  blocked: '阻塞',
  needs_recovery: '待恢复',
  in_progress: '进行中',
  pending: '待处理',
}

const STATUS_COLORS: Record<ModelingReadTaskStatus, { color: string; background: string }> = {
  done: { color: '#1a7f37', background: 'rgba(26,127,55,.12)' },
  stale_done: { color: '#9a6700', background: 'rgba(210,153,34,.14)' },
  blocked: { color: '#cf222e', background: 'rgba(207,34,46,.12)' },
  needs_recovery: { color: '#9a6700', background: 'rgba(210,153,34,.14)' },
  in_progress: { color: '#4C8DFF', background: 'rgba(76,141,255,.12)' },
  pending: { color: '#6e7781', background: 'rgba(110,119,129,.12)' },
}

const STALE_REASON_LABELS: Record<ModelingReadStaleReason, string> = {
  'acceptance-version': '验收版本变化',
  'resource-revision': '资源修订变化',
  'resource-unavailable': '资源不可用',
  'rule-version': '规则版本变化',
  'evidence-missing': '缺少证据',
  'coverage-incomplete': '覆盖不完整',
  reopened: '已重开',
  blocked: '阻塞',
  'needs-recovery': '待恢复',
  'children-not-fresh': '子任务未新鲜',
}

type DeliveryStatusKey = 'blocked' | 'deferred' | 'released'

const DELIVERY_STATUS_LABELS: Record<DeliveryStatusKey, string> = {
  blocked: '阻断',
  deferred: '暂缓',
  released: '已放行',
}

const DELIVERY_VERDICT_LABELS: Record<string, string> = {
  pass: '通过',
  fail: '不通过',
  degraded: '降级',
  unavailable: '不可用',
}

const DELIVERY_REASON_LABELS: Record<string, string> = {
  'delivery-no-tasks': '没有任务',
  'delivery-context-missing': '缺少交付上下文',
  'delivery-evidence-missing': '缺少评估证据',
  'evaluation-delivery-blocked': '评估判定阻断',
  'evaluation-delivery-deferred': '评估判定暂缓',
  'evaluation-invalid': '评估记录无效',
  'evaluation-untrusted-claim': '评估含未受信声明',
  'evaluation-source-missing': '缺少评估来源',
  'high-risk-policy-unapproved': '高风险策略未批准',
  'high-risk-version-mismatch': '高风险规则版本不匹配',
  'high-risk-accepted': '高风险已接受',
  'high-risk-unaccepted': '高风险未接受',
  'coverage-incomplete': '覆盖不完整',
  'coverage-degraded': '覆盖降级',
  'required-rule-missing': '缺少必需规则',
  'required-coverage-missing': '缺少必需覆盖',
  'rule-conflict': '规则结果冲突',
  'rule-version-mismatch': '规则版本不匹配',
  'verdict-mismatch': '判定不一致',
  'declaration-conflict': '例外声明冲突',
  'declaration-pending': '声明待确认',
  'exception-stale': '例外已过期',
  'geometry-mismatch': '几何摘要不一致',
  'classification-unknown': '风险分类未知',
  'finding-unresolved': '缺陷未解决',
  'task-mismatch': '任务不匹配',
  'acceptance-version-mismatch': '验收版本不匹配',
  'evidence-binding-mismatch': '证据绑定不匹配',
  'evidence-stale': '证据已过期',
  'resource-revision-mismatch': '资源修订不匹配',
  'decision-source-not-provided': '未提供决定来源',
  'decision-source-unavailable': '决定来源不可用',
  'decision-binding-mismatch': '决定绑定不匹配',
  'decision-invalid': '决定无效',
  'decision-unavailable': '决定不可用',
  'decision-expired': '决定已过期',
  'decision-untrusted': '决定未受信',
}

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function safeText(value: unknown, max = 240): string {
  if (value === null || value === undefined) return ''
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    return ''
  }
  const raw = String(value)
  let out = ''
  for (let index = 0; index < raw.length && out.length < max; index += 1) {
    const code = raw.charCodeAt(index)
    if ((code < 0x20 && code !== 0x0a && code !== 0x09) || code === 0x7f) continue
    out += raw.charAt(index)
  }
  return out.length < raw.length && max > 1 ? out.slice(0, max - 1) + '…' : out
}

export function initialTaskViewState(profileKey = ''): TaskViewState {
  return {
    sessionId: null,
    profileKey,
    phase: 'loading',
    snapshot: null,
    lastSuccessAt: null,
    error: null,
  }
}

export function phaseLabel(phase: TaskViewPhase): string {
  if (phase === 'live') return '只读 · 实时'
  if (phase === 'loading') return '正在加载…'
  if (phase === 'reconnecting') return '暂不可用 · 正在重新连接…'
  return '暂不可用'
}

export function formatTaskTime(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—'
  try {
    return new Date(ms).toLocaleTimeString()
  } catch {
    return '—'
  }
}

export function taskStatusLabel(status: unknown): string {
  const key = typeof status === 'string' ? status : ''
  return Object.hasOwn(STATUS_LABELS, key)
    ? STATUS_LABELS[key as ModelingReadTaskStatus]
    : safeText(status) || '未知状态'
}

export function taskStatusColors(status: unknown): { color: string; background: string } {
  const key = typeof status === 'string' ? status : ''
  return Object.hasOwn(STATUS_COLORS, key)
    ? STATUS_COLORS[key as ModelingReadTaskStatus]
    : { color: '#6e7781', background: 'rgba(110,119,129,.12)' }
}

export function staleReasonLabel(reason: unknown): string {
  const key = typeof reason === 'string' ? reason : ''
  return Object.hasOwn(STALE_REASON_LABELS, key)
    ? STALE_REASON_LABELS[key as ModelingReadStaleReason]
    : safeText(reason, 60)
}

export function staleReasonsText(reasons: unknown): string {
  if (!Array.isArray(reasons)) return ''
  return reasons
    .map((reason) => staleReasonLabel(reason))
    .filter(Boolean)
    .join('、')
}

function deliveryStatusKey(value: unknown): DeliveryStatusKey | null {
  return value === 'blocked' || value === 'deferred' || value === 'released' ? value : null
}

function deliveryReasonLabel(reason: unknown): string {
  const key = typeof reason === 'string' ? reason : ''
  if (Object.hasOwn(DELIVERY_REASON_LABELS, key)) return DELIVERY_REASON_LABELS[key]
  if (Object.hasOwn(STALE_REASON_LABELS, key)) {
    return STALE_REASON_LABELS[key as ModelingReadStaleReason]
  }
  return key ? '其它原因' : ''
}

export function deliveryReasonsText(reasons: unknown, max = 4): string {
  if (!Array.isArray(reasons)) return ''
  const seen = new Set<string>()
  const labels: string[] = []
  for (const raw of reasons) {
    const label = deliveryReasonLabel(raw)
    if (!label || seen.has(label)) continue
    seen.add(label)
    labels.push(label)
    if (labels.length >= max) break
  }
  return labels.join('、')
}

const SAFE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/

function safeCode(value: unknown, max = 60): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!SAFE_CODE_RE.test(trimmed)) return ''
  return trimmed.length > max ? trimmed.slice(0, max - 1) + '…' : trimmed
}

function uniqueCodes(values: unknown, max = 3): string[] {
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    const code = safeCode(raw)
    if (!code || seen.has(code)) continue
    seen.add(code)
    out.push(code)
    if (out.length >= max) break
  }
  return out
}

export interface DeliveryGateRow {
  status: DeliveryStatusKey
  statusLabel: string
  clean: boolean
  counts: string
  reasons: string
}

function consistentRelease(value: Record<string, unknown>): boolean {
  if (typeof value.clean !== 'boolean' || !Array.isArray(value.reasons)) return false
  return value.clean
    ? value.reasons.length === 0
    : value.reasons.every((reason) => reason === 'high-risk-accepted')
}

function credibleReleasedNode(delivery: Record<string, unknown>): boolean {
  if (!consistentRelease(delivery)) return false
  if (delivery.verdictState !== 'pass' && !(delivery.verdictState === 'fail' && !delivery.clean))
    return false
  return ['missingRules', 'missingCoverage', 'coverageGaps'].every((key) => {
    const list = delivery[key]
    return list === undefined || (Array.isArray(list) && list.length === 0)
  })
}

export function deliveryGateRow(snapshot: unknown): DeliveryGateRow | null {
  const gate = readRecord(readRecord(snapshot).deliveryGate)
  const status = deliveryStatusKey(gate.status)
  if (status === null) return null
  if (
    status === 'released' &&
    (!consistentRelease(gate) ||
      typeof gate.taskCount !== 'number' ||
      !Number.isSafeInteger(gate.taskCount) ||
      gate.taskCount < 1 ||
      gate.releasedCount !== gate.taskCount ||
      gate.blockedCount !== 0 ||
      gate.deferredCount !== 0)
  )
    return null
  const count = (key: string): number => {
    const value = gate[key]
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  }
  const counts =
    '任务 ' +
    count('taskCount') +
    ' · 放行 ' +
    count('releasedCount') +
    ' · 阻断 ' +
    count('blockedCount') +
    ' · 暂缓 ' +
    count('deferredCount')
  return {
    status,
    statusLabel: DELIVERY_STATUS_LABELS[status],
    clean: gate.clean === true,
    counts,
    reasons: deliveryReasonsText(gate.reasons),
  }
}

export function nodeDeliveryGapText(node: unknown, live = true): string {
  const delivery = readRecord(readRecord(node).delivery)
  const status = deliveryStatusKey(delivery.status)
  if (status === null) return ''
  if (status === 'released' && !credibleReleasedNode(delivery)) return '交付记录不一致，需重新核验'
  const statusLabel = DELIVERY_STATUS_LABELS[status]
  const parts: string[] = ['交付：' + (live ? statusLabel : '上次记录 · ' + statusLabel)]
  if (status === 'released' && delivery.clean !== true) parts.push('未洁净')
  const verdict = typeof delivery.verdictState === 'string' ? delivery.verdictState : ''
  if (Object.hasOwn(DELIVERY_VERDICT_LABELS, verdict)) {
    parts.push('判定 ' + DELIVERY_VERDICT_LABELS[verdict])
  }
  const gaps: string[] = []
  const missingRules = uniqueCodes(delivery.missingRules)
  if (missingRules.length) gaps.push('缺少规则 ' + missingRules.join('、'))
  const missingCoverage = uniqueCodes(delivery.missingCoverage)
  if (missingCoverage.length) gaps.push('缺少覆盖 ' + missingCoverage.join('、'))
  const rawGaps = Array.isArray(delivery.coverageGaps) ? delivery.coverageGaps : []
  const shownGaps: string[] = []
  for (const raw of rawGaps.slice(0, 3)) {
    const gap = readRecord(raw)
    const domain = safeCode(gap.domain, 40)
    const reason = safeCode(gap.reason, 60)
    if (!domain && !reason) continue
    shownGaps.push(domain && reason ? domain + '（' + reason + '）' : domain || reason)
  }
  if (shownGaps.length) gaps.push('缺口 ' + shownGaps.join('、'))
  if (gaps.length) parts.push(gaps.join('；'))
  const reasons = deliveryReasonsText(delivery.reasons)
  if (reasons) parts.push('原因 ' + reasons)
  return parts.join(' · ')
}

export function deliveryStatusColors(
  status: unknown,
  clean: boolean,
): { color: string; background: string } {
  const key = deliveryStatusKey(status)
  if (key === 'blocked') return { color: '#cf222e', background: 'rgba(207,34,46,.12)' }
  if (key === 'released' && clean) return { color: '#1a7f37', background: 'rgba(26,127,55,.12)' }
  return { color: '#9a6700', background: 'rgba(210,153,34,.14)' }
}

export function actorText(actor: unknown): string {
  const record = readRecord(actor)
  const id = safeText(record.id, 64)
  const role =
    record.role === 'main' ? '主任务' : record.role === 'sub' ? '子任务' : safeText(record.role, 16)
  if (!id && !role) return '未记录'
  return role ? role + ' ' + id : id
}

export function nodeGoalText(node: unknown): string {
  const acceptance = readRecord(readRecord(node).acceptance)
  const requirements = readRecord(acceptance.requirements)
  const goal = safeText(requirements.goal, 400)
  return goal || safeText(acceptance.sourceText, 400)
}

export function nodeAcceptanceText(node: unknown): string {
  const acceptance = readRecord(readRecord(node).acceptance)
  const version = typeof acceptance.version === 'number' ? acceptance.version : null
  const source =
    acceptance.source === 'user-request'
      ? '用户要求'
      : acceptance.source === 'main-decision'
        ? '主决策'
        : ''
  const requirements = readRecord(acceptance.requirements)
  const criteria = Array.isArray(acceptance.criteria)
    ? acceptance.criteria.map((item) => safeText(item, 120)).filter(Boolean)
    : []
  const summary = criteria.length
    ? criteria.join('；')
    : safeText(requirements.acceptance, 240) || safeText(acceptance.reason, 240)
  const parts: string[] = []
  if (version !== null) parts.push('验收 v' + version)
  if (source) parts.push(source)
  if (summary) parts.push(summary)
  return parts.join(' · ') || '未记录验收'
}

export function nodeBlockerText(node: unknown): string {
  const record = readRecord(node)
  const blockers = readRecord(record.blockers)
  const parts: string[] = []
  if (blockers.blocked === true || record.blocked === true) {
    const reason = safeText(blockers.blockedReason, 240)
    parts.push('阻塞' + (reason ? '：' + reason : ''))
  }
  if (blockers.needsRecovery === true || record.needsRecovery === true) {
    const reason = safeText(blockers.recoveryReason, 240)
    parts.push('待恢复' + (reason ? '：' + reason : ''))
  }
  const dependsOn = Array.isArray(blockers.dependsOn)
    ? blockers.dependsOn.map((item) => safeText(item, 80)).filter(Boolean)
    : []
  if (dependsOn.length) parts.push('依赖：' + dependsOn.join('、'))
  const unmet = Array.isArray(blockers.unmetChildren)
    ? blockers.unmetChildren.map((item) => safeText(item, 80)).filter(Boolean)
    : []
  if (unmet.length) parts.push('未满足子任务：' + unmet.join('、'))
  const reasons = staleReasonsText(blockers.staleReasons)
  if (reasons) parts.push('原因：' + reasons)
  return parts.join(' · ')
}

export function nodeReopenText(node: unknown): string {
  const reopened = readRecord(readRecord(node).reopened)
  if (reopened.seq === undefined && reopened.reason === undefined) return ''
  const reason = safeText(reopened.reason, 240)
  return '已重开' + (reason ? '：' + reason : '') + ' · ' + actorText(reopened.actor)
}

export function reopenEventRows(events: unknown): ReopenEventRow[] {
  if (!Array.isArray(events)) return []
  const seen = new Set<string>()
  const rows: ReopenEventRow[] = []
  for (const raw of events) {
    const event = readRecord(raw)
    if (event.type !== 'task/reopened') continue
    const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : null
    if (seq === null) continue
    const key = typeof event.id === 'string' && event.id ? event.id : 'seq:' + seq
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({
      seq,
      taskId: safeText(event.taskId, 80),
      reason: safeText(event.reason, 240),
      actor: actorText(event.actor),
      at: typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : 0,
    })
  }
  rows.sort((left, right) => left.seq - right.seq)
  return rows
}

export function evidenceRows(node: unknown): EvidenceRow[] {
  const evidence = readRecord(node).evidence
  if (!Array.isArray(evidence)) return []
  const rows: EvidenceRow[] = []
  for (const raw of evidence) {
    const item = readRecord(raw)
    rows.push({
      id: safeText(item.id, 80),
      kind: safeText(item.kind, 40) || '证据',
      ref: safeText(item.ref, 200),
      fresh: item.fresh === true,
      staleReasons: staleReasonsText(item.staleReasons),
      coverage: safeText(item.coverage, 24),
      owner: item.submittedBy ? actorText(item.submittedBy) : '未记录提交者',
      ruleVersion: safeText(item.ruleVersion, 60),
      acceptanceVersion:
        typeof item.acceptanceVersion === 'number' ? String(item.acceptanceVersion) : '',
    })
  }
  return rows
}

export function flattenTaskTree(tree: unknown): FlatTaskNode[] {
  const out: FlatTaskNode[] = []
  const walk = (nodes: unknown, depth: number): void => {
    if (!Array.isArray(nodes) || depth > 32) return
    for (const raw of nodes) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
      const node = raw as Record<string, unknown>
      out.push({ node, depth })
      walk(node.children, depth + 1)
    }
  }
  walk(tree, 0)
  return out
}

export function summaryText(snapshot: unknown): string {
  const summary = readRecord(readRecord(snapshot).summary)
  const count = (key: string): number => {
    const value = summary[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  }
  return (
    '节点 ' +
    count('taskCount') +
    ' · 完成 ' +
    count('doneCount') +
    ' · 过期 ' +
    count('staleDoneCount') +
    ' · 阻塞 ' +
    count('blockedCount') +
    ' · 待恢复 ' +
    count('needsRecoveryCount') +
    ' · 重开 ' +
    count('reopenCount')
  )
}
