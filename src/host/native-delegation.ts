import type { HostContext } from './context.js'

interface NativeAgent {
  id: string
  options?: { subagentDepth?: number }
  session: {
    id: string
    header: { id: string; origin?: string; parentSession?: string; delegationDepth?: number }
  }
}
interface Published {
  id: string
  local: boolean
  parentSessionId: string
  runId: string
  provider: string
}
interface Services {
  agents: { get(id: string): NativeAgent | undefined }
  subagents: {
    rootOf(agent: NativeAgent): NativeAgent
    getProvider(
      name: string,
    ): { name: string; continuable: boolean; inheritsParentContext: boolean } | undefined
  }
  on(name: 'subagent/start' | 'subagent/end', receive: (event: Published) => void): unknown
  on(name: 'agent/disposed', receive: (event: { agent: NativeAgent }) => void): unknown
  effect(install: () => () => void, label: string): unknown
}
export interface Delegation {
  readonly parentId: string
  readonly childId: string
  readonly runId: string
  live(): boolean
  onEnd(listener: () => void): void | (() => void)
}
// Native object capabilities, never a process-wide lookup by a model-supplied name.
const children = new WeakMap<object, Delegation>()
const parents = new WeakMap<object, Map<string, Delegation>>()
export function activeDelegation(agent: unknown, childId?: string): Delegation | undefined {
  if (!agent || typeof agent !== 'object') return
  const link = childId === undefined ? children.get(agent) : parents.get(agent)?.get(childId)
  return link?.live() ? link : undefined
}
function depthIs(a: NativeAgent, expected: number) {
  const saved = a.session.header.delegationDepth ?? 0,
    runtime = a.options?.subagentDepth ?? 0
  return (
    [saved, runtime].every((n) => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0)) &&
    saved === expected &&
    runtime <= expected
  )
}
function eligible(ctx: Services, parent: NativeAgent, child: NativeAgent, info: Published) {
  const p = ctx.subagents.getProvider('spawn')
  return (
    info.local === true &&
    info.provider === 'spawn' &&
    p?.name === 'spawn' &&
    p.continuable === true &&
    p.inheritsParentContext === false &&
    [info.id, info.parentSessionId, info.runId].every(
      (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 256 && !v.includes('|'),
    ) &&
    parent.id === info.parentSessionId &&
    child.id === info.id &&
    child.id !== parent.id &&
    [parent, child].every(
      (a) =>
        a.session.id === a.id &&
        a.session.header.id === a.id &&
        ctx.agents.get(a.id) === a &&
        ctx.subagents.rootOf(a) === parent,
    ) &&
    depthIs(parent, 0) &&
    depthIs(child, 1) &&
    parent.session.header.origin !== 'subagent' &&
    child.session.header.origin === 'subagent' &&
    child.session.header.parentSession === parent.id
  )
}
function observe(ctx: Services) {
  let disposed = false
  const active = new Map<
    string,
    { parent: NativeAgent; child: NativeAgent; link: Delegation; end: () => void }
  >()
  const close = () => {
    disposed = true
    for (const item of active.values()) item.end()
  }
  ctx.effect(() => close, 'native Blender delegation')
  ctx.on('subagent/start', (event) => {
    if (disposed) return
    const info = { ...event },
      parent = ctx.agents.get(info.parentSessionId),
      child = ctx.agents.get(info.id)
    if (!parent || !child) return
    const provider = ctx.subagents.getProvider('spawn')
    const valid = () => {
      try {
        return (
          !disposed &&
          provider === ctx.subagents.getProvider('spawn') &&
          eligible(ctx, parent, child, info)
        )
      } catch {
        return false
      }
    }
    if (!valid()) return
    const previous = active.get(info.id)
    if (previous?.link.runId === info.runId) return
    previous?.end()
    const members = parents.get(parent) ?? new Map<string, Delegation>()
    const listeners = new Set<() => void>()
    let ended = false
    const end = () => {
      if (ended) return
      ended = true
      if (active.get(info.id)?.link === link) active.delete(info.id)
      if (children.get(child) === link) children.delete(child)
      if (members.get(info.id) === link) members.delete(info.id)
      for (const listener of listeners) listener()
      listeners.clear()
    }
    const link: Delegation = {
      parentId: parent.id,
      childId: child.id,
      runId: info.runId,
      live() {
        if (!ended && !valid()) end()
        return !ended
      },
      onEnd(listener) {
        if (ended) listener()
        else listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    }
    active.set(child.id, { parent, child, link, end })
    children.set(child, link)
    members.set(child.id, link)
    parents.set(parent, members)
  })
  ctx.on('subagent/end', (info) => {
    const item = active.get(info.id)
    if (item && item.link.runId === info.runId) item.end()
  })
  ctx.on('agent/disposed', ({ agent }) => {
    for (const item of active.values())
      if (item.parent === agent || item.child === agent) item.end()
  })
}
export function installNativeDelegation(ctx: HostContext) {
  const profile = ctx.profileContext?.name
  if (!['web', 'desktop'].includes(profile ?? '') || typeof ctx.inject !== 'function') return
  ctx.inject(['agents', 'subagents'], (scope) => {
    const services = scope as unknown as Services
    if (services.agents && services.subagents) observe(services)
  })
}
