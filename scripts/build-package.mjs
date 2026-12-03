#!/usr/bin/env node
/**
 * 组装可安装的 MiniMax Code 插件包。
 *
 *   node scripts/build-package.mjs [--payload <已解压的上游包>] [--out <目录>]
 *                                  [--blender-exe <blender.exe>] [--install]
 *
 * 上游 dsh-blender-plugin@3.0.6 的运行时（lib / runtime / addon）不进仓库，
 * 由本脚本从 npm 拉取（或用 --payload 指向已解压目录）后裁剪进 vendor/。
 *
 * 裁剪规则（为了落在 MiniMax Plugin V1 的 1024 文件 / 64 MiB 限制内）：
 *   - lib/**            去掉 *.map、*.d.ts、lib/types/**
 *   - runtime/**        全留（Blender 侧 Python 运行时）
 *   - addon/**          全留（含 dsh_blender_bridge.zip）
 *   - package.json      重写成最小形态（必须保留 "type": "module"，去掉 scripts/dsh/peerDeps）
 *   - 丢弃              tests/、docs/、CHANGELOG.md、cordis.patch.yml、MIGRATIONS.md、README.md
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const UPSTREAM = 'dsh-blender-plugin@3.0.6'
const TARBALL = 'dsh-blender-plugin-3.0.6.tgz'

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const has = (name) => process.argv.includes('--' + name)

/**
 * MiniMax Plugin V1 要求每个路径段匹配 ^[A-Za-z0-9._-]+$：上游 skill 的 references 里
 * 有三个中文文件名，构建时改名并改写所有 .md 里的引用。
 */
const SKILL_RENAMES = new Map([
  ['验收清单.md', 'acceptance-checklist.md'],
  ['曲面算法.md', 'surface-algorithms.md'],
  ['参考图通用还原SOP.md', 'reference-image-reconstruction-sop.md'],
])

function listMarkdown(dir) {
  const out = []
  const stack = [dir]
  while (stack.length > 0) {
    const cur = stack.pop()
    for (const name of readdirSync(cur)) {
      const abs = path.join(cur, name)
      if (lstatSync(abs).isDirectory()) stack.push(abs)
      else if (name.endsWith('.md')) out.push(abs)
    }
  }
  return out
}

const payloadArg = arg('payload', process.env.MCODE_BLENDER_PAYLOAD || path.join(REPO, '_stage', 'pkg', 'package'))
const outDir = path.resolve(arg('out', path.join(REPO, 'dist', 'mcode-blender-plugin')))
const blenderExe = arg('blender-exe', process.env.DSH_BLENDER_EXE || '')
const wantInstall = has('install')

async function ensurePayload() {
  if (existsSync(path.join(payloadArg, 'lib', 'tools', 'index.js'))) return payloadArg
  const stage = path.join(REPO, '_stage')
  mkdirSync(stage, { recursive: true })
  const tgz = path.join(stage, TARBALL)
  if (!existsSync(tgz)) {
    // 直接从 npm registry 拉 tarball：不依赖 npm CLI
    // （Node >= 20.12 在 Windows 上拒绝 spawn npm.cmd / .bat，会抛 EINVAL）
    const url = 'https://registry.npmjs.org/dsh-blender-plugin/-/' + TARBALL
    console.log('下载 ' + url)
    const res = await fetch(url)
    if (!res.ok) throw new Error('下载失败：HTTP ' + String(res.status))
    writeFileSync(tgz, Buffer.from(await res.arrayBuffer()))
  }
  const pkgDir = path.join(stage, 'pkg')
  mkdirSync(pkgDir, { recursive: true })
  execFileSync('tar', ['-xzf', tgz, '-C', pkgDir], { stdio: 'inherit' })
  const extracted = path.join(pkgDir, 'package')
  if (!existsSync(path.join(extracted, 'lib', 'tools', 'index.js'))) {
    throw new Error('解包结果缺少 lib/tools/index.js：' + extracted)
  }
  return extracted
}

/** 只删我们自己生成的目录：必须不存在，或看起来像一个插件包。 */
function resetDir(dir) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    return
  }
  const looksLikePackage =
    existsSync(path.join(dir, '.minimax-plugin', 'plugin.json')) || readdirSync(dir).length === 0
  if (!looksLikePackage) {
    throw new Error('拒绝清空非插件包目录：' + dir)
  }
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

function copyPayload(payload, vendorDir) {
  mkdirSync(vendorDir, { recursive: true })
  const libSrc = path.join(payload, 'lib')
  cpSync(libSrc, path.join(vendorDir, 'lib'), {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(libSrc, src)
      if (rel === '') return true
      if (rel.split(path.sep)[0] === 'types') return false
      const base = path.basename(src)
      if (base.endsWith('.map') || base.endsWith('.d.ts')) return false
      return true
    },
  })
  cpSync(path.join(payload, 'runtime'), path.join(vendorDir, 'runtime'), { recursive: true })
  cpSync(path.join(payload, 'addon'), path.join(vendorDir, 'addon'), { recursive: true })
  for (const f of ['LICENSE', 'dsh-blender.config.example.json']) {
    const s = path.join(payload, f)
    if (existsSync(s)) cpSync(s, path.join(vendorDir, f))
  }

  // package.json：保留 "type": "module"（lib/*.js 是 ESM），去掉 scripts / dsh / peerDeps / files
  const raw = JSON.parse(readFileSync(path.join(payload, 'package.json'), 'utf8'))
  const minimal = {
    name: raw.name,
    version: raw.version,
    type: raw.type || 'module',
    license: raw.license || 'BSD-3-Clause',
    engines: raw.engines || { node: '>=24.9.0' },
    private: true,
  }
  writeFileSync(path.join(vendorDir, 'package.json'), JSON.stringify(minimal, null, 2) + '\n', 'utf8')
}

