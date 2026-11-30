import { createEffect, createSignal, type Accessor } from "solid-js"
import { isApiError } from "@services/api/errors"
import { agentClient } from "@services/chat/AgentService"
import type { SessionLoopStatus } from "@services/chat/sessionLoop"

const refreshIntervalMs = 30_000

export type SessionLoopView = SessionLoopStatus & { stale: boolean }

export function createSessionLoopStatus(
  sessionId: Accessor<string | null>,
  running: Accessor<boolean>,
  automaticReads: boolean,
) {
  const [snapshot, setSnapshot] = createSignal<SessionLoopView | null>(null)
  let confirmedSupport = automaticReads
  let refreshCurrent: (() => void) | undefined
  let acceptCurrent: ((status: SessionLoopStatus) => void) | undefined

  createEffect(sessionId, (id) => {
    setSnapshot(null)
    if (!id) return

    let request: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let supported = confirmedSupport
    const visible = () => document.visibilityState !== "hidden" && sessionId() === id

    const schedule = () => {
      clearTimeout(timer)
      if (supported && visible()) timer = setTimeout(refresh, refreshIntervalMs)
    }
    const refresh = () => {
      clearTimeout(timer)
      if (!supported || !visible()) return

      request?.abort()
      const current = new AbortController()
      request = current
      const ownsRead = () => request === current && !current.signal.aborted && sessionId() === id
      void agentClient.applySessionLoop(id, { action: "status" }, current.signal).then((status) => {
        if (ownsRead()) setSnapshot({ ...status, stale: false })
      }).catch((error: unknown) => {
        if (!ownsRead()) return
        if (isApiError(error) && [403, 404, 405, 501].includes(error.status)) {
          supported = false
          setSnapshot(null)
        } else {
          setSnapshot((last) => last?.loop ? { ...last, stale: true } : null)
        }
      }).finally(() => {
        if (request === current) {
          request = undefined
          schedule()
        }
      })
    }
    const visibilityChanged = () => {
      if (visible()) refresh()
      else {
        request?.abort()
        clearTimeout(timer)
      }
    }
    refreshCurrent = refresh
    acceptCurrent = (status) => {
      if (status.session_id !== id || sessionId() !== id) return
      // A GET that began before a command acknowledgement cannot replace it.
      request?.abort()
      request = undefined
      supported = true
      confirmedSupport = true
      setSnapshot({ ...status, stale: false })
      schedule()
    }
    document.addEventListener("visibilitychange", visibilityChanged)
    refresh()
    return () => {
      request?.abort()
      request = undefined
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", visibilityChanged)
      refreshCurrent = undefined
      acceptCurrent = undefined
    }
  })
  createEffect(running, (active, previous) => {
    if (previous !== undefined && active !== previous) refreshCurrent?.()
  })

  return {
    get snapshot() {
      const current = snapshot()
      return current?.session_id === sessionId() ? current : null
    },
    accept(status: SessionLoopStatus) { acceptCurrent?.(status) },
  }
}
