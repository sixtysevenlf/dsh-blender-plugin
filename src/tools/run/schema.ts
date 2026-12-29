import type { ToolArgs, ToolOutput } from '../../contracts/tool.js'

export const TOOL_NAME = 'blender_run' as const
export type Args = ToolArgs<typeof TOOL_NAME>
export type Output = ToolOutput<typeof TOOL_NAME>

export const DESCRIPTION =
  '【作业 / 渲染】唯一作业入口：submit 立即返回 jobId（无同步模式），之后 status/wait/collect/cancel/list/perf。' +
  'kind=render 是声明式最终渲染（相机、帧区间、分辨率、采样、引擎、输出文件；不接受 script；支持相机动画；可选 passes 输出多 pass 与每帧 manifest）；kind=headless 是 fresh blender -b 跑脚本（script/script_file/file/outdir/timeout_ms/preload/args/env...）。' +
  '队列有界：pending 64、GPU 1、CPU 2；满队列返回 QUEUE_FULL。wait 默认 120s、上限 600s，超时不取消作业。' +
  'wait 到终态后返回摘要，collect 按需取更多日志尾部与产物。可用后台建模批次见 action=help。cancel 幂等并清进程树。action=tune 保留旧 Cycles 渲染分析（status/analyze/apply/revert）。' +
  '旧工具迁移：blender_rt_headless / blender_rt_job → action=submit（kind=headless / render）；blender_rt_perf → action=tune。'