function copySkill(payload, out) {
  const src = path.join(payload, 'skills', 'blender-modeling')
  const dst = path.join(out, 'skills', 'blender-modeling')
  mkdirSync(dst, { recursive: true })
  cpSync(src, dst, { recursive: true, filter: (s) => path.basename(s) !== 'install.sh' })

  // frontmatter 只保留 name / description（MiniMax Skill 契约）
  const md = path.join(dst, 'SKILL.md')
  const text = readFileSync(md, 'utf8')
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  if (!m) throw new Error('SKILL.md 缺少 YAML frontmatter：' + md)
  let name = ''
  const descParts = []
  let inDesc = false
  for (const line of m[1].split(/\r?\n/)) {
    const km = line.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/)
    if (km) {
      if (km[1] === 'name') {
        name = km[2].trim()
        inDesc = false
      } else if (km[1] === 'description') {
        descParts.push(km[2])
        inDesc = true
      } else {
        inDesc = false
      }
    } else if (inDesc) {
      descParts.push(line)
    }
  }
  const description = descParts.join('\n').trim()
  if (!name || !description) throw new Error('SKILL.md frontmatter 缺 name 或 description')
  const rest = text.slice(m[0].length)
  writeFileSync(
    md,
    '---\nname: ' + name + '\ndescription: ' + JSON.stringify(description) + '\n---\n' + rest,
    'utf8',
  )

  // 非 ASCII 文件名：改名 + 改写引用（否则 MiniMax 插件校验会拒绝整个包）
  const refDir = path.join(dst, 'references')
  if (existsSync(refDir)) {
    for (const [from, to] of SKILL_RENAMES) {
      const src = path.join(refDir, from)
      if (existsSync(src)) renameSync(src, path.join(refDir, to))
    }
  }
  for (const file of listMarkdown(dst)) {
    let body = readFileSync(file, 'utf8')
    let changed = false
    for (const [from, to] of SKILL_RENAMES) {
      if (body.includes(from)) {
        body = body.split(from).join(to)
        changed = true
      }
    }
    if (changed) writeFileSync(file, body, 'utf8')
  }
}

function copyOurFiles(out) {
  const required = ['.minimax-plugin', 'blender.mcp.json', 'mcp', 'README.md']
  for (const f of required) {
    const s = path.join(REPO, f)
    if (!existsSync(s)) throw new Error('仓库缺少 ' + f + '：' + s)
    cpSync(s, path.join(out, f), { recursive: true })
  }
  for (const f of ['icon.png', 'icon-dark.png']) {
    const s = path.join(REPO, f)
    if (!existsSync(s)) {
      console.warn('⚠ 缺少 ' + f + '：插件清单会引用不到图标')
      continue
    }
    cpSync(s, path.join(out, f))
  }
}

function stats(dir) {
  const acc = { entries: 0, files: 0, dirs: 0, bytes: 0, maxFile: 0 }
  const stack = ['']
  while (stack.length > 0) {
    const rel = stack.pop()
    const abs = rel ? path.join(dir, rel) : dir
    const st = lstatSync(abs)
    acc.entries++
    if (st.isDirectory()) {
      acc.dirs++
      for (const name of readdirSync(abs)) stack.push(rel ? rel + '/' + name : name)
    } else if (st.isFile()) {
      acc.files++
      acc.bytes += st.size
      acc.maxFile = Math.max(acc.maxFile, st.size)
    }
  }
  return acc
}

const payload = await ensurePayload()
console.log('上游 payload：' + payload)
resetDir(outDir)
const vendorDir = path.join(outDir, 'vendor', 'dsh-blender-plugin')
copyPayload(payload, vendorDir)
copySkill(payload, outDir)
copyOurFiles(outDir)

if (blenderExe) {
  const cfg = {
    blenderExe: path.resolve(blenderExe),
    addonHost: '127.0.0.1',
    addonPort: 9876,
    httpPort: 9877,
  }
  writeFileSync(path.join(vendorDir, 'dsh-blender.config.json'), JSON.stringify(cfg, null, 2) + '\n', 'utf8')
  console.log('已写入本机配置：' + cfg.blenderExe)
}

const s = stats(outDir)
const mib = (n) => (n / 1024 / 1024).toFixed(2) + ' MiB'
console.log('输出：' + outDir)
console.log(
  '条目 ' + s.entries + ' / 2048 · 文件 ' + s.files + ' / 1024 · 总计 ' + mib(s.bytes) + ' / 64 MiB · 最大单文件 ' + mib(s.maxFile) + ' / 16 MiB',
)
if (s.entries > 2048 || s.files > 1024 || s.bytes > 64 * 1024 * 1024 || s.maxFile > 16 * 1024 * 1024) {
  console.error('✗ 超出 MiniMax Plugin V1 包体限制')
  process.exit(1)
}

if (wantInstall) {
  const dataDir = process.env.MINIMAX_DATA_DIR || path.join(os.homedir(), '.minimax')
  const target = path.join(dataDir, 'plugins', 'mcode-blender-plugin')
  resetDir(target)
  cpSync(outDir, target, { recursive: true })
  console.log('已安装到本地插件目录：' + target)
}
console.log('✓ 完成')
