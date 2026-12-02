import fs from 'node:fs'
import { moduleNameOf } from '../../paths/manifest.js'
import { slipFixPath } from '../output/index.js'
import { winToWsl, wslToWin } from '../../config/platform.js'
import type { AddonClient } from '../../transport/probes.js'
import type { RuntimePaths } from '../../app-context.js'

/**
 * 3.1 起 Python 模块只有一条装载通路：包根在 `sys.path` 上，`K.api("<domain>.<module>")`
 * 按 `blender/python/dsh_blender_runtime/modules.json` import 模块、取模块级 `API`。
 * 这里只留下与「内核会话」相关、但**不注入源码**的三件事：读源码（示例/诊断用）、
 * 解析脚本路径、取场景 epoch。
 */
export interface KernelDeps {
  kernelBootstrap: string
  paths: RuntimePaths
  addon: AddonClient
  injected: Set<string>
}

export type KernelIoDeps = KernelDeps

/** 读 blender/python/dsh_blender_runtime 下的模块源码（诊断、示例、证据用；不再用于注入）。 */
export function readModuleSource(paths: RuntimePaths, name: string): string {
  return fs.readFileSync(paths.pyModuleFile(name), 'utf8')
}

/**
 * v0.9.1（93-B3）：脚本路径解析。headless 的 `file=` 语义是 **.blend**（老成员误传 .py 会拿到
 * `File format is not supported`），现在：显式 `scriptFile=` 收 .py；`file=` 传 .py 时自动改当脚本并给提示。
 * Windows 路径（D:\ 或 \\wsl.localhost\）与 WSL 路径（/home/...）都能收。
 */
export function readScriptPath(p: unknown): { win: string; wsl: string } {
  const s = slipFixPath(String(p), null) // v0.9.6 现场反馈：漏 / 的 WSL 路径先纠正
  const isWin = /^[A-Za-z]:[\\/]/.test(s) || s.slice(0, 2) === '\\\\'
  return { win: isWin ? s : wslToWin(s), wsl: isWin ? winToWsl(s) : s }
}

/** 模块地址（`<domain>.<module>`）→ 完整模块名；未知/非法地址直接报错。 */
export function pyModuleNameOf(paths: RuntimePaths, addr: unknown): string {
  return moduleNameOf(
    {
      version: 0,
      domains: [],
      modules: paths.PY_MODULE_DOMAIN,
      nonAddresses: paths.PY_NON_ADDRESSES,
      packages: [],
    },
    addr,
  )
}

export async function sceneEpoch(deps: KernelIoDeps): Promise<unknown> {
  try {
    const out = await deps.addon.send(
      'execute_code',
      { code: deps.kernelBootstrap + '\nprint("EPOCH " + _dsh_epoch_json())' },
      20000,
    )
    const outRec = out !== null && typeof out === 'object' ? (out as Record<string, unknown>) : null
    const t = outRec && typeof outRec.result === 'string' ? outRec.result : ''
    const l = t.split('\n').filter((x: string) => x.indexOf('EPOCH ') === 0)
    return l.length ? JSON.parse(l[l.length - 1].slice('EPOCH '.length)) : null
  } catch (e) {
    return null
  }
}

export function createKernelInternals(E: KernelDeps) {
  const d: KernelIoDeps = {
    addon: E.addon,
    injected: E.injected,
    kernelBootstrap: E.kernelBootstrap,
    paths: E.paths,
  }
  return {
    readModuleSource: (name: string) => readModuleSource(E.paths, name),
    readScriptPath,
    pyModuleNameOf: (addr: unknown) => pyModuleNameOf(E.paths, addr),
    sceneEpoch: () => sceneEpoch(d),
  }
}
