import { createSignal, onSettled } from "solid-js"
import { getBackendStorageScope, isApiError } from "@services/api"
import { followupApi, type FollowupAction, type FollowupSnapshot, type FollowupStatus } from "@services/personalFollowups"
import { browserLocale, snapshotStatus, type FollowupLauncher, type FollowupView } from "./model"

type ReloadNotice = "followups_conflict" | "followups_action_denied"
type ErrorKey = ReloadNotice | "followups_denied" | "followups_unavailable" | "followups_invalid" | "followups_uncertain"

export function createFollowups(register: (launcher?: FollowupLauncher) => void) {
  const [status, setStatus] = createSignal<FollowupStatus>()
  // Solid batches signal changes. Bind reads and writes to the live panel
  // synchronously, including the click that opened or replaced a snapshot.
  type Panel = { snapshot?: FollowupSnapshot }
  let panel: Panel | undefined
  const [dialog, render] = createSignal<Panel>()
  const open = () => !!dialog()
  const snapshot = () => dialog()?.snapshot
  function display(next?: Panel) {
    panel = next
    render(next)
  }
  const [view, setView] = createSignal<FollowupView>("watches")
  const [loading, setLoading] = createSignal(false)
  const [writing, setWriting] = createSignal(false)
  const [error, setError] = createSignal<ErrorKey>()
  const [saved, setSaved] = createSignal(false)
  const [dismissed, setDismissed] = createSignal<string>()
  const scope = getBackendStorageScope()
  let alive = true
  let denied = false
  let opener: HTMLElement | undefined
  let read: AbortController | undefined
  let poll: AbortController | undefined
  let write: AbortController | undefined
  const current = () => alive && !denied && getBackendStorageScope() === scope
  const busy = () => loading() || writing()
  const notice = (s = status()) => {
    return s && (s.paused || s.proposed || s.unread) ? [s.paused, s.proposed, s.unread].join("/") : undefined
  }
  function updateStatus(next: FollowupStatus) {
    if (notice(next) !== dismissed()) setDismissed(undefined)
    setStatus(next)
  }
  function revoke(failure: unknown) {
    if (!isApiError(failure) || ![401, 403, 404].includes(failure.status)) return false
    denied = true
    setStatus(undefined)
    if (panel) display({})
    setError("followups_denied")
    register(undefined)
    return true
  }
  function accept(data: FollowupSnapshot) {
    display({ snapshot: data })
    updateStatus(snapshotStatus(data))
  }
  // The host decides when to check. This client only reads aggregate counts
  // while a foreground view exists, never a report body or a message.
  async function refreshStatus() {
    if (!current() || document.hidden || poll || read || write) return
    const request = poll = new AbortController()
    try {
      const next = await followupApi.status(request.signal)
      if (current() && poll === request) updateStatus(next)
    } catch (failure) {
      if (current() && poll === request) revoke(failure)
    } finally {
      if (poll === request) poll = undefined
    }
  }
  function stopStatus() {
    poll?.abort()
    poll = undefined
  }
  async function load(afterRead?: ReloadNotice) {
    if (!current() || !panel || write || read) return
    stopStatus()
    const request = read = new AbortController()
    setSaved(false)
    setLoading(true)
    setError(undefined)
    try {
      const next = await followupApi.load(request.signal)
      if (!current() || read !== request) return
      accept(next)
      if (afterRead) setError(afterRead)
    } catch (failure) {
      if (!current() || read !== request || revoke(failure)) return
      display({})
      setError("followups_unavailable")
    } finally {
      if (read === request) {
        read = undefined
        setLoading(false)
      }
    }
  }
  function show(button: HTMLElement, tab: FollowupView = "watches") {
    if (!current() || panel) return
    opener = button
    display({})
    setView(tab)
    void load()
  }
  function close() {
    if (write) return
    read?.abort()
    read = undefined
    setLoading(false)
    display()
    setSaved(false)
    setError(undefined)
  }
  async function apply(action: FollowupAction, source: FollowupSnapshot) {
    if (!current() || write || read || panel?.snapshot !== source) return
    stopStatus()
    const request = write = new AbortController()
    setWriting(true)
    setError(undefined)
    setSaved(false)
    const initial = source.settings === null && (action.action === "start" || action.action === "resume")
    let recover: ReloadNotice | undefined
    try {
      const result = await followupApi.apply(initial ? { ...action, ...browserLocale() } : action,
        source.revision, request.signal)
      if (!current() || write !== request) return
      accept(result)
      setSaved(true)
    } catch (failure) {
      if (!current() || write !== request) return
      const code = isApiError(failure) ? failure.status : undefined
      if (code === 400) {
        setError("followups_invalid")
        return
      }
      // A disabled source can reject a write while cancellation is still
      // allowed. Drop private state and check read access once, never replay.
      display({})
      if (code === 403) {
        setStatus(undefined)
        recover = "followups_action_denied"
      } else if (code === 409) recover = "followups_conflict"
      else if (!revoke(failure)) setError("followups_uncertain")
    } finally {
      if (write === request) {
        write = undefined
        setWriting(false)
        if (recover) void load(recover)
      }
    }
  }
  onSettled(() => {
    register({ get status() { return status() }, open: show })
    const check = () => { if (document.hidden) stopStatus(); else void refreshStatus() }
    const timer = window.setInterval(check, 25_000)
    document.addEventListener("visibilitychange", check)
    check()
    return () => {
      alive = false
      stopStatus()
      read?.abort()
      write?.abort()
      register(undefined)
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", check)
    }
  })
  return {
    snapshot, status, open, view, setView, busy, writing, loading, error, saved, close, show, load, apply,
    showNotice: () => Boolean(!open() && notice() && notice() !== dismissed()),
    dismiss: () => setDismissed(notice()),
    restoreFocus: () => {
      const target = opener?.isConnected ? opener : document.querySelector<HTMLElement>(
        ".followup-notice [aria-haspopup=dialog], [data-personal-bot-menu]",
      )
      target?.focus({ preventScroll: true })
    },
  }
}

export type Followups = ReturnType<typeof createFollowups>
