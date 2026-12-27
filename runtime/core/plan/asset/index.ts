// Gateway-local asset handler: static asset_help and file-library list/get via
// synchronous headless. It only depends on the narrow {runHeadless, dshRoot}
// port; current_file queries and write ops are misses left to planCallInner.
import { PLAN_CATALOG } from '../../../catalog/index.js'

export interface LocalAssetDeps {
  runHeadless: (opts: Record<string, unknown>) => Promise<unknown>
  dshRoot?: string
}

type JsonRecord = Record<string, unknown>

const ASSET_HELP: Record<string, { help: string; args: string }> = {
  asset_save: {
    help: '保存当前文件中一个可资产化 ID 到目标库；只新建，不覆盖已有资产文件。',
    args: 'object? | material? | collection? 或 id_type+name；description?；tags?；thumbnail?',
  },
  asset_list: {
    help: '列出文件库资产（dsh/user/essentials/all）；current_file 需 GUI 会话，由会话只读门转给 addon。',
    args: 'source?=dsh|user|essentials|current_file|all；library?；id_type?；query?；tags?；limit?；offset?；refresh?',
  },
  asset_get: {
    help: '读取 AssetRef 的资产元数据；文件库在 headless 内读预览并最多生成一张 128x128 临时 PNG。',
    args: 'ref:{source,library,id_type,name}',
  },
  asset_import: {
    help: '从本地 AssetRef 导入 1–20 个资产（默认 append，可 link=true）；失败按快照差集回滚。',
    args: 'ref | refs:[1..20]；link?=false',
  },
  asset_selftest: {
    help: '在隔离临时目录完成保存→查询→导入闭环并清理，不写真实库也不改当前场景。',
    args: '{}',
  },
  asset_help: {
    help: '返回 asset family 六个操作的静态帮助；本地执行，不启动 Blender。',
    args: '{}',
  },
}

const HANDLED_OPS = new Set(['asset_help', 'asset_list', 'asset_get'])
const USER_CONFIG_SOURCES = new Set(['user', 'all'])
const ASSET_QUERY_TIMEOUT_MS = 60_000

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function failure(error: string, stage: string, hint: string, extra: JsonRecord = {}) {
  return { ok: false, error, stage, hint, ...extra }
}

function assetHelp(): JsonRecord {
  const family = PLAN_CATALOG.find((entry) => entry.f === 'asset')
  const prefix = family?.prefix || 'asset_'
  const projected = (family?.ops || []).map((op) => prefix + op)
  const ops: Record<string, { help: string; args: string }> = {}
  for (const name of projected) {
    if (Object.prototype.hasOwnProperty.call(ASSET_HELP, name)) ops[name] = ASSET_HELP[name]
  }
  return { ok: true, op: 'asset_help', family: 'asset', ops }
}

function buildHeadlessScript(op: 'list' | 'get', payload: unknown): string {
  const payloadJson = JSON.stringify(payload === undefined ? {} : payload)
  return [
    'import json as _json',
    `_args = _json.loads(${JSON.stringify(payloadJson)})`,
    `print("HEADLESS " + _json.dumps(K.api("workflow.asset")["dispatch"](${JSON.stringify(op)}, _json.dumps(_args))))`,
  ].join('\n')
}

function queryContext(
  op: 'list' | 'get',
  payload: unknown,
): { source: string; userConfig: boolean } {
  let source = 'dsh'
  if (isRecord(payload)) {
    if (op === 'list') {
      if (typeof payload.source === 'string') source = payload.source
    } else if (isRecord(payload.ref) && typeof payload.ref.source === 'string') {
      source = payload.ref.source
    }
  }
  return { source, userConfig: USER_CONFIG_SOURCES.has(source) }
}

function receiptHint(receipt: JsonRecord): string {
  const parts: string[] = []
  for (const key of [
    'failure_hint',
    'hint',
    'lastException',
    'traceback',
    'stderr',
    'stdout',
    'reason',
  ]) {
    const value = receipt[key]
    if (typeof value === 'string' && value.trim()) parts.push(value.trim())
  }
  const joined = parts.join(' | ').slice(0, 600)
  return joined || 'headless asset query failed; inspect Blender stderr and logs'
}

function missingBlenderError(source: unknown, fallback: string): JsonRecord {
  let stage = 'headless'
  let hint = fallback || 'Blender executable was not found; configure blenderExe and retry'
  let details: JsonRecord | undefined
  if (isRecord(source)) {
    if (typeof source.stage === 'string' && source.stage) stage = source.stage
    const root = source.root_cause || source.message || source.hint
    if (typeof root === 'string' && root.trim()) hint = root.trim()
    details = source
  }
  return {
    ok: false,
    error: 'blender_exe_missing',
    stage,
    hint,
    ...(details ? { details } : {}),
  }
}

