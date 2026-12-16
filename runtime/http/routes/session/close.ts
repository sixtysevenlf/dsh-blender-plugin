// /session 路由：lease / release（拆分）
import type { HttpRouteDeps } from '../deps.js'
import type { RequestContext } from '../../context.js'
import { dispatchSessionAction } from './api.js'
import { dispatchHostSwitchAction, isHostSwitchAction } from '../../../core/sessions/switch.js'
import { gatewayHostId } from '../../../gateway/owner.js'

export function createLeaseHandler(E: HttpRouteDeps) {
  const { leaseAcquire, leaseView, releaseStaleLease, sessionRegistry } = E
  return async function lease(ctx: RequestContext): Promise<void> {
    const payload = ctx.payload
    if (typeof payload.action === 'string' && payload.action) {
      // D13: host-scoped switch actions branch before the normal caller gate.
      if (isHostSwitchAction(payload.action)) {
        const owner = (
          typeof E.gatewayOwner === 'function'
            ? (E.gatewayOwner as () => { hostId?: string } | null)()
            : null
        )?.hostId
        const ownerHostId = owner || gatewayHostId()
        const result = await dispatchHostSwitchAction(
          sessionRegistry.switchController,
          payload.action,
          payload,
          {
            ownerHostId,
            headers: ctx.headerSnapshot ?? {
              hostId: '',
              hostIdPresent: false,
              sessionIdPresent: false,
              agentIdPresent: false,
              agentRolePresent: false,
            },
          },
        )
        ctx.json(result.status, result.body)
        return
      }
      const result = await dispatchSessionAction(
        sessionRegistry,
        ctx.caller,
        payload.action,
        payload,
      )
      const { status, body } = result
      ctx.json(status, body)
      return
    }
    const holder = String(payload.holder || 'anonymous')
    releaseStaleLease('op=lease 到达时探活发现持有者进程不存在') // v0.9.4
    if (payload.renewOnly) {
      // 心跳：只有本来就持有租约时才续期 —— 不在空闲时抢占，避免多会话互相锁死
      const v = leaseView()
      if (v.active && v.holder === holder) {
        const rr = leaseAcquire(holder, payload.ttlMs, false, payload.scope)
        ctx.json(200, { ok: true, lease: 'lease' in rr ? rr.lease : null, renewed: true })
      } else {
        ctx.json(200, { ok: true, lease: v, renewed: false })
      }
      return
    }
    const r = leaseAcquire(holder, payload.ttlMs, !!payload.force, payload.scope)
    if ('denied' in r) {
      const otherScope = leaseView().scope || null
      ctx.json(409, {
        ok: false,
        error: 'leased',
        holder: r.holder,
        expiresInMs: r.expiresInMs,
        holderScope: otherScope,
        hint:
          '另一个会话持有写权限租约；force:true 可抢占，或等 ' +
          Math.round(r.expiresInMs / 1000) +
          's 后重试',
      })
      return
    }
    ctx.json(200, {
      ok: true,
      lease: 'lease' in r ? r.lease : null,
      renewed: !!payload.renewOnly,
    })
    return
  }
}

export function createReleaseHandler(E: HttpRouteDeps) {
  const { leaseView, leaseRelease, sessionRegistry } = E
  return async function release(ctx: RequestContext): Promise<void> {
    const payload = ctx.payload
    const caller = ctx.caller
    if (caller) {
      const result = sessionRegistry.release(
        caller,
        payload.sessionId === undefined ? undefined : String(payload.sessionId),
      )
      const status = result.ok ? 200 : 409
      ctx.json(status, result as unknown as Record<string, unknown>)
      return
    }
    const want = String(payload.holder || '')
    const released = leaseRelease(want)
    ctx.json(200, { ok: true, released: released, lease: leaseView() })
    return
  }
}
