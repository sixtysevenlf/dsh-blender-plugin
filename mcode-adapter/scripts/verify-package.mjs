#!/usr/bin/env node
/**
 * 校验插件包是否符合 MiniMax Plugin V1（本地包）规范。
 *
 *   node scripts/verify-package.mjs [--dir <插件包目录>]
 *
 * 检查：包体限制、路径规范、JSON 合法性、manifest 字段、MCP 传输与命令、Skill frontmatter、
 * 明显的凭据泄漏。发现问题以非零码退出。
 */
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const dir = path.resolve(arg('dir', path.join(REPO, 'dist', 'mcode-blender-plugin')))

const LIMITS = { entries: 2048, files: 1024, fileBytes: 16 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, pathBytes: 512, segBytes: 128, depth: 16 }
const CATEGORIES = ['Office', 'Studio', 'Design & Sites', 'Code', 'Business', 'Sales', 'Productivity', 'Science & Healthcare', 'Education', 'Other']
const NAME_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
const SEG_RE = /^[A-Za-z0-9._-]+$/
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const SECRET_PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{16,}\b/, '疑似 API key（sk-…）'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, '疑似 GitHub token'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{16,}/, '疑似 Bearer token'],
  [/(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*["'][^"'\s]{16,}["']/i, '疑似硬编码凭据（带引号的字面量）'],
]

const errors = []
const warnings = []
const fail = (m) => errors.push(m)
const warn = (m) => warnings.push(m)

function walk(root) {
  const out = { entries: 0, files: 0, dirs: 0, bytes: 0, maxFile: 0, maxPath: 0, maxSeg: 0, maxDepth: 0, paths: [] }
  const stack = ['']
  while (stack.length > 0) {
    const rel = stack.pop()
    const abs = rel ? path.join(root, rel) : root
    const st = lstatSync(abs)
    out.entries++
    if (rel) {
      out.paths.push(rel)
      const segs = rel.split('/')
      out.maxPath = Math.max(out.maxPath, Buffer.byteLength(rel, 'utf8'))
      out.maxDepth = Math.max(out.maxDepth, segs.length)
      for (const s of segs) {
        out.maxSeg = Math.max(out.maxSeg, Buffer.byteLength(s, 'utf8'))
        if (!SEG_RE.test(s)) fail('路径段含非法字符：' + rel)
        if (s === '.' || s === '..' || s.endsWith('.')) fail('路径段非法：' + rel)
        if (RESERVED.test(s.replace(/\.[^.]*$/, ''))) fail('Windows 保留名：' + rel)
      }
      if (st.isSymbolicLink()) {
        fail('不允许符号链接：' + rel)
        continue
      }
      if (!st.isFile() && !st.isDirectory()) {
        fail('不允许的特殊条目：' + rel)
        continue
      }
    }
    if (st.isDirectory()) {
      out.dirs++
      for (const name of readdirSync(abs)) stack.push(rel ? rel + '/' + name : name)
    } else if (st.isFile()) {
      out.files++
      out.bytes += st.size
      out.maxFile = Math.max(out.maxFile, st.size)
    }
  }
  return out
}

function readJson(rel) {
  const abs = path.join(dir, rel)
  if (!existsSync(abs)) {
    fail('缺少文件：' + rel)
    return null
  }
  const raw = readFileSync(abs)
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) fail('JSON 带 BOM：' + rel)
  const text = raw.toString('utf8')
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    fail('JSON 解析失败：' + rel + ' · ' + e.message)
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('JSON 根不是对象：' + rel)
    return null
  }
  return parsed
}

if (!existsSync(dir)) {
  console.error('目录不存在：' + dir)
  process.exit(1)
}

