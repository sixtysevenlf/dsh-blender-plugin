import type { ToolArgs, ToolOutput } from '../../contracts/tool.js'

export const TOOL_NAME = 'blender_inspect' as const
export type Args = ToolArgs<typeof TOOL_NAME>
export type Output = ToolOutput<typeof TOOL_NAME>

export const DESCRIPTION =
  '【只读检查】help 列出 addon 的可执行只读命令（name(args) / enabled / pause_safe / description）；command=<name> args={...} 执行其中一条。' +
  '内部传输命令（execute_code / get_viewport_screenshot / send_*）不列出也不可执行：执行 Python 用 blender_py，截图/看视口用 blender_see，作业用 blender_run。' +
  '已知写命令返回 wrong_tool 并指向正确工具；未知命令返回 unknown_command + did_you_mean。' +
  '旧工具迁移：blender_rt_commands → action=help；blender_rt_cmd 的只读面 → command=<name>（写命令改走 blender_py / blender_op / blender_run / blender_session）。'
