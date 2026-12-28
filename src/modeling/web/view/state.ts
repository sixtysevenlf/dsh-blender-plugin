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
