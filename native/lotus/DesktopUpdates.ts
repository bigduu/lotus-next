import { cleanup, signal } from "nsh"
import { Application, currentWindow } from "nsh/desktop"
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  shellInfo,
  type AppUpdate,
} from "nsh/updater"
import { isBamboo } from "./Product"
import type { startDesktop } from "./DesktopEngine"
import type { ExitReview } from "./DesktopExit"
import type { Conversation } from "./conversation"

type Offer = Pick<AppUpdate, "version" | "notes" | "canInstall">
type UpdatePhase =
  | "unconfigured"
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "manual"
  | "checkFailed"
  | "downloading"
  | "downloadFailed"
  | "downloaded"
  | "installing"
  | "installFailed"
  | "stopFailed"
type Source = {
  check: () => Promise<Offer | null>
  download: (progress: (value: number | null) => void, signal: AbortSignal) => Promise<void>
  stage: () => Promise<void>
  restart: () => Promise<void>
  quit: () => void
}
type Host = Pick<ReturnType<typeof startDesktop>, "stop" | "release">
type Drafts = {
  capture(): () => boolean
  unsaved(saved?: ReadonlySet<symbol>): boolean
  flush(): Promise<ReadonlySet<symbol>>
}
export type Installation = "quit" | "restart"

// Reconnecting to the same local address is a new visit. A closed or
// empty pane cannot validate a choice made under the previous login.
export function desktopDrafts(chat: Conversation, peer: Conversation): Drafts {
  return {
    unsaved: chat.quitReview.unsaved,
    flush: chat.flushForQuit,
    capture() {
      const main = chat.captureDesktopVisit()
      const other = peer.captureDesktopVisit()
      return () => main() && other()
    },
  }
}

// The runtime keeps one verified offer. Don't replace it while the user is
// reviewing, downloading or installing it, even if Settings is closed.
export function updateController(source: Source | null, host: Host, busy: () => boolean, drafts?: Drafts) {
  const phase = signal<UpdatePhase>(source ? "idle" : "unconfigured")
  const offer = signal<Offer | null>(null)
  const progress = signal<number | null>(null)
  let alive = true
  let transfer: AbortController | undefined
  const canCheck = () => ["idle", "current", "checkFailed", "manual"].includes(phase())
  const canDownload = () => phase() === "available" || phase() === "downloadFailed"
  const canInstall = () => ["downloaded", "installFailed", "stopFailed"].includes(phase())
  const empty = new Set<symbol>()
  const verified = signal<ReadonlySet<symbol>>(empty)
  const reviewing = signal(false)
  let review = 0
  const capture = () => drafts?.capture() ?? (() => true)
  const unsaved = () => !!drafts?.unsaved(verified())
  const blocked = () => busy() || reviewing() || unsaved()

  // Only check while Settings is showing an installable update. Never keep
  // the editor content here or let a stale read enable a different draft.
  async function reviewDrafts() {
    if (!alive || !drafts || !canInstall()) return
    const visit = ++review
    if (drafts.unsaved() || !drafts.unsaved(empty)) {
      verified.set(empty)
      reviewing.set(false)
      return
    }
    const current = capture()
    reviewing.set(true)
    const saved = await flushBeforeQuit(drafts.flush)
    if (!alive || visit !== review) return
    verified.set(current() && saved ? saved : empty)
    reviewing.set(false)
  }
  async function check() {
    if (!source || !alive || !canCheck()) return
    phase.set("checking")
    offer.set(null)
    try {
      const next = await source.check()
      if (!alive) return
      offer.set(next)
      phase.set(!next ? "current" : next.canInstall ? "available" : "manual")
    } catch {
      if (alive) phase.set("checkFailed")
    }
  }
  async function download() {
    if (!source || !alive || !canDownload() || !offer()?.canInstall) return
    const current = new AbortController()
    transfer = current
    progress.set(null)
    phase.set("downloading")
    try {
      await source.download((value) => {
        if (transfer === current && !current.signal.aborted) progress.set(value)
      }, current.signal)
      if (alive) phase.set(current.signal.aborted ? "available" : "downloaded")
    } catch {
      if (alive) phase.set(current.signal.aborted ? "available" : "downloadFailed")
    } finally {
      transfer = undefined
    }
  }
  async function install(mode: Installation, current = capture()) {
    if (!source || !alive || !canInstall() || !current() || blocked()) return
    const previous = phase()
    phase.set("installing")
    if (drafts) {
      // The install dialog does not authorize discarding any edits.
      // Verify again before stopping the service, even for a staged quit.
      ++review
      const saved = await flushBeforeQuit(drafts.flush)
      if (!alive) return
      verified.set(current() && saved ? saved : empty)
      if (!current() || blocked()) {
        phase.set(previous)
        return
      }
    }
    let stopped = false
    try {
      stopped = await host.stop()
      if (!stopped || !alive) throw Error()
      // Do not arm a native quit hook while a writer can still be active.
      if (mode === "quit") {
        await source.stage()
        if (alive) source.quit()
      } else {
        await source.restart()
      }
    } catch {
      if (!alive) return
      host.release()
      phase.set(stopped ? "installFailed" : "stopFailed")
    }
  }
  function dispose() {
    alive = false
    transfer?.abort()
    transfer = undefined
  }
  return {
    phase,
    offer,
    progress,
    check,
    canCheck,
    download,
    canDownload,
    install,
    canInstall,
    capture, reviewDrafts, reviewing, unsaved,
    canRecheck: () => !reviewing() && unsaved() && !drafts?.unsaved(),
    blocked,
    dispose,
    cancel: () => transfer?.abort(),
  }
}
export type DesktopUpdates = ReturnType<typeof updateController>

