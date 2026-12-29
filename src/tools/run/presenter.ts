/** blender_run 的呈现层：作业记录、等待/收集、脱敏摘要、队列指标、tune 回执。 */
import { Buffer } from 'node:buffer'
import { asRecord, text } from '../../contracts/dynamic.js'

const LF = String.fromCharCode(10)

export function iso(ms: unknown): string {
  const n = Number(ms)
  return n > 0 ? new Date(n).toISOString() : '-'
}

function ag(ms: unknown): string {
  const n = Number(ms)
  if (!(n > 0)) return '-'
  const s = Math.max(0, Math.round((Date.now() - n) / 1000))
  return s < 60 ? String(s) + 's ago' : String(Math.round(s / 60)) + 'm ago'
}

function logTail(s: string): string {
  return s.length > 65536 ? '… ' + s.slice(-65536) : s
}

/**
 * Pass receipts carry manifest paths plus per-pass size/digest metadata only —
 * never pixels. Returns null for a headless summary so the legacy line survives.
 */
function passesReceipt(parsed: unknown): string[] | null {
  const summary = asRecord(parsed)
  if (summary.manifestVersion === undefined || !Array.isArray(summary.frames)) return null
  const frames = summary.frames as Array<Record<string, unknown>>
  const requested = Array.isArray(summary.passes) ? summary.passes.map(String) : []
  const lines = ['passes  ' + String(frames.length) + ' 帧 · 请求 ' + (requested.join('/') || '-')]
  for (const frame of frames.slice(0, 8)) {
    const files = asRecord(frame.passes)
    const parts = Object.keys(files).map(
      (name) => name + ' ' + sizeLabel(asRecord(files[name]).bytes),
    )
    lines.push(
      '  frame ' +
        text(frame.frame) +
        ' · manifest ' +
        text(frame.manifest || '-') +
        (parts.length ? ' · ' + parts.join(' · ') : ''),
    )
    const degraded = Array.isArray(frame.degraded) ? frame.degraded.map(String) : []
    if (degraded.length)
      lines.push('    degraded · 缺 ' + degraded.join('/') + '（该帧不是干净成功）')
  }
  if (frames.length > 8) lines.push('  …另有 ' + String(frames.length - 8) + ' 帧')
  const degradedFrames = Array.isArray(summary.degradedFrames)
    ? summary.degradedFrames.map(String)
    : []
  if (degradedFrames.length)
    lines.push(
      'warning  degraded frames: ' + degradedFrames.join(',') + '（交给 vision_pass 前先处理）',
    )
  return lines
}

const TERMINAL_STATES: readonly string[] = ['completed', 'failed', 'canceled']
const SENSITIVE_KEY = /token|secret|password|passwd|api[_-]?key|authorization/i

export const WAIT_LOG_LIMIT = 800
export const WAIT_ARTIFACT_LIMIT = 8
export const COLLECT_ARTIFACT_LIMIT = 100
export const PARSED_LIMIT = 1200