const s = walk(dir)
const mib = (n) => (n / 1024 / 1024).toFixed(2) + ' MiB'
if (s.entries > LIMITS.entries) fail('条目数 ' + s.entries + ' > ' + LIMITS.entries)
if (s.files > LIMITS.files) fail('文件数 ' + s.files + ' > ' + LIMITS.files)
if (s.maxFile > LIMITS.fileBytes) fail('最大单文件 ' + mib(s.maxFile) + ' > 16 MiB')
if (s.bytes > LIMITS.totalBytes) fail('总大小 ' + mib(s.bytes) + ' > 64 MiB')
if (s.maxPath > LIMITS.pathBytes) fail('最长路径 ' + s.maxPath + ' bytes > ' + LIMITS.pathBytes)
if (s.maxSeg > LIMITS.segBytes) fail('最长路径段 ' + s.maxSeg + ' bytes > ' + LIMITS.segBytes)
if (s.maxDepth > LIMITS.depth) fail('最大路径深度 ' + s.maxDepth + ' > ' + LIMITS.depth)

const lower = new Map()
for (const p of s.paths) {
  const k = p.toLowerCase()
  if (lower.has(k)) fail('大小写不敏感冲突：' + p + ' 与 ' + lower.get(k))
  lower.set(k, p)
}

const manifest = readJson('.minimax-plugin/plugin.json')
if (manifest) {
  for (const f of ['schemaVersion', 'name', 'version', 'description', 'author', 'icon', 'category', 'exampleQueries', 'apps', 'mcpServers', 'skills']) {
    if (manifest[f] === undefined) fail('manifest 缺字段：' + f)
  }
  if (manifest.schemaVersion !== 1) fail('schemaVersion 必须是 1')
  if (typeof manifest.name !== 'string' || !NAME_RE.test(manifest.name)) fail('name 不合法：' + String(manifest.name))
  if (path.basename(dir) !== manifest.name) warn('目录名 ' + path.basename(dir) + ' 与 name ' + manifest.name + ' 不一致（本地包建议一致）')
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+].+)?$/.test(manifest.version)) fail('version 不是 SemVer：' + String(manifest.version))
  if (!CATEGORIES.includes(manifest.category)) fail('category 不在允许列表：' + String(manifest.category))
  if (!Array.isArray(manifest.exampleQueries) || manifest.exampleQueries.length === 0) fail('exampleQueries 必须是非空数组')
  else {
    for (const q of manifest.exampleQueries) if (typeof q !== 'string' || q.trim() === '') fail('exampleQueries 含空项')
    if (manifest.exampleQueries.length > 3) warn('exampleQueries 超过 3 条（上架表单上限 3）')
  }
  for (const key of ['apps', 'mcpServers', 'skills']) {
    if (!Array.isArray(manifest[key])) fail(key + ' 必须是数组')
  }
  const caps = (manifest.apps?.length || 0) + (manifest.mcpServers?.length || 0) + (manifest.skills?.length || 0) + (manifest.agents?.length || 0) + (manifest.hooks?.length || 0)
  if (caps === 0) fail('没有任何有效能力（apps/mcpServers/skills/agents/hooks 全空）')
  for (const key of ['icon', 'darkIcon']) {
    const v = manifest[key]
    if (v === undefined) continue
    if (typeof v !== 'string' || !/\.(png|jpg|jpeg|webp)$/.test(v)) fail(key + ' 必须是包内 png/jpg/jpeg/webp：' + String(v))
    else if (!existsSync(path.join(dir, v))) fail(key + ' 指向的文件不存在：' + v)
  }
  for (const ref of [...(manifest.mcpServers || []), ...(manifest.skills || []), ...(manifest.apps || [])]) {
    if (typeof ref !== 'string' || ref.startsWith('/') || ref.includes('..') || ref.includes('\\')) fail('引用路径不合法：' + String(ref))
    else if (!existsSync(path.join(dir, ref))) fail('引用路径不存在：' + ref)
  }

  for (const ref of manifest.mcpServers || []) {
    const mcp = readJson(ref)
    if (!mcp) continue
    if (mcp.schemaVersion !== 1) fail(ref + '：schemaVersion 必须是 1')
    if (!mcp.mcpServers || typeof mcp.mcpServers !== 'object' || Object.keys(mcp.mcpServers).length === 0) {
      fail(ref + '：mcpServers 必须是非空对象')
      continue
    }
    for (const [name, srv] of Object.entries(mcp.mcpServers)) {
      if (!NAME_RE.test(name)) fail(ref + '：服务器名不合法：' + name)
      if (!['stdio', 'streamable-http', 'sse'].includes(srv.type)) fail(ref + '：不支持的 transport：' + String(srv.type))
      for (const bad of ['auth', 'oauth', 'refresh', 'http']) if (bad in srv) fail(ref + '：不允许字段 ' + bad)
      if (srv.timeout !== undefined && (!Number.isInteger(srv.timeout) || srv.timeout <= 0)) fail(ref + '：timeout 必须是正整数毫秒')
      if (srv.type === 'stdio') {
        if (typeof srv.command !== 'string' || srv.command === '' || srv.command.includes('/') || srv.command.includes('\\')) {
          fail(ref + '：stdio.command 必须是 PATH 中的可执行名（不能含路径）：' + String(srv.command))
        }
        if (!Array.isArray(srv.args) || srv.args.some((a) => typeof a !== 'string')) fail(ref + '：args 必须是字符串数组')
        if (srv.env !== undefined) {
          if (typeof srv.env !== 'object' || srv.env === null) fail(ref + '：env 必须是对象')
          else for (const [k, v] of Object.entries(srv.env)) if (typeof v !== 'string') fail(ref + '：env.' + k + ' 必须是字符串')
        }
      }
      if (srv.type !== 'stdio' && typeof srv.url !== 'string') fail(ref + '：远程 transport 缺 url')
    }
  }

  for (const ref of manifest.skills || []) {
    const mm = /^skills\/([A-Za-z0-9._-]+)\/SKILL\.md$/.exec(ref)
    if (!mm) {
      fail('Skill 引用必须是 skills/<name>/SKILL.md：' + ref)
      continue
    }
    const abs = path.join(dir, ref)
    if (!existsSync(abs)) continue
    const text = readFileSync(abs, 'utf8')
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
    if (!fm) {
      fail(ref + '：缺少 YAML frontmatter')
      continue
    }
    const name = (fm[1].match(/^name:\s*(.+)$/m) || [])[1]
    const desc = (fm[1].match(/^description:\s*(.+)$/m) || [])[1]
    if (!name || name.trim() !== mm[1]) fail(ref + '：frontmatter name 必须等于目录名 ' + mm[1])
    if (!desc || desc.trim() === '') fail(ref + '：frontmatter description 不能为空')
  }
}

