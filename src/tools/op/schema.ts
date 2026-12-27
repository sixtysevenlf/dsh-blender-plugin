import type { ToolArgs, ToolOutput } from '../../contracts/tool.js'

export const TOOL_NAME = 'blender_op' as const
export type Args = ToolArgs<typeof TOOL_NAME>
export type Output = ToolOutput<typeof TOOL_NAME>

export const DESCRIPTION =
  '【算子】执行 catalog 的 plan 算子（36 family / 240 op；op=catalog 看目录），以及参数搜索 loop、对象精简 opt、配方库 preset。' +
  '执行型 op 需要 ready 的 GUI 会话；catalog / 只读 op / args.dry_run=true 不需要会话，也不会启动 Blender。' +
  '旧工具迁移：blender_rt_plan → action=plan；blender_rt_loop → action=loop；blender_rt_opt → action=opt；blender_rt_preset → action=preset。' +
  '写文件/改场景的算子按 write scope 申请 grant；写类操作需要人类未暂停。'
