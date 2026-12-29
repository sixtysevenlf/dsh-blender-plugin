import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorMessage } from '../contracts/dynamic.js'
import type { HostContext } from './context.js'

export const BUNDLED_SKILL_PROVIDER = 'dsh-blender-plugin'
export const BUNDLED_SKILL_RANK = 600
export const BUNDLED_SKILL_DIR = fileURLToPath(
  new URL('../../skills/blender-modeling/', import.meta.url),
)
export interface BundledSkill {
  name: string
  description: string
  content: string
}
type SkillIdentity = { name: string; locator: string }
type ProviderContext = { signal?: AbortSignal; invalidate?: () => void }
type LookupOptions = { signal?: AbortSignal; cwd?: string }
export interface BundledSkillProvider {
  name: string
  list: (options?: LookupOptions) => Promise<SkillIdentity[]>
  get: (candidate?: SkillIdentity, options?: LookupOptions) => Promise<BundledSkill | undefined>
}
let bundledSkillCache: BundledSkill | null | undefined
let bundledSkillWarned = false

/** 解析 SKILL.md 的 YAML frontmatter（只取本插件需要的 name/description；不引 yaml 依赖）。 */
export function parseSkillFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)
  if (!m) return { meta: {}, body: raw }
  const meta: Record<string, string> = {}
  let key = ''
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (kv) {
      key = kv[1]
      let v = kv[2].trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
        v = v.slice(1, -1)
      meta[key] = v
      continue
    }
    // YAML 折叠/多行 continuation：缩进行并进上一个 key
    if (key && /^\s+\S/.test(line)) meta[key] = (meta[key] ? meta[key] + ' ' : '') + line.trim()
  }
  return { meta, body: raw.slice(m[0].length) }
}

export function readBundledSkill(): BundledSkill | null {
  if (bundledSkillCache !== undefined) return bundledSkillCache
  try {
    const raw = readFileSync(path.join(BUNDLED_SKILL_DIR, 'SKILL.md'), 'utf8')
    const { meta, body } = parseSkillFrontmatter(raw)
    const name = String(meta.name || '').trim()
    const description = String(meta.description || '').trim()
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !description) {
      bundledSkillCache = null
      return null
    }
    bundledSkillCache = { name, description, content: body }
    return bundledSkillCache
  } catch {
    bundledSkillCache = null
    return null
  }
}

export function createBundledSkillProvider(
  skill: BundledSkill | null = readBundledSkill(),
  directory = BUNDLED_SKILL_DIR,
  skillFile: string | null = path.join(directory, 'SKILL.md'),
): BundledSkillProvider | null {
  if (!skill) return null
  // Projected entries exist only in memory. A file path would let the host read unselected text.
  const locator = skillFile ?? `${BUNDLED_SKILL_PROVIDER}:${skill.name}`
  const metadata = {
    name: skill.name,
    description: skill.description,
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'bundled',
    provider: BUNDLED_SKILL_PROVIDER,
    resourceBase: { kind: 'directory', path: directory.split(path.sep).join('/') },
    ...(skillFile === null ? {} : { path: skillFile }),
  }
  return {
    name: BUNDLED_SKILL_PROVIDER,
    // Host waitWithAbort calls .then() on both operations, including missing lookups.
    list: async () => [{ ...metadata, rank: BUNDLED_SKILL_RANK, locator }],
    get: async (candidate) => {
      if (
        candidate !== undefined &&
        (candidate?.name !== metadata.name || candidate.locator !== locator)
      )
        return undefined
      return { ...metadata, content: skill.content }
    },
  }
}

/** A retained factory or a read already in flight must not outlive its registration. */
function mountedProvider(
  provider: BundledSkillProvider,
  signal: AbortSignal,
): BundledSkillProvider {
  async function read<T>(lookup: () => Promise<T>, missing: T): Promise<T> {
    if (signal.aborted) return missing
    const value = await lookup()
    return signal.aborted ? missing : value
  }
  return {
    name: provider.name,
    list: (...args) => read(() => provider.list(...args), []),
    get: (...args) => read(() => provider.get(...args), undefined),
  }
}

function warn(ctx: HostContext, message: string): void {
  try {
    ctx.logger?.warn?.(message)
  } catch {
    /* 日志失败不影响工具面 */
  }
}

/**
 * 把随包 skill 注册进宿主的 skills 注册表（可选能力，失败只告警）。
 * 用 ctx.inject(['skills'], cb) 延迟到服务可用时再注册：宿主若没有 skill 服务，
 * 这个子 fiber 一直待命即可，**不会**让插件本身起不来。
 */
export function registerBundledSkill(
  ctx: HostContext,
  provider: BundledSkillProvider | null = createBundledSkillProvider(),
): { readonly status: 'pending' | 'registered' | 'unavailable' } {
  let status: 'pending' | 'registered' | 'unavailable' = 'unavailable'
  const handle = {
    get status() {
      return status
    },
  }
  if (provider === null) {
    if (!bundledSkillWarned) {
      bundledSkillWarned = true
      warn(ctx, 'bundled skill 未注册，所选入口缺失或 frontmatter 不合法（不影响工具面）')
    }
    return handle
  }
  let active: AbortController | undefined
  const mount = (c: HostContext) => {
    active?.abort()
    const controller = new AbortController()
    active = controller
    const { signal } = controller
    const revoke = () => {
      if (signal.aborted) return
      status = 'unavailable'
      controller.abort()
    }
    const failed = (error: unknown) => {
      if (signal.aborted) return
      revoke()
      warn(ctx, 'bundled skill 注册失败：' + errorMessage(error) + '（不影响工具面）')
    }
    const registered = () => {
      if (!signal.aborted) status = 'registered'
    }
    try {
      if (!c.skills?.registerProvider) return revoke()
      status = 'pending'
      c.effect?.(() => revoke, 'bundled skill availability')
      const scoped = mountedProvider(provider, signal)
      const result = c.skills.registerProvider((context?: ProviderContext) => {
        if (context?.signal?.aborted) revoke()
        else context?.signal?.addEventListener('abort', revoke, { once: true, signal })
        return scoped
      })
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(registered, failed)
      } else registered()
    } catch (e: unknown) {
      failed(e)
    }
  }
  try {
    if (typeof ctx.inject === 'function') {
      status = 'pending'
      ctx.inject(['skills'], (c: HostContext) => mount(c))
    } else if (ctx.skills && typeof ctx.skills.registerProvider === 'function') mount(ctx)
  } catch (e: unknown) {
    active?.abort()
    status = 'unavailable'
    warn(ctx, 'bundled skill 挂载失败：' + errorMessage(e) + '（不影响工具面）')
  }
  return handle
}