// 凭据扫描（只看文本文件）
for (const p of s.paths) {
  if (!/\.(json|md|mjs|js|ts|py|txt|yml|yaml)$/.test(p)) continue
  let text
  try {
    text = readFileSync(path.join(dir, p), 'utf8')
  } catch {
    continue
  }
  for (const [re, label] of SECRET_PATTERNS) {
    if (re.test(text)) warn(p + '：' + label)
  }
}

// 不允许安装期生命周期脚本
for (const p of s.paths) {
  if (path.basename(p) !== 'package.json') continue
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, p), 'utf8'))
    const scripts = pkg.scripts || {}
    for (const k of ['preinstall', 'install', 'postinstall']) if (k in scripts) fail(p + '：含安装生命周期脚本 ' + k)
  } catch {
    fail(p + '：JSON 解析失败')
  }
}

console.log('目录：' + dir)
console.log('条目 ' + s.entries + '/' + LIMITS.entries + ' · 文件 ' + s.files + '/' + LIMITS.files + ' · 总计 ' + mib(s.bytes) + ' · 最大单文件 ' + mib(s.maxFile))
for (const w of warnings) console.log('⚠ ' + w)
for (const e of errors) console.log('✗ ' + e)
if (errors.length > 0) {
  console.log('校验失败：' + errors.length + ' 个错误')
  process.exit(1)
}
console.log('✓ 校验通过（' + warnings.length + ' 个警告）')
