import type { ToolArgs, ToolOutput } from '../../contracts/tool.js'

export const TOOL_NAME = 'blender_run' as const
export type Args = ToolArgs<typeof TOOL_NAME>
export type Output = ToolOutput<typeof TOOL_NAME>

export const DESCRIPTION =
  '【作业 / 渲染】唯一作业入口：submit 立即返回 jobId（无同步模式），之后 status/wait/collect/cancel/list/perf。' +
  'kind=render 声明式渲染，支持相机动画和 passes 逐帧清单，拒绝 script。kind=headless 新建 blender -b 进程运行脚本。' +
  '队列有界：pending 64、GPU 1、CPU 2；满队列返回 QUEUE_FULL。wait 默认 120s、上限 600s，超时不取消作业。' +
  'wait 返回终态摘要，collect 取日志尾部和产物。cancel 幂等并清进程树。action=tune 分析 Cycles，参数见 action=help。' +
  '旧工具迁移：blender_rt_headless / blender_rt_job → action=submit（kind=headless / render）；blender_rt_perf → action=tune。'
