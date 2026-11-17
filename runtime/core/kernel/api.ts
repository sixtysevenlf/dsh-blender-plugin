import fs from 'node:fs'
import { PY_MODULE_DOMAIN, PY_NON_ADDRESSES, PY_ROOT, pyModuleFile } from '../../paths.js'
import { slipFixPath } from '../output/index.js'
import { blenderPath, winToWsl, wslToWin } from '../../config.js'
import type { AddonClient } from '../../transport/probes.js'

/**
 * 3.1 起 Python 模块只有一条装载通路：包根在 `sys.path` 上，`K.api("<domain>.<module>")`
 * 按 `blender/python/dsh_blender_runtime/modules.json` import 模块、取模块级 `API`。
 * 这里只留下与「内核会话」相关、但**不注入源码**的三件事：读源码（示例/诊断用）、
 * 解析脚本路径、取场景 epoch。
 */
export interface KernelDeps {
  addon: AddonClient
  injected: Set<string>
}

export type KernelIoDeps = KernelDeps

/** 读 blender/python/dsh_blender_runtime 下的模块源码（诊断、示例、证据用；不再用于注入）。 */
export function readModuleSource(name: string): string {
  return fs.readFileSync(pyModuleFile(name), 'utf8')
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
export function pyModuleNameOf(addr: unknown): string {
  const s = String(addr ?? '').trim()
  const parts = s.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1])
    throw new Error(
      'Python 模块地址要写成 "<domain>.<module>"（例："render.qc"），收到：' + JSON.stringify(addr),
    )
  const [domain, name] = parts
  if (name.endsWith('_impl')) throw new Error('Python 模块地址不能指向实现包：' + s)
  if (PY_NON_ADDRESSES.includes(name))
    throw new Error(
      'Python 模块 ' +
        s +
        ' 不是地址模块（modules.json nonAddresses）：它没有模块级 API，不能 K.api/preload。',
    )
  if (PY_MODULE_DOMAIN[name] !== domain)
    throw new Error(
      '未知的 Python 模块地址：' +
        s +
        '（modules.json 未登记；可用：' +
        Object.keys(PY_MODULE_DOMAIN)
          .filter((n) => !n.endsWith('_impl'))
          .sort()
          .map((n) => PY_MODULE_DOMAIN[n] + '.' + n)
          .join(', ') +
        '）',
    )
  return 'dsh_blender_runtime.' + domain + '.' + name
}

/**
 * 非握手进程（headless / 子进程 / worker）自装包根用的一行 Python：
 * `--python-expr "import sys;sys.path.insert(0,<包根>);import dsh_blender_runtime.<d>.<m>"`。
 * 包根按 Blender 进程侧的形态给（Windows 盘符或 UNC），字符串用 JSON 转义（对 Python 也合法）。
 * 地址先按 modules.json 校验：拼错的 preload 在宿主侧就报，而不是在 Blender 里变成
 * ImportError 或（更糟）静默少装一个模块。
 */
export function pyPreloadExpr(addrs: readonly unknown[]): string {
  const names = addrs.map((a) => pyModuleNameOf(a))
  if (!names.length) throw new Error('preload 列表为空')
  return (
    'import sys;sys.path.insert(0,' +
    JSON.stringify(blenderPath(PY_ROOT)) +
    ');import ' +
    names.join(', ')
  )
}

/** 单个地址版本（作业/ worker 前导最常用）。 */
export function pyImportExpr(addr: unknown): string {
  return pyPreloadExpr([addr])
}

export async function sceneEpoch(deps: KernelIoDeps): Promise<unknown> {
  const { KERNEL_BOOTSTRAP } = await import('./bootstrap.js')
  try {
    const out = await deps.addon.send(
      'execute_code',
      { code: KERNEL_BOOTSTRAP + '\nprint("EPOCH " + _dsh_epoch_json())' },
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
  const d: KernelIoDeps = { addon: E.addon, injected: E.injected }
  return {
    readModuleSource,
    readScriptPath,
    pyModuleNameOf,
    pyImportExpr,
    pyPreloadExpr,
    sceneEpoch: () => sceneEpoch(d),
  }
}
