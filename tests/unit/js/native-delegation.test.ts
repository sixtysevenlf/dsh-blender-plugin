import { describe, expect, it } from 'vitest'
import { callerFromExec } from '../../../src/host/exec-context.js'
import type { HostContext } from '../../../src/host/context.js'

function fixture() {
  const root = { id: 'root', options: {}, session: { id: 'root', header: { id: 'root' } } }
  const child = {
    id: 'child',
    options: { subagentDepth: 1 },
    session: {
      id: 'child',
      header: { id: 'child', origin: 'subagent', parentSession: 'root', delegationDepth: 1 },
    },
  }
  const agents = new Map<string, unknown>([
    ['root', root],
    ['child', child],
  ])
  const provider = { name: 'spawn', continuable: true, inheritsParentContext: false }
  const owner = new Map<object, object>([
    [root, root],
    [child, root],
  ])
  const events = new Map<string, (e: unknown) => void>()
  let cleanup = () => {}
  const scope = {
    agents,
    subagents: { rootOf: (a: object) => owner.get(a), getProvider: () => provider },
    on: (name: string, fn: (e: unknown) => void) => events.set(name, fn),
    effect: (fn: () => () => void) => {
      cleanup = fn()
    },
  }
  const ctx = {
    profileContext: { name: 'web' },
    inject: (_keys: string[], fn: (s: unknown) => void) => fn(scope),
  } as unknown as HostContext
  const info = {
    id: 'child',
    runId: 'run-1',
    parentSessionId: 'root',
    provider: 'spawn',
    local: true,
  }
  const emit = (name: string, data: unknown) => events.get(name)?.(data)
  return {
    ctx,
    root,
    child,
    provider,
    owner,
    agents,
    emit,
    info,
    start: () => emit('subagent/start', info),
    dispose: () => cleanup(),
  }
}

describe('native one-level delegation', () => {
  it('never promotes an unproven child before activation or on partial metadata', () => {
    const { child } = fixture()
    for (const agent of [
      child,
      { ...child, role: 'main' },
      { id: 'child', role: 'subagent', session: { id: 'child' } },
      { id: 'child', session: { id: 'child', header: { origin: 'subagent' } } },
    ]) {
      expect(callerFromExec({ agent })).toMatchObject({
        role: 'subagent',
        dshSessionId: 'child',
        agentId: 'child',
      })
    }
  })
  it('requires the exact active pair and preserves two real session identifiers', async () => {
    const { installNativeDelegation, activeDelegation } =
      await import('../../../src/host/native-delegation.js')
    const f = fixture()
    installNativeDelegation(f.ctx)
    expect(activeDelegation(f.child)).toBeUndefined()
    f.start()
    const link = activeDelegation(f.child)
    expect(link).toMatchObject({ parentId: 'root', childId: 'child', runId: 'run-1' })
    expect(activeDelegation(f.root, 'child')).toBe(link)
    expect(activeDelegation({ ...f.child })).toBeUndefined()
    expect(activeDelegation({ ...f.root }, 'child')).toBeUndefined()
    expect(callerFromExec({ agent: f.child })).toMatchObject({
      role: 'subagent',
      parentAgentId: 'root',
      agentId: 'child',
      dshSessionId: 'child',
    })
    expect(callerFromExec({ agent: f.root })).toMatchObject({ role: 'main', dshSessionId: 'root' })
    f.dispose()
    expect(activeDelegation(f.child)).toBeUndefined()
  })
  it.each([
    'foreign',
    'nested',
    'missing-parent',
    'unpublished',
    'different-root',
    'provider',
    'depth',
    'restore',
    'different-object',
  ])('does not accept %s as delegation', async (mode) => {
    const { installNativeDelegation, activeDelegation } =
      await import('../../../src/host/native-delegation.js')
    const f = fixture()
    installNativeDelegation(f.ctx)
    if (mode === 'foreign') f.info.local = false
    if (mode === 'nested') f.child.session.header.delegationDepth = 2
    if (mode === 'missing-parent') f.agents.delete('root')
    if (mode === 'unpublished') f.child.session.header.origin = 'fork'
    if (mode === 'different-root') f.owner.set(f.child, {})
    if (mode === 'provider') f.provider.inheritsParentContext = true
    if (mode === 'depth') f.child.options.subagentDepth = -1
    if (mode === 'restore') f.info.runId = ''
    if (mode === 'different-object') f.agents.set('child', { ...f.child })
    f.start()
    expect(activeDelegation(f.child)).toBeUndefined()
    expect(activeDelegation(f.root, 'child')).toBeUndefined()
    f.dispose()
  })
  it.each(['end', 'parent', 'child', 'replace', 'unload', 'changedRoot', 'provider'])(
    'retires the live relation on %s and never revives a stale reference',
    async (mode) => {
      const { installNativeDelegation, activeDelegation } =
        await import('../../../src/host/native-delegation.js')
      const f = fixture()
      installNativeDelegation(f.ctx)
      f.start()
      const link = activeDelegation(f.child)!
      expect(link.live()).toBe(true)
      if (mode === 'end') f.emit('subagent/end', f.info)
      if (mode === 'parent') f.emit('agent/disposed', { agent: f.root })
      if (mode === 'child') f.emit('agent/disposed', { agent: f.child })
      if (mode === 'replace') f.agents.set('child', { ...f.child })
      if (mode === 'unload') f.dispose()
      if (mode === 'changedRoot') f.owner.set(f.child, {})
      if (mode === 'provider') f.provider.continuable = false
      expect(link.live()).toBe(false)
      expect(activeDelegation(f.child)).toBeUndefined()
      f.agents.set('child', f.child)
      f.owner.set(f.child, f.root)
      f.provider.continuable = true
      expect(link.live()).toBe(false)
      f.dispose()
    },
  )
  it('does not let a late end retire another activation', async () => {
    const { installNativeDelegation, activeDelegation } =
      await import('../../../src/host/native-delegation.js')
    const f = fixture()
    installNativeDelegation(f.ctx)
    f.start()
    const old = activeDelegation(f.child)!
    f.emit('subagent/end', f.info)
    f.emit('subagent/start', { ...f.info, runId: 'fresh' })
    f.emit('subagent/end', f.info)
    expect(activeDelegation(f.child)?.runId).toBe('fresh')
    expect(old.live()).toBe(false)
    f.dispose()
  })
})
