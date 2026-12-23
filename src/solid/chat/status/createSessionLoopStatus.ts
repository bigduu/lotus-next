import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js"
import { isApiError } from "@services/api/errors"
import { agentClient } from "@services/chat/AgentService"
import { readSessionLoopStatus, type SessionLoopStatus } from "@services/chat/sessionLoop"

const refreshIntervalMs = 30_000
const recentLoopLimit = 32

export type SessionLoopView = SessionLoopStatus & { stale: boolean }

function loopView({ session_id, loop }: SessionLoopStatus, stale = false): SessionLoopView {
  return { session_id, stale, loop: loop ? {
    state: loop.state, next_fire_at: loop.next_fire_at, last_run_status: loop.last_run_status === "running" ? "running" : null,
  } : null }
}

// Keep task details and transient Inbox observations out of restored markers.
function liveView(status: SessionLoopStatus): SessionLoopView {
  const view = loopView(status)
  const source = status.loop
  if (view.loop && source) {
    if (typeof source.prompt === "string") view.loop.prompt = source.prompt
    if (source.mode) view.loop.mode = source.mode
    if (source.state === "stopped" && source.inbox_attention === "blocked_activation") {
      view.loop.inbox_attention = source.inbox_attention
    }
    const seconds = source.interval_seconds
    if (seconds && Number.isSafeInteger(seconds) && seconds > 0) view.loop.interval_seconds = seconds
    if (source.expires_at && Number.isFinite(Date.parse(source.expires_at))) view.loop.expires_at = source.expires_at
  }
  return view
}

function restoreRecentLoops(key: string | undefined) {
  const recent = new Map<string, SessionLoopView>()
  if (!key) return recent
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]")
    if (Array.isArray(saved)) {
      for (const entry of saved.slice(-recentLoopLimit)) {
        const id: unknown = entry?.session_id
        if (typeof id !== "string" || !id || id.length > 512) continue
        try {
          const status = readSessionLoopStatus(entry, id, { action: "status" })
          if (status.loop) recent.set(id, loopView(status, true))
        } catch { /* ignore malformed entries */ }
      }
    }
  } catch { /* storage is optional for these indicators */ }
  return recent
}

export function createSessionLoopStatus(
  sessionId: Accessor<string | null>,
  running: Accessor<boolean>,
  automaticReads: boolean,
  backendScope?: string,
) {
  // Chat state can replace the active session record during a turn.
  const activeSessionId = createMemo(sessionId)
  const [snapshot, setSnapshot] = createSignal<SessionLoopView | null>(null)
  const [readFailed, setReadFailed] = createSignal(false)
  const storageKey = backendScope ? `lotus-next.recent-loops.v1.${encodeURIComponent(backendScope)}` : undefined
  const recentLoops = restoreRecentLoops(automaticReads ? storageKey : undefined)
  let confirmedSupport = automaticReads
  let refreshCurrent: ((explicit?: boolean) => void) | undefined
  let acceptCurrent: ((status: SessionLoopView) => void) | undefined

  const saveRecentLoops = () => {
    if (!storageKey) return
    try {
      const value = JSON.stringify([...recentLoops.values()])
      if (sessionStorage.getItem(storageKey) !== value) sessionStorage.setItem(storageKey, value)
    } catch { /* retain the in-page snapshot */ }
  }
  const publish = (status: SessionLoopView) => {
    recentLoops.delete(status.session_id)
    // A restored marker can identify the loop but cannot repopulate its editor.
    if (status.loop) recentLoops.set(status.session_id, loopView(status, true))
    if (recentLoops.size > recentLoopLimit) recentLoops.delete(recentLoops.keys().next().value!)
    saveRecentLoops()
  }

  createEffect(activeSessionId, (id) => {
    setReadFailed(false)
    setSnapshot(id ? recentLoops.get(id) ?? null : null)
    if (!id) return

    let request: AbortController | undefined
    let refreshPending = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let supported = confirmedSupport
    const activeSession = () => untrack(activeSessionId) === id
    const visible = () => document.visibilityState !== "hidden" && activeSession()

    const cancelRead = () => {
      const current = request
      request = undefined
      refreshPending = false
      current?.abort()
    }
    const schedule = () => {
      clearTimeout(timer)
      if (supported && visible()) timer = setTimeout(refresh, refreshIntervalMs)
    }
    const refresh = () => {
      clearTimeout(timer)
      if (!supported || !visible()) return

      if (request) {
        refreshPending = true
        return
      }
      const current = new AbortController()
      request = current
      const ownsRead = () => request === current && !refreshPending && !current.signal.aborted && activeSession()
      void agentClient.applySessionLoop(id, { action: "status" }, current.signal).then((status) => {
        if (!ownsRead()) return
        const confirmed = liveView(status)
        confirmedSupport = true
        setReadFailed(false)
        publish(confirmed)
        setSnapshot(confirmed)
      }).catch((error: unknown) => {
        if (!ownsRead()) return
        setReadFailed(true)
        const code = isApiError(error) ? error.status : null
        if (code === 401 || code === 403) {
          recentLoops.delete(id)
          saveRecentLoops()
          supported = false
          setSnapshot(null)
          return
        }
        const last = recentLoops.get(id)
        if (code === 405 || code === 501 || (code === 404 && !last)) supported = false
        setSnapshot(last ?? null)
      }).finally(() => {
        if (request !== current) return
        request = undefined
        if (refreshPending) {
          refreshPending = false
          refresh()
        } else {
          schedule()
        }
      })
    }
    const visibilityChanged = () => {
      if (visible()) refresh()
      else {
        cancelRead()
        clearTimeout(timer)
      }
    }
    refreshCurrent = (explicit) => {
      if (explicit) {
        supported = true
        setReadFailed(false)
        if (request) return
      }
      refresh()
    }
    acceptCurrent = (status) => {
      if (status.session_id !== id || !activeSession()) return
      // A GET that began before a command acknowledgement cannot replace it.
      cancelRead()
      supported = true
      setReadFailed(false)
      setSnapshot(status)
      schedule()
    }
    document.addEventListener("visibilitychange", visibilityChanged)
    refresh()
    return () => {
      cancelRead()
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
      const id = activeSessionId()
      if (!id) return null
      const current = snapshot()
      return current?.session_id === id ? current : recentLoops.get(id) ?? null
    },
    accept(status: SessionLoopStatus) {
      const confirmed = liveView(status)
      confirmedSupport = true
      publish(confirmed)
      acceptCurrent?.(confirmed)
    },
    refresh() { refreshCurrent?.() },
    recheck(id: string) {
      // A lost acknowledgement can mean the server already applied the change.
      if (id !== activeSessionId()) return
      setSnapshot(recentLoops.get(id) ?? null)
      refreshCurrent?.()
    },
    inspect() { refreshCurrent?.(true) },
    get readFailed() { return readFailed() },
  }
}
