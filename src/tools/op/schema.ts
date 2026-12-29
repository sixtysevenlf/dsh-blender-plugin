import type { ToolArgs, ToolOutput } from '../../contracts/tool.js'

export const TOOL_NAME = 'blender_op' as const
export type Args = ToolArgs<typeof TOOL_NAME>
export type Output = ToolOutput<typeof TOOL_NAME>

export const DESCRIPTION = describePlan(
  '场景操作需就绪的 GUI 会话。catalog 和受支持的 args.dry_run=true 不需要会话，也不会启动 Blender。',
)

function describePlan(usage: string) {
  return (
    '【算子】执行 catalog 的 plan 算子（37 family / 246 op；op=catalog 看目录），以及参数搜索 loop、对象精简 opt、配方库 preset。' +
    '无 Gateway 或 GUI 时，单独查询 audit_help 等纯帮助会返回静态离线帮助。实际场景操作仍需连接。' +
    usage +
    '旧工具迁移：blender_rt_plan → action=plan；blender_rt_loop → action=loop；blender_rt_opt → action=opt；blender_rt_preset → action=preset。' +
    '写文件/改场景的算子按 write scope 申请 grant；写类操作需要人类未暂停。'
  )
}

export function modelingDescription(hasActions: boolean, recipes?: readonly string[]): string {
  const catalog = hasActions
    ? '用 op=catalog 和 args={"family":"modeling"} 查可用动作，在 args 中加 op 查字段。modeling_* 使用顶层 modeling，场景动作另传 session_id。目录、任务和纯计算无需场景会话。'
    : ''
  const guarded = recipes?.length
    ? '受保护计划 ' +
      recipes.join('、') +
      ' 使用 args 和 session_id，预览也需独占授权。仅 plan_build 和 pipe_run 支持 dry_run:true，blockout_batch 必须指定 cleanup:false。'
    : ''
  return describePlan(catalog + guarded)
}
