import type { ToolArgs, ToolOutput } from '../../contracts/tool.js'

export const TOOL_NAME = 'blender_py' as const
export type Args = ToolArgs<typeof TOOL_NAME>
export type Output = ToolOutput<typeof TOOL_NAME>

export const DESCRIPTION =
  '【执行 Python】在 ready 的 GUI 会话里跑 agent 写的 Python（/act 通道，固定 exclusive，不卡队列）。' +
  '没有可用会话时先向已注册的远程会话提供方请求启动；不会转 headless、不会自动降级。脚本可以重跑；超过 ~1s 的重活请改用 blender_run(kind=headless)。' +
  '可选 see=true（默认）跑完顺手抓当前视口一帧；同画面默认不重复附图。' +
  '旧工具迁移：blender_rt_do → blender_py；旧 blender_rt_watch 的 code 执行 → blender_py。'
