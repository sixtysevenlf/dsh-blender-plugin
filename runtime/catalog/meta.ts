// plan catalog metadata that is not derivable from the family/op declaration:
// the disk-catalog probe shape, the full op name list and the tool map.

import { PLAN_CATALOG } from './data.generated.js'

export interface DiskCatalog {
  ok: boolean
  error?: string
  catalogHash?: string
  families?: number
  opsCount?: number
  pluginVersion?: unknown
  [k: string]: unknown
}

/** 全部已知 plan op 名（带 family 前缀，便于最近邻） */
export function planOpNames(): string[] {
  const out: string[] = []
  for (const e of PLAN_CATALOG) {
    for (const o of e.ops) out.push(e.prefix ? e.prefix + o : o)
  }
  return out
}

export const PLAN_TOOL_MAP: Array<{ t: string; use: string }> = [
  { t: 'blender_session', use: '会话/归属/写权限/事务快照（status、doctor、attach、grant、txn）' },
  {
    t: 'blender_op',
    use: 'catalog 算子（判定/验收/导出/雕刻/修复/UV/制造/扫掠；不确定就 op="catalog"）+ loop/opt/preset',
  },
  { t: 'blender_py', use: '在 GUI 会话里执行 agent 写的 Python（改一步看一眼，变量跨调用保留）' },
  { t: 'blender_see', use: '看 GUI：viewport/camera/custom 视点，frame 单帧或 sequence 序列帧' },
  {
    t: 'blender_run',
    use: '唯一作业入口：submit 返回 jobId，status/wait/collect/cancel/list/perf；kind=render|headless',
  },
  { t: 'blender_inspect', use: '只读 addon 命令目录与执行（help 只列可执行只读命令）' },
]