/** 只按 job.state 判定终态，不把等待超时标志当成完成依据。 */
export function isTerminalJobState(value: unknown): boolean {
  return typeof value === 'string' && TERMINAL_STATES.includes(value)
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[secret]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, '$1[secret]'],
  [
    /((?:"?(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|password|passwd|passphrase)"?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;'"]+)/gi,
    '$1[secret]',
  ],
  [/(\/\/[^\s/:@]+:)[^\s/@]+@/g, '$1[secret]@'],
]

const HOME_PATH_PATTERNS: Array<[RegExp, string]> = [
  [/(^|[^A-Za-z0-9_])[A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+[^\\/\s"'<>|]+/gi, '$1~'],
  [/(^|[^A-Za-z0-9_])(?:\/home|\/Users)\/[^/\s"'<>|]+/g, '$1~'],
]

/** 去除密钥、URL 凭据与用户主目录前缀，保留可核对的相对结构。 */
export function redactSummaryText(value: unknown, max?: number): string {
  let out = value === undefined || value === null ? '' : String(value)
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement)
  for (const [pattern, replacement] of HOME_PATH_PATTERNS) out = out.replace(pattern, replacement)
  if (max !== undefined && max >= 0 && out.length > max) out = out.slice(0, max) + '…'
  return out
}

export function redactSummaryPath(value: unknown): string {
  return redactSummaryText(value)
}

export function sizeLabel(bytes: unknown): string {
  const n = Number(bytes)
  if (!(n >= 0)) return '?'
  if (n < 1024) return String(Math.round(n)) + 'B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KiB'
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MiB'
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GiB'
}

interface SanitizeLimits {
  string: number
  array: number
  keys: number
  depth: number
}

const FULL_LIMITS: SanitizeLimits = {
  string: Number.MAX_SAFE_INTEGER,
  array: Number.MAX_SAFE_INTEGER,
  keys: Number.MAX_SAFE_INTEGER,
  depth: 32,
}

const PARSED_TIERS: SanitizeLimits[] = [
  { string: 400, array: 12, keys: 32, depth: 4 },
  { string: 200, array: 6, keys: 20, depth: 3 },
  { string: 100, array: 3, keys: 12, depth: 2 },
  { string: 60, array: 2, keys: 8, depth: 1 },
]

function projectValue(
  value: unknown,
  limits: SanitizeLimits,
  depth: number,
  seen: Set<object>,
): { value: unknown; truncated: boolean } {
  if (value === null) return { value: null, truncated: false }
  const kind = typeof value
  if (kind === 'string') {
    const safe = redactSummaryText(value)
    if (safe.length > limits.string)
      return { value: safe.slice(0, limits.string) + '…', truncated: true }
    return { value: safe, truncated: false }
  }
  if (kind === 'number' || kind === 'boolean') return { value, truncated: false }
  if (kind === 'bigint') return { value: String(value), truncated: false }
  if (kind !== 'object') return { value: null, truncated: true }
  const obj = value as object
  if (seen.has(obj)) return { value: '[cyclic]', truncated: true }
  if (depth > limits.depth)
    return { value: Array.isArray(obj) ? '[array]' : '[object]', truncated: true }
  seen.add(obj)
  try {
    if (Array.isArray(obj)) {
      const out: unknown[] = []
      let truncated = obj.length > limits.array
      for (const item of obj.slice(0, limits.array)) {
        const projected = projectValue(item, limits, depth + 1, seen)
        if (projected.truncated) truncated = true
        out.push(projected.value)
      }
      return { value: out, truncated }
    }
    const rec = obj as Record<string, unknown>
    const keysAll = Object.keys(rec)
    const keys = keysAll.slice(0, limits.keys)
    let truncated = keysAll.length > keys.length
    const out: Record<string, unknown> = {}
    for (const key of keys) {
      const safeKey = redactSummaryText(key)
      const raw = rec[key]
      if (SENSITIVE_KEY.test(key) && typeof raw === 'string' && raw !== '') {
        out[safeKey] = '[secret]'
        continue
      }
      const projected = projectValue(raw, limits, depth + 1, seen)
      if (projected.truncated) truncated = true
      out[safeKey] = projected.value
    }
    return { value: out, truncated }
  } finally {
    seen.delete(obj)
  }
}

function markTruncated(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Array.isArray(value))
    return { ...(value as Record<string, unknown>), _truncated: true }
  return { _truncated: true, value }
}

function fallbackDigest(parsed: unknown, budget: number): string {
  const record =
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  const base: Record<string, unknown> = { _truncated: true }
  if (record) {
    base.keys = Object.keys(record)
      .slice(0, 8)
      .map((key) => redactSummaryText(key).slice(0, 24))
    for (const key of [
      'ok',
      'status',
      'state',
      'summary',
      'error',
      'message',
      'exitCode',
      'code',
    ]) {
      if (!(key in record)) continue
      const raw = record[key]
      if (raw === null || typeof raw === 'number' || typeof raw === 'boolean') base[key] = raw
      else if (typeof raw === 'string') base[key] = redactSummaryText(raw).slice(0, 80)
    }
  }
  let rawText: string
  try {
    rawText = JSON.stringify(parsed) ?? String(parsed)
  } catch {
    rawText = String(parsed)
  }
  const safeRaw = redactSummaryText(rawText)
  const room = Math.max(0, budget - JSON.stringify(base).length - 40)
  base.preview = safeRaw.slice(0, room)
  let encoded = JSON.stringify(base)
  let n = String(base.preview).length
  while (encoded.length > budget && n > 0) {
    n = Math.max(0, n - 20)
    base.preview = safeRaw.slice(0, n)
    encoded = JSON.stringify(base)
  }
  return encoded
}

/**
 * 把 parsed 序列化为始终合法的 JSON：放得下时原样保留（仅做脱敏），
 * 放不下时按层级收缩并带 _truncated，关键字段仍保留。
 */
export function compactParsed(
  parsed: unknown,
  budget = PARSED_LIMIT,
): { text: string; truncated: boolean } {
  const full = projectValue(parsed, FULL_LIMITS, 0, new Set<object>())
  const fullText = JSON.stringify(full.value) ?? 'null'
  if (!full.truncated && fullText.length <= budget) return { text: fullText, truncated: false }
  for (const limits of PARSED_TIERS) {
    const projected = projectValue(parsed, limits, 0, new Set<object>())
    const encoded = JSON.stringify(markTruncated(projected.value)) ?? 'null'
    if (encoded.length <= budget) return { text: encoded, truncated: true }
  }
  return { text: fallbackDigest(parsed, budget), truncated: true }
}

export interface ArtifactSummary {
  total: number
  shown: string[]
  omitted: number
}

/** 产物清单脱敏后按上限截取；显式 collect 可使用更大的上限。 */
export function summarizeArtifacts(value: unknown, limit: number): ArtifactSummary {
  const list = Array.isArray(value) ? value : []
  const safe = list
    .map((item) => redactSummaryPath(text(item)))
    .filter((item) => item.trim().length > 0)
  const max = Math.max(0, Math.trunc(limit))
  const shown = safe.slice(0, max)
  return { total: list.length, shown, omitted: Math.max(0, list.length - shown.length) }
}

export interface WaitLogSummary {
  lines: string[]
  truncated: boolean
  hasLogs: boolean
}

/** 终态 wait 的内联日志摘录：小日志完整展示，大日志保留头尾并指向 collect。 */
export function summarizeWaitLogs(
  job: Record<string, unknown>,
  limit = WAIT_LOG_LIMIT,
): WaitLogSummary {
  if (job.logs === null || job.logs === undefined || typeof job.logs !== 'object')
    return { lines: [], truncated: false, hasLogs: false }
  const logs = asRecord(job.logs)
  const stdout = typeof logs.stdout === 'string' ? logs.stdout : ''
  const stderr = typeof logs.stderr === 'string' ? logs.stderr : ''
  if (!stdout && !stderr) {
    return { lines: ['logs    空（stdout/stderr 没有输出）'], truncated: false, hasLogs: false }
  }
  const lines = [
    'logs    stdout ' +
      sizeLabel(Buffer.byteLength(stdout, 'utf8')) +
      ' · stderr ' +
      sizeLabel(Buffer.byteLength(stderr, 'utf8')),
  ]
  let truncated = false
  const push = (name: 'stdout' | 'stderr', raw: string): void => {
    if (!raw) return
    const safe = redactSummaryText(raw)
    if (safe.length <= limit) {
      lines.push(name + '  ' + safe)
      return
    }
    truncated = true
    const head = Math.max(1, Math.floor(limit * 0.25))
    const tail = Math.max(1, limit - head)
    const omitted = Math.max(0, safe.length - head - tail)
    lines.push(
      name +
        '  ' +
        safe.slice(0, head) +
        LF +
        '…（中间省略 ' +
        String(omitted) +
        ' 字符，摘要上限 ' +
        String(limit) +
        ' 字符）…' +
        LF +
        safe.slice(-tail),
    )
  }
  push('stdout', stdout)
  push('stderr', stderr)
  return { lines, truncated, hasLogs: true }
}

export interface FormatJobOptions {
  artifactLimit?: number
  parsedLimit?: number
  /** false：仅打印进行中的状态行，不展示尚不成立的结果/产物/错误。 */
  terminal?: boolean
}

/** cache 回执行；结果不存在或没有 cache 时返回空数组。 */
function cacheLines(result: Record<string, unknown>): string[] {
  if (!result.cache) return []
  const cache = asRecord(result.cache)
  if (cache.hit === true)
    return [
      'cache   hit · ' +
        text(cache.entries || (Array.isArray(cache.keys) ? cache.keys.length : 0)) +
        ' 条 entry · key=' +
        text(cache.key || (Array.isArray(cache.keys) ? cache.keys[0] : '-')),
    ]
  return [
    'cache   miss' +
      (cache.skipped ? ' · skipped=' + text(cache.skipped) : '') +
      (cache.corrupt ? ' · corrupt（已删除损坏 entry，按 miss 重渲染）' : ''),
  ]
}

export function formatJob(job: Record<string, unknown>, options: FormatJobOptions = {}): string[] {
  const terminal = options.terminal !== false
  const artifactLimit = options.artifactLimit ?? WAIT_ARTIFACT_LIMIT
  const result = asRecord(job.result)
  const decision = asRecord(job.decision)
  const err = asRecord(job.error)
  const lines = [
    'RUN ' +
      text(job.id) +
      ' · ' +
      text(job.kind) +
      ' · ' +
      text(job.state) +
      ' · slot=' +
      text(job.slot || '-') +
      ' · priority=' +
      text(job.priority),
    'timing  created=' +
      iso(job.createdAt) +
      ' started=' +
      iso(job.startedAt) +
      ' finished=' +
      iso(job.finishedAt) +
      (job.result ? ' · result=' + text(result.ms) + 'ms' : ''),
    'pid     ' + text(job.pid || '-') + ' · updated ' + ag(job.updatedAt),
  ]
  if (job.decision)
    lines.push(
      'decision ' +
        text(decision.outcome) +
        ' · ' +
        text(decision.reason) +
        (decision.detail ? ' · ' + text(decision.detail) : ''),
    )
  if (!terminal) return lines
  const passLines = job.result ? passesReceipt(result.parsed) : null
  const parsedSummary =
    job.result && result.parsed !== undefined && !passLines
      ? compactParsed(result.parsed, options.parsedLimit)
      : null
  if (job.result)
    lines.push(
      'result  exit=' +
        text(
          result.exitCode === null || result.exitCode === undefined ? 'signal' : result.exitCode,
        ) +
        (result.signal ? ' · signal=' + text(result.signal) : '') +
        (parsedSummary ? ' · parsed=' + parsedSummary.text : ''),
    )
  if (passLines) lines.push(...passLines)
  if (job.result) lines.push(...cacheLines(result))
  const artifacts = summarizeArtifacts(job.artifacts, artifactLimit)
  if (artifacts.total) {
    lines.push('artifacts ' + String(artifacts.total) + ' 个')
    for (const a of artifacts.shown) lines.push('  · ' + a)
    if (artifacts.omitted > 0) lines.push('  · …另有 ' + String(artifacts.omitted) + ' 个')
  }
  if (job.error)
    lines.push(
      'error   ' +
        redactSummaryText(err.code, 80) +
        ' · stage=' +
        redactSummaryText(err.stage, 80) +
        ' · ' +
        redactSummaryText(err.root_cause, 600),
      'fix     ' + redactSummaryText(err.fix || '-', 600),
    )
  return lines
}

export function formatSubmit(job: Record<string, unknown>): string {
  const lines = formatJob(job)
  lines.push(
    'next  blender_run action=wait id=' +
      text(job.id) +
      '（默认 120s，上限 600s，超时不取消）；action=collect 取日志/产物；action=cancel 取消',
  )
  return lines.join(LF)
}

export function formatWait(
  job: Record<string, unknown>,
  waitedMs: unknown,
  timedOut: unknown,
): string {
  const state = text(job.state)
  const terminal = isTerminalJobState(state)
  const lines = formatJob(job, { terminal, artifactLimit: WAIT_ARTIFACT_LIMIT })
  if (!terminal) {
    lines.push(
      'wait ' +
        String(waitedMs) +
        'ms · 仍在 ' +
        state +
        '（未到终态；' +
        (timedOut === true ? '等待超时不取消作业；' : '') +
        '稍后 action=status 或再加长 action=wait）',
    )
    return lines.join(LF)
  }
  const logs = summarizeWaitLogs(job)
  lines.push(...logs.lines)
  lines.push('wait ' + String(waitedMs) + 'ms · 到达终态 ' + state)
  const artifacts = summarizeArtifacts(job.artifacts, WAIT_ARTIFACT_LIMIT)
  const result = asRecord(job.result)
  const passLines = job.result ? passesReceipt(result.parsed) : null
  const parsedTruncated =
    job.result && result.parsed !== undefined && !passLines
      ? compactParsed(result.parsed).truncated
      : false
  if (logs.truncated || artifacts.omitted > 0 || parsedTruncated)
    lines.push(
      'next    blender_run action=collect id=' +
        text(job.id) +
        ' 可取更多日志尾部、产物和 parsed 细节（仍有上限，日志用 tail 指定字符数）',
    )
  return lines.join(LF)
}

export function formatCollect(job: Record<string, unknown>): string {
  const logs = asRecord(job.logs)
  const lines = formatJob(job, { artifactLimit: COLLECT_ARTIFACT_LIMIT, parsedLimit: 16384 })
  if (logs.stdout && String(logs.stdout).trim())
    lines.push('--- stdout ---' + LF + logTail(redactSummaryText(String(logs.stdout))))
  if (logs.stderr && String(logs.stderr).trim())
    lines.push('--- stderr ---' + LF + logTail(redactSummaryText(String(logs.stderr))))
  if (!logs.stdout && !logs.stderr) lines.push('logs 空（作业还没产出输出）')
  return lines.join(LF)
}

export function formatCancel(body: Record<string, unknown>): string {
  const job = asRecord(body.job)
  if (body.alreadyFinished === true)
    return 'RUN cancel · 作业已到终态 ' + text(job.state) + '（幂等，未再终止）'
  return 'RUN cancel ok · ' + text(job.id) + ' → ' + text(job.state) + '（进程树已清理）'
}

export function formatList(jobs: Array<Record<string, unknown>>): string {
  if (!jobs.length) return 'RUN list · 0 个作业（队列为空）'
  const lines = ['RUN list · ' + String(jobs.length) + ' 个作业']
  for (const j of jobs)
    lines.push(
      '· ' +
        text(j.id) +
        ' · ' +
        text(j.kind) +
        ' · ' +
        text(j.state) +
        ' · slot=' +
        text(j.slot || '-') +
        ' · priority=' +
        text(j.priority) +
        ' · created=' +
        iso(j.createdAt),
    )
  return lines.join(LF)
}

export function formatPerf(perf: Record<string, unknown>): string {
  const byState = asRecord(perf.byState)
  const slots = asRecord(perf.slots)
  const gpu = asRecord(slots.gpu)
  const cpu = asRecord(slots.cpu)
  const lines = [
    'RUN perf · pending=' + text(perf.pending),
    'byState  ' +
      ['queued', 'assigned', 'running', 'completed', 'failed', 'canceled']
        .map((s) => s + '=' + text(byState[s] ?? 0))
        .join(' '),
    'slots    gpu ' +
      text(gpu.used) +
      '/' +
      text(gpu.total) +
      ' (reserved=' +
      text(gpu.reserved || 0) +
      ') · cpu ' +
      text(cpu.used) +
      '/' +
      text(cpu.total),
    'oldestQueuedAt ' + iso(perf.oldestQueuedAt),
  ]
  return lines.join(LF)
}

export function runHelp(): string {
  return [
    'blender_run 动作（唯一作业入口：submit → jobId → status/wait/collect/cancel；无同步模式）：',
    '  action=submit kind=render|headless + 参数',
    '    render（声明式，不接受 script）：file/output/outdir/frames/resolution/samples/engine/format/camera/passes/priority',
    '      passes：beauty/depth/normal/object_index/alpha 的非空子集；给出时每帧写 manifest.json，可交给 vision_pass 解码',
    '    headless（跑脚本）：script/script_file/file/outdir/timeout_ms/engine/preload/factory_startup/bootstrap/workdir/include_noise/out_json/args/env/priority',
    '  action=status|wait|collect|cancel id=<jobId>；wait 默认 120s、上限 600s，超时不取消',
    '  wait 返回终态摘要。action=collect 取更多产物和 parsed，日志 tail 默认 4000 字符，最多 65536 字符。',
    '  action=list [state=kind=owner=] | action=perf（队列容量与槽位）',
    '  action=tune op=status|analyze|apply|revert|help（旧 blender_run 的 Cycles 分析）',
    '旧工具迁移：blender_rt_headless / blender_rt_job → blender_run action=submit（kind=headless / render）；blender_rt_perf → blender_run action=tune。',
  ].join(LF)
}
