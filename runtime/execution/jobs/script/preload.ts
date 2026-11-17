// 作业脚本前导/正文拼装
import { GPU_PRELUDE } from '../../../paths.js'
import { slipFixPath } from '../../../core/output/index.js'
import {
  PATH_GUARD,
  envPrelude,
  scriptFileBlock,
  shotsBlock,
  workdirBlock,
} from '../../../core/scripts.js'
import { KERNEL_BOOTSTRAP } from '../../../core/kernel/index.js'
import { hardExitJobParts } from '../../../hard_exit.js'
import { writeHeadlessScript } from '../../../staging.js'
import type { JobsDeps } from '../types.js'
import type { JobBuildArgs } from './args.js'

export interface JobParts {
  parts: string[]
  jobShotsSpec: Record<string, unknown> | null
  sp: ReturnType<typeof writeHeadlessScript>
  timeoutMs: number
}

export function buildJobParts(
  E: JobsDeps,
  opts: Record<string, unknown>,
  a: JobBuildArgs,
): JobParts {
  const parts = [envPrelude(a.envPairs)]
  if (opts.bootstrap !== false) parts.push(KERNEL_BOOTSTRAP)
  parts.push('_dsh_stage_emit("engine-prelude")')
  parts.push(
    [
      'try:',
      '    _DSH_FP0 = bpy.context.scene.render.filepath',
      'except Exception:',
      '    _DSH_FP0 = None',
    ].join(String.fromCharCode(10)),
  )
  if (a.engineMode !== 'keep')
    parts.push(
      GPU_PRELUDE.replace(
        /__DSH_ENGINE__/g,
        "'" + (a.engineMode === 'cycles' ? 'cycles' : 'eevee') + "'",
      ).replace(/__DSH_GPU_MANUAL__/g, 'False'),
    )
  // v0.8.9：作业层也支持 preload（与 headless 同一套：把 blender/python/dsh_blender_runtime/<domain>/<name>.py 源码拼到脚本开头）
  const jobMods = Array.isArray(opts.preload)
    ? opts.preload
    : opts.preload
      ? String(opts.preload).split(',')
      : []
  // v0.9.3：作业层同样支持 shots（as_job=true 时 headless 就是转到这里跑的）
  const jobShotsSpec: Record<string, unknown> | null = Array.isArray(opts.shots)
    ? { views: opts.shots }
    : opts.shots && typeof opts.shots === 'object'
      ? Object.assign({}, opts.shots as Record<string, unknown>)
      : null
  const jobShotsWanted = !!(
    jobShotsSpec &&
    Array.isArray(jobShotsSpec.views) &&
    jobShotsSpec.views.length
  )
  if (jobShotsWanted && !jobMods.some((m) => String(m).trim() === 'render.qc_render'))
    jobMods.push('render.qc_render')
  for (const m of jobMods) {
    const addr = String(m).trim()
    if (!addr) continue
    // 地址（"render.qc"）在这里校验：拼错直接给可用地址表，而不是到 Blender 里变 ImportError。
    parts.push(E.pyImportExpr(addr))
  }
  parts.push('_dsh_stage_emit("preload-done")')
  if (opts.workdir) parts.push(workdirBlock(slipFixPath(String(opts.workdir), null)))
  if (a.scriptFileInfo) parts.push(scriptFileBlock(a.scriptFileInfo.resolved))
  parts.push(a.script)
  parts.push('_dsh_stage_emit("script-end")')
  if (jobShotsWanted)
    parts.push(
      shotsBlock(
        Object.assign({ engine: 'keep', lock: true, warmup: true, tag: 'shot' }, jobShotsSpec, {
          outdir: a.outdirWin,
        }),
      ),
    )
  parts.push(PATH_GUARD)
  parts.push('_dsh_stage_emit("done")')
  // F-14：done 之后冲刷 stdout/stderr 再 os._exit(0)（跳过 Blender 退出拆解；hardExit=false 回旧行为）
  for (const hx of hardExitJobParts(opts)) parts.push(hx)
  const sp = writeHeadlessScript(parts.join('\n'))
  const timeoutMs = Math.max(1000, Math.min(86400000, Number(opts.timeoutMs) || 3600000))
  return { parts, jobShotsSpec, sp, timeoutMs }
}

/** 脚本写盘 + Blender 参数收尾 */
export function finalizeJobArgs(
  a: JobBuildArgs,
  built: JobParts,
  opts: Record<string, unknown>,
): void {
  a.args.push('--python', built.sp.win, '--')
  if (opts.outdir) a.args.push(a.outdirWin)
  if (Array.isArray(opts.args)) for (const v of opts.args) a.args.push(String(v))
}