// NSH keeps a quit request pending until the app quits or explicitly
// cancels it. A failed install must leave the next quit request reachable.
export function acceptQuit(quitting: boolean, phase: UpdatePhase, cancel: () => void) {
  if (quitting) return false
  if (phase !== "installing") return true
  cancel()
  return false
}

// Give an already-authorized, debounced text save a chance to finish
// before stop() revokes the editor. A stalled store must not trap Quit.
export async function flushBeforeQuit<T>(flush: () => Promise<T> | undefined, limit = 1000) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = flush()
    if (pending) return await Promise.race([pending, new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), limit)
    })])
  } catch {
    // An unreadable or stalled store confirms no drafts. The second
    // review still offers a choice to cancel or proceed.
  } finally {
    clearTimeout(timer)
  }
}

// A close press on the implicit window does not deliver quitRequest.
// Keep the process bridge alive for the same drain as a system quit.
export function listenForDesktopQuit(request: (system: boolean) => void) {
  const win = currentWindow()
  win.set({ closeOnPress: false })
  const close = win.on("closePress", () => request(false))
  Application.setQuitRequestOptions({ system: true })
  const quit = Application.on("quitRequest", () => request(true))
  return () => {
    quit()
    close()
  }
}

type CloseHost = {
  phase(): UpdatePhase
  copying(): boolean
  cancel(): void
  quit(): void | Promise<void>
}

// A window close, system quit and a second attempt after confirmation all
// go through the same review. A stale login can still need an interruption
// warning, but the old request cannot close its replacement.
export function desktopQuit(review: Pick<Conversation["quitReview"], "intercept">, drafts: Drafts, host: CloseHost) {
  const pending = signal(false)
  // Repeated system requests share a single host decision. A window close
  // may already be waiting for storage when the system request arrives.
  let systemPending = false
  function cancel() {
    if (!systemPending) return
    systemPending = false
    host.cancel()
  }
  async function request(system: boolean, reviewed?: ExitReview) {
    if (system) systemPending = true
    if (host.copying()) return cancel()
    if (!acceptQuit(pending(), host.phase(), cancel)) return
    const check = (saved?: ReadonlySet<symbol>) =>
      review.intercept(scope => void request(false, scope), reviewed, saved)
    if (check()) return cancel()
    const current = drafts.capture()
    pending.set(true)
    const saved = await flushBeforeQuit(drafts.flush)
    if (host.copying() || check(saved ?? new Set()) || !current()) {
      pending.set(false)
      return cancel()
    }
    await host.quit()
  }
  return { request, pending }
}

export function startUpdates(host: ReturnType<typeof startDesktop>, chat: Conversation, peer: Conversation) {
  if (!isBamboo()) return
  const drafts = desktopDrafts(chat, peer)
  const blocked = (): boolean =>
    close.pending() ||
    (!!chat.base() && !chat.sessionAccess()) ||
    (!!peer.base() && !peer.sessionAccess()) ||
    !!host.handoff.page() ||
    host.handoff.profile()?.state === "imported" ||
    host.status() === "starting" ||
    host.status() === "stopping" ||
    chat.busy() ||
    peer.busy() ||
    chat.connecting() ||
    peer.connecting() ||
    chat.quitReview.blocked() ||
    chat.running() ||
    peer.running()
  // shellInfo only reports a version when the launcher loaded an updater
  // configuration. The shipped URL and key are never supplied by a session.
  const updates = updateController(
    shellInfo().version
      ? {
          check: () => checkForUpdate({ locale: chat.preferences.prefs().locale }),
          download: (progress, signal) =>
            downloadUpdate(({ received, total }) => progress(total ? received / total : null), { signal }),
          stage: installOnQuit,
          restart: installAndRestart,
          quit: () => Application.quit(),
        }
      : null,
    host,
    blocked,
    drafts,
  )
  const initial = setTimeout(() => void updates.check(), 1500)
  const daily = setInterval(() => void updates.check(), 24 * 60 * 60 * 1000)
  const close = desktopQuit(chat.quitReview, drafts, {
    phase: updates.phase,
    copying: () => host.handoff.page() === "copying",
    cancel: () => Application.cancelQuitRequest(),
    quit: async () => {
      if (host.control()) await host.stop()
      Application.quit()
    },
  })
  const stop = listenForDesktopQuit(close.request)
  cleanup(() => {
    clearTimeout(initial)
    clearInterval(daily)
    stop()
    updates.dispose()
  })
  return updates
}
