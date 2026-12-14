/** Headless selection bridge (conversation.input.dock). */
import { asRecord } from '../../contracts/dynamic.js'
import { SELECTION_POLL_MS } from './data.js'
import type { DataApi } from './data.js'
import type { Obj, ReactLike } from './context.js'

type Element = ReturnType<ReactLike['createElement']>

export interface BridgeDeps {
  React: ReactLike
  data: DataApi
}

export function createSelectionBridge(deps: BridgeDeps): (props: Obj) => Element | null {
  const { React, data } = deps
  function BlenderSelectionBridge(props: Obj): Element | null {
    const p = props || {}
    const sessionId =
      p.sessionId !== undefined && p.sessionId !== null ? p.sessionId : p.blenderSessionId
    const inputActions = p.inputActions || null
    const fallbackInput = p.blenderInput || null
    const lastSeqRef = React.useRef(0)
    const busyRef = React.useRef(false)
    const failCountRef = React.useRef(0)
    const sessionRef = React.useRef(sessionId)
    const actionsRef = React.useRef(inputActions)
    const fallbackRef = React.useRef(fallbackInput)
    sessionRef.current = sessionId
    actionsRef.current = inputActions
    fallbackRef.current = fallbackInput

    React.useEffect(() => {
      let alive = true
      let timer = 0
      function schedule(): void {
        if (!alive) return
        timer = window.setTimeout(tick, SELECTION_POLL_MS)
      }
      async function tick(): Promise<void> {
        try {
          if (busyRef.current || !sessionRef.current) {
            schedule()
            return
          }
          const res = await data.fetchJSON(data.backend() + '/host/selection/latest', {
            cache: 'no-store',
          })
          const body = asRecord(res && res.body)
          if (alive && body.ok === true && body.unconsumed === true && body.selection) {
            const seq = Number(body.seq) || 0
            if (seq > lastSeqRef.current) {
              lastSeqRef.current = seq
              busyRef.current = true
              let out: { ok: boolean; how?: string; reason?: string } = {
                ok: false,
                reason: 'bridge_error',
              }
              try {
                out = await data.applySelectionToDraft(
                  {
                    sessionId: String(sessionRef.current || ''),
                    inputActions: actionsRef.current as never,
                    fallbackInput: fallbackRef.current as never,
                  },
                  { selection: body.selection },
                )
              } catch (e) {
                out = { ok: false, reason: 'bridge_exception:' + data.errText(e) }
              }
              if (out.ok === true) {
                failCountRef.current = 0
                try {
                  await data.postJSON(data.backend() + '/host/selection/consume', {
                    seq,
                    ok: true,
                    how: out.how || 'actions',
                  })
                } catch {
                  /* local lastSeq already blocks duplicates */
                }
                busyRef.current = false
              } else {
                failCountRef.current += 1
                if (failCountRef.current === 1) {
                  data.notifyError(
                    { fallbackInput: fallbackRef.current },
                    'Blender 选中未写入草稿：' + String(out.reason || 'unknown'),
                  )
                }
                if (failCountRef.current >= 3) {
                  try {
                    await data.postJSON(data.backend() + '/host/selection/consume', {
                      seq,
                      ok: false,
                      reason: String(out.reason || 'unknown'),
                    })
                  } catch {
                    /* ignore */
                  }
                  failCountRef.current = 0
                } else {
                  lastSeqRef.current = seq - 1
                }
                busyRef.current = false
              }
            }
          }
        } catch {
          /* silent: the bridge must not affect the conversation */
        }
        schedule()
      }
      void tick()
      return () => {
        alive = false
        if (timer) window.clearTimeout(timer)
      }
    }, [])
    return null
  }
  return BlenderSelectionBridge
}
