/** blender_run 的呈现层：作业记录、等待/收集、队列指标、tune 回执。 */
import { asRecord, text } from '../../contracts/dynamic.js'
import {
  COLLECT_ARTIFACT_LIMIT,
  WAIT_ARTIFACT_LIMIT,
  compactParsed,
  isTerminalJobState,
  redactSummaryText,
  sizeLabel,
  summarizeArtifacts,
  summarizeWaitLogs,
} from './summary.js'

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

function clip(s: string, n = 3000): string {
  return s.length > n ? s.slice(0, n) + ' …' : s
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

export interface FormatJobOptions {
  artifactLimit?: number
  /** false：仅打印进行中的状态行，不展示尚不成立的结果/产物/错误。 */
  terminal?: boolean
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
    job.result && result.parsed !== undefined && !passLines ? compactParsed(result.parsed) : null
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
  const cache = asRecord(result.cache)
  if (job.result && result.cache) {
    if (cache.hit === true)
      lines.push(
        'cache   hit · ' +
          text(cache.entries || (Array.isArray(cache.keys) ? cache.keys.length : 0)) +
          ' 条 entry · key=' +
          text(cache.key || (Array.isArray(cache.keys) ? cache.keys[0] : '-')),
      )
    else
      lines.push(
        'cache   miss' +
          (cache.skipped ? ' · skipped=' + text(cache.skipped) : '') +
          (cache.corrupt ? ' · corrupt（已删除损坏 entry，按 miss 重渲染）' : ''),
      )
  }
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
        ' 取完整日志/产物清单/完整 parsed（本次 wait 摘要已按上限截取）',
    )
  return lines.join(LF)
}

export function formatCollect(job: Record<string, unknown>): string {
  const logs = asRecord(job.logs)
  const lines = formatJob(job, { artifactLimit: COLLECT_ARTIFACT_LIMIT })
  if (logs.stdout && String(logs.stdout).trim())
    lines.push('--- stdout ---' + LF + clip(redactSummaryText(String(logs.stdout))))
  if (logs.stderr && String(logs.stderr).trim())
    lines.push('--- stderr ---' + LF + clip(redactSummaryText(String(logs.stderr))))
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
    '  wait 终态含输出件/有效 parsed/受限日志摘要；需要完整日志时用 action=collect（可加 tail=）按需取',
    '  action=list [state=kind=owner=] | action=perf（队列容量与槽位）',
    '  action=tune op=status|analyze|apply|revert|help（旧 blender_run 的 Cycles 分析）',
    '旧工具迁移：blender_rt_headless / blender_rt_job → blender_run action=submit（kind=headless / render）；blender_rt_perf → blender_run action=tune。',
  ].join(LF)
}
