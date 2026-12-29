import { expect, it } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { freePort } from '../../helpers/backend.js'
import { useIsolatedHome } from '../../helpers/isolated-home.js'
import { spawnGatewayChild, killGatewayTree } from '../../../src/host/backend/spawn.js'
import { hostIdentity } from '../../../src/host/backend/host-id.js'
import { issueDelegation } from '../../../src/host/backend/delegation-channel.js'
import { EXEC_CTX } from '../../../src/contracts/exec-context.js'
import { createGatewayClient } from '../../../src/gateway-client/index.js'

const home = useIsolatedHome('dsh-private-delegation-')
it('passes a bound query through a real supervised Gateway and removes the private channel on exit', async () => {
  const port = await freePort(),
    baseUrl = `http://127.0.0.1:${port}`
  const child = spawnGatewayChild(port, { DSH_BLENDER_HOME: home, DSH_BLENDER_WORKDIR: home })
  const client = createGatewayClient({ baseUrl })
  const caller = {
    hostId: hostIdentity(),
    agentId: 'child',
    dshSessionId: 'child',
    parentAgentId: 'root',
    role: 'subagent' as const,
  }
  let alive = true
  const link = {
    parentId: 'root',
    childId: 'child',
    runId: 'case',
    live: () => alive,
    onEnd: () => {},
  }
  const request = { method: 'POST' as const, path: '/lease', body: { action: 'list' } }
  const query = (alter: boolean) =>
    EXEC_CTX.run(
      {
        caller,
        proof: (p, m, path, body) =>
          issueDelegation(p, link, caller, m, path, alter ? body + ' ' : body),
      },
      () => client.requestJson(request),
    )
  try {
    for (let i = 0; i < 75 && !(await client.health()); i++) await delay(100)
    expect(await client.health()).toBeTruthy()
    expect(child.connected).toBe(true)
    expect(await query(false)).toMatchObject({ ok: true, value: { ok: true, sessions: [] } })
    expect(await query(true)).toMatchObject({ ok: false, failure: { code: 'scope_forbidden' } })
    alive = false
    expect((await query(false)).ok).toBe(false)
  } finally {
    await killGatewayTree(child)
  }
  expect(() => issueDelegation(port, link, caller, 'POST', '/lease', '{}')).toThrow()
}, 25000)
