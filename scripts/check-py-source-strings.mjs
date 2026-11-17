#!/usr/bin/env node
// 门禁：大段 Python 源码必须住在 `.py` 文件里，不能藏在 TS 字符串数组里。
//
// 3.1/3.2 之前 `runtime/paths.ts` 用 135 行字符串拼 `PATH_HELPERS`，改一行 Python 要动
// TS、没有语法检查、也没法单测。搬走之后这条门禁防止同类退化：任何 `.ts` 里出现
// ≥ MIN_LINES 行的单引号字符串数组、且内容像 Python（`def` / `import` / `print(` /
// `for ` / `if ` / 注释），又紧跟 `.join('\n')`，就要求迁到 `blender/python/dsh_blender_runtime/` 下的真实模块。
//
// 例外是真正「必须被注入到别的进程」的引导/预置脚本（内核引导、渲染通道探针），
// 它们在 ALLOWED 里列名并写明理由。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIN_LINES = 6

/** file → 为什么它必须留成字符串（写进报错信息，逼后续改动做同样的判断）。 */
export const ALLOWED = new Map([
  [
    'runtime/core/kernel/bootstrap.ts',
    'KERNEL_BOOTSTRAP 是注入到 Blender 持久内核里的引导程序，必须在宿主尚未装入包根时就能跑。',
  ],
  [
    'runtime/core/queue/render-passes-py-setup.ts',
    '渲染通道探针在 addon 侧执行，源码要随作业下发；迁移见 3.2 之后的渲染通道整理。',
  ],
  [
    'runtime/core/queue/render-passes-py-capture.ts',
    '同上：抓帧脚本随作业下发，不能依赖包根已在 Blender 进程里。',
  ],
  [
    'runtime/execution/headless/spawn-executor.ts',
    'renderPrelude 是 spawn 之前的进程级前置（要在 import bpy 前执行），必须内联。',
  ],
  [
    'runtime/core/flags.ts',
    'REGION_CODE 在 addon 的命名空间里读 bpy.context.screen，用来判断区域类型；执行时机早于任何包根 import。',
  ],
  [
    'runtime/core/scripts.ts',
    'ACT_WRAPPER / epoch / 引擎探针是「包在任意用户源码外面」的包装器，源码由宿主拼装，不能预先落盘。',
  ],
  [
    'runtime/paths.ts',
    'GPU_PRELUDE 与 ACT_WRAPPER 的宿主侧副本：渲染前导必须先于 bpy 场景操作执行，且要在无会话时可用。',
  ],
  [
    'runtime/vision/installer.ts',
    'OpenCV 安装探针在 venv 里跑（pip / 版本检查），那时 dsh_blender_runtime 还不可导入。',
  ],
  ['runtime/vision/python-detect.ts', '解释器探测脚本在选 Python 之前执行，同理不能依赖包根。'],
])

const SOURCE_LINE = /^'((?:\\.|[^'\\])*)',?$/
const PYTHONISH =
  /^(\s*(def |class |import |from |print\(|for |if |elif |else:|try:|except |while |with |#)|[A-Za-z_][A-Za-z0-9_]*\s*=\s*)/
const JOIN = /\.join\(\s*['"`]\\n['"`]\s*\)/

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'lib') continue
      walk(full, out)
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

/** 找出「字符串数组 + .join('\n')」的块：返回 [{line, length}]（1-based 行号）。 */
export function findPythonBlocks(text) {
  const lines = text.split(/\r?\n/)
  const blocks = []
  let run = 0
  let start = 0
  let pythonish = 0
  for (let i = 0; i < lines.length; i += 1) {
    const match = SOURCE_LINE.exec(lines[i].trim())
    if (match) {
      if (run === 0) {
        start = i + 1
        pythonish = 0
      }
      run += 1
      if (PYTHONISH.test(match[1])) pythonish += 1
      continue
    }
    if (run >= MIN_LINES && pythonish >= 2) {
      const tail = lines.slice(i, i + 2).join('\n')
      if (JOIN.test(tail)) blocks.push({ line: start, length: run })
    }
    run = 0
    pythonish = 0
  }
  if (run >= MIN_LINES && pythonish >= 2) {
    blocks.push({ line: start, length: run })
  }
  return blocks
}

export function check(root = ROOT) {
  const failures = []
  let checked = 0
  let allowed = 0
  for (const file of [...walk(path.join(root, 'runtime')), ...walk(path.join(root, 'src'))]) {
    const rel = path.relative(root, file).split(path.sep).join('/')
    const blocks = findPythonBlocks(fs.readFileSync(file, 'utf8'))
    if (blocks.length === 0) continue
    checked += 1
    if (ALLOWED.has(rel)) {
      allowed += 1
      continue
    }
    for (const block of blocks) {
      failures.push(
        `${rel}:${block.line} 有 ${block.length} 行 Python 源码字符串（.join('\\n') 拼接）——` +
          '迁到 blender/python/dsh_blender_runtime/ 下的真实模块，或在 scripts/check-py-source-strings.mjs 的 ALLOWED 里写明理由',
      )
    }
  }
  return { failures, checked, allowed }
}

function main() {
  const { failures, checked, allowed } = check()
  if (failures.length > 0) {
    for (const failure of failures) console.error('x ' + failure)
    console.error(
      `\ncheck-py-source-strings: ${failures.length} 处未登记的 Python 源码常量` +
        `（扫描 ${checked} 个文件，已登记 ${allowed} 个）`,
    )
    process.exit(1)
  }
  console.log(
    `check-py-source-strings: OK · ${checked} 个文件含 Python 块，${allowed} 个已登记例外`,
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