function looksLikeMissingBlender(receipt: JsonRecord): boolean {
  if (receipt.status === 'blender_exe_missing' || receipt.error === 'blender_exe_missing')
    return true
  if (isRecord(receipt.error) && receipt.error.code === 'blender_exe_missing') return true
  const text = `${String(receipt.stderr || '')} ${String(receipt.reason || '')}`.toLowerCase()
  return text.includes('blender_exe_missing')
}

function unwrapReceipt(receipt: unknown): JsonRecord {
  if (!isRecord(receipt)) {
    return failure(
      'asset_query_failed',
      'headless',
      'headless asset query returned an invalid receipt',
    )
  }
  if (
    receipt.timedOut === true ||
    receipt.status === 'timeout' ||
    receipt.status === 'job_timeout'
  ) {
    return failure(
      'asset_query_timeout',
      'timeout',
      '本地同步 headless 资产查询超过 60s；重试或减少来源，检查 Blender 进程与日志，不把超时当空列表',
      { timeoutMs: ASSET_QUERY_TIMEOUT_MS },
    )
  }
  if (looksLikeMissingBlender(receipt)) {
    return missingBlenderError(
      isRecord(receipt.error) ? receipt.error : undefined,
      receiptHint(receipt),
    )
  }
  const rawResult = receipt.result !== undefined ? receipt.result : receipt.resultJson
  if (receipt.ok !== true) {
    if (isRecord(rawResult) && typeof rawResult.ok === 'boolean') return normalizeResult(rawResult)
    return failure('asset_query_failed', 'headless', receiptHint(receipt))
  }
  if (receipt.resultParseError) {
    return failure(
      'asset_query_failed',
      'headless',
      'headless asset query result could not be parsed; ' + receiptHint(receipt),
    )
  }
  if (!isRecord(rawResult) || typeof rawResult.ok !== 'boolean') {
    return failure(
      'asset_query_failed',
      'headless',
      'headless asset query returned an invalid result (expected an object with boolean ok)',
    )
  }
  return normalizeResult(rawResult)
}

function normalizeResult(result: JsonRecord): JsonRecord {
  if (result.ok === true) return result
  const out: JsonRecord = { ...result, ok: false }
  if (typeof out.error !== 'string' || !out.error) out.error = 'asset_query_failed'
  if (typeof out.stage !== 'string' || !out.stage) out.stage = 'headless'
  if (typeof out.hint !== 'string' || !out.hint)
    out.hint = 'asset query failed; check Blender stderr and logs'
  return out
}

function thrownFailure(exc: unknown): JsonRecord {
  const record = isRecord(exc) ? exc : {}
  const code = typeof record.code === 'string' ? record.code : ''
  const message =
    exc instanceof Error ? exc.message : typeof exc === 'string' ? exc : String(exc || '')
  if (code === 'blender_exe_missing') return missingBlenderError(record, message)
  if (code === 'job_timeout' || /timed?\s*out|timeout/i.test(message)) {
    return failure(
      'asset_query_timeout',
      'timeout',
      '本地同步 headless 资产查询超时；重试或减少来源，检查 Blender 进程与日志，不把超时当空列表',
      { timeoutMs: ASSET_QUERY_TIMEOUT_MS },
    )
  }
  if (/blender.*(missing|not found)|blender_exe_missing/i.test(message)) {
    return missingBlenderError(record, message)
  }
  return failure(
    'asset_query_failed',
    'headless',
    message.trim() || 'headless asset query failed; inspect Blender logs',
  )
}

export async function localAssetOp(
  op: unknown,
  payload: unknown,
  deps: LocalAssetDeps,
): Promise<unknown> {
  const name = String(op || '')
  if (!HANDLED_OPS.has(name)) return undefined
  if (name === 'asset_help') return assetHelp()
  const queryOp = name === 'asset_list' ? 'list' : 'get'
  const context = queryContext(queryOp, payload)
  if (name === 'asset_list' && context.source === 'current_file') return undefined
  if (name === 'asset_get' && context.source === 'current_file') return undefined
  const opts: Record<string, unknown> = {
    script: buildHeadlessScript(queryOp, payload),
    timeoutMs: ASSET_QUERY_TIMEOUT_MS,
    env: { DSH_ASSET_ROOT: deps.dshRoot ?? '' },
  }
  if (context.userConfig) {
    opts.useUserConfig = true
    opts.factoryStartup = false
  }
  try {
    return unwrapReceipt(await deps.runHeadless(opts))
  } catch (exc) {
    return thrownFailure(exc)
  }
}
