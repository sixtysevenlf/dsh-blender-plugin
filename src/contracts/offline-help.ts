/**
 * 纯帮助 op 的本地静态离线帮助。
 *
 * 这些 *_help 算子在 Gateway /plan 中本来是只读 op，但无 Gateway 或没有 ready GUI
 * 会话时仍会被会话门拦住。这里为既有可信目录中明确列出的 9 个纯帮助 op 提供本地
 * 快照：家族说明、算子签名、示例与可执行条件，全部由 scripts/gen-offline-help.mjs
 * 从 contracts/source/catalog.json 与 contracts/derived/ops.json 自动派生到
 * offline-help-data.ts；不访问 Blender 场景，不渲染、不读写文件，也不冒充 Gateway
 * /plan 的实时结果。
 *
 * 仅当调用本身是纯帮助（无参数、无会话绑定）且原路径不可用时才由 execute.ts 回退到这里；
 * 实际场景算子（如 img_digest）与未知 op（如 ext_help）绝不进入该分支。
 */
import { OFFLINE_HELP_FAMILIES } from './offline-help-data.js'
import type { OfflineHelpFamily, OfflineHelpOp } from './offline-help-data.js'

export type { OfflineHelpFamily, OfflineHelpOp }

const FAMILIES: Readonly<Record<string, OfflineHelpFamily>> = Object.fromEntries(
  OFFLINE_HELP_FAMILIES.map((entry) => [entry.op, entry]),
)

const OFFLINE_HELP_OPS: readonly string[] = Object.freeze(
  OFFLINE_HELP_FAMILIES.map((entry) => entry.op),
)
const OFFLINE_HELP_SET: ReadonlySet<string> = new Set(OFFLINE_HELP_OPS)
const PURE_HELP_KEYS: ReadonlySet<string> = new Set(['action', 'op', 'args'])

const OFFLINE_LIMITS: Readonly<Record<string, readonly string[]>> = {
  audit_help: [
    '实时场景/网格体检、连通分量、干涉与量测结果离线不可得；需要 ready GUI 会话执行对应 audit_* 算子。',
  ],
  blockout_help: [
    '模板/图元实际清单、渲染、转台与参考图产物离线不可得；blockout_base/batch 等会写场景或文件。',
  ],
  material_help: [
    'PRESETS 实际可选列表、材质节点扫描与 bake 贴图结果离线不可得；bake 需要 UV 并走 Cycles。',
  ],
  deliver_help: [
    '导出文件、manifest md5 与 deliver_verify 的逐项结果离线不可得；deliver_export 会写盘。',
  ],
  asm_help: ['manifest 校验、全对全扫描、合并与出厂门结果离线不可得；asm_merge 可能写 .blend。'],
  qc_render_help: [
    '当前渲染设备实测（device_info）、视角目录/菜单与出图结果离线不可得；qc_render_views 会渲染。',
  ],
  gate_help: [
    'preset 实际内容、规格执行回执与 verdict 离线不可得；gate_run 等需要真实会话与场景。',
  ],
  uv_help: ['当前对象 UV 层统计与投影/打包结果离线不可得；UV 算子会临时进 EDIT 模式并修改选择。'],
  img_help: [
    '参考图量测、img_digest 摘要与裁剪图等结果离线不可得；img_digest 等实际算子仍走原会话路径。',
  ],
}

function sceneExampleFor(entry: OfflineHelpFamily): string {
  const candidate = entry.ops.find((item: OfflineHelpOp) => item.name !== entry.op)
  return candidate?.name ?? entry.op
}

/** 仅精确命中既有纯帮助 op 名单；未知名称（例如 ext_help）永远返回 false。 */
export function isOfflineHelpOp(op: unknown): boolean {
  return typeof op === 'string' && OFFLINE_HELP_SET.has(op)
}

export function offlineHelpFamily(op: unknown): OfflineHelpFamily | null {
  if (!isOfflineHelpOp(op)) return null
  return FAMILIES[String(op)] ?? null
}

/**
 * 只有纯帮助调用才允许离线回退：不携带非空 args，也不携带 session_id / write_scope /
 * attach_images 等任何会改变语义的既有顶层参数。
 */
export function isPureOfflineHelpCall(
  op: unknown,
  argsIn: Record<string, unknown>,
  payload: Record<string, unknown>,
): boolean {
  if (!isOfflineHelpOp(op)) return false
  if (Object.keys(payload).length > 0) return false
  for (const key of Object.keys(argsIn)) {
    if (!PURE_HELP_KEYS.has(key)) return false
  }
  return true
}

function familySummaryLines(entry: OfflineHelpFamily): string[] {
  return [
    '家族: ' +
      entry.family +
      '（' +
      entry.prefix +
      '） · requires_session=' +
      String(entry.requiresSession) +
      ' · write_scope=' +
      entry.writeScope,
    '适用: ' + entry.when,
    '不适用: ' + entry.not,
    '示例: ' + entry.example,
    '要点: ' + entry.key,
  ]
}

function directoryLines(entry: OfflineHelpFamily): string[] {
  return entry.ops.map((item: OfflineHelpOp) =>
    item.name === entry.op
      ? '  - ' +
        item.name +
        item.signature +
        '  # 纯帮助：离线只读可读；有 ready GUI 会话时走原路径返回实时帮助'
      : '  - ' + item.name + item.signature + '  # 需 Gateway + ready GUI 会话；本次离线帮助不放行',
  )
}

function conditionLines(entry: OfflineHelpFamily, sceneExample: string): string[] {
  return [
    '  - 本帮助 op: 仅 action=plan / op=' +
      entry.op +
      ' 且不带非空 args、session_id 等参数时，在 Gateway 不可达或无 ready GUI 会话下返回本静态帮助。',
    '  - 同族实际场景算子（例如 ' +
      sceneExample +
      '）: 仍需 Gateway 可达 + ready GUI 会话（requires_session=true），写类按 write_scope=exclusive 申请授权，人类暂停时拒绝；不能从本帮助分支执行。',
    '  - 有 ready GUI 会话时: 同一帮助 op 保持原 Gateway /plan 路径，以实时回执为准。',
  ]
}

export function offlineHelpText(op: unknown): string | null {
  const entry = offlineHelpFamily(op)
  if (!entry) return null
  const limits = OFFLINE_LIMITS[entry.op] ?? []
  return [
    'blender_op 静态离线帮助 · ' + entry.op,
    '说明: 当前没有可用的 Gateway 或 ready GUI 会话；以下为既有可信目录的本地静态快照，不是 Gateway /plan 实时结果。',
    '来源: contracts/source/catalog.json（家族目录）+ contracts/derived/ops.json（算子签名）；不访问场景、不渲染、不读写文件。',
    '',
    ...familySummaryLines(entry),
    '',
    '目录与参数（' + String(entry.ops.length) + ' op）:',
    ...directoryLines(entry),
    '',
    '可执行条件:',
    ...conditionLines(entry, sceneExampleFor(entry)),
    '',
    '离线限制:',
    ...limits.map((line) => '  - ' + line),
  ].join('\n')
}

export function offlineHelpResult(op: unknown): { text: string } | null {
  const text = offlineHelpText(op)
  return text === null ? null : { text }
}
