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
import { activeBundledEngine } from "./Transport"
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
export type Installation = "quit" | "restart"

// The runtime keeps one verified offer. Don't replace it while the user is
// reviewing, downloading or installing it, even if Settings is closed.
export function updateController(source: Source | null, host: Host, blocked: () => boolean) {
  const phase = signal<UpdatePhase>(source ? "idle" : "unconfigured")
  const offer = signal<Offer | null>(null)
  const progress = signal<number | null>(null)
  let alive = true
  let transfer: AbortController | undefined
  const canCheck = () => ["idle", "current", "checkFailed", "manual"].includes(phase())
  const canDownload = () => phase() === "available" || phase() === "downloadFailed"
  const canInstall = () => ["downloaded", "installFailed", "stopFailed"].includes(phase())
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
  async function install(mode: Installation) {
    if (!source || !alive || !canInstall() || blocked()) return
    phase.set("installing")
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
export async function flushBeforeQuit(flush: Conversation["flushForReturn"], limit = 1000) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = flush()
    if (pending) await Promise.race([pending, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limit)
    })])
  } catch {
    // Closing does not acknowledge a save. The composer owns write errors.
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

export function startUpdates(host: ReturnType<typeof startDesktop>, chat: Conversation, peer: Conversation) {
  if (!isBamboo()) return
  let quitting = false
  const blocked = () =>
    quitting ||
    !!host.handoff.page() ||
    host.handoff.profile()?.state === "imported" ||
    host.status() === "starting" ||
    host.status() === "stopping" ||
    chat.busy() ||
    peer.busy() ||
    chat.connecting() ||
    peer.connecting() ||
    chat.supervisor.quit.blocked() ||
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
  )
  const initial = setTimeout(() => void updates.check(), 1500)
  const daily = setInterval(() => void updates.check(), 24 * 60 * 60 * 1000)
  async function request(system: boolean, reviewed?: ExitReview) {
    const cancel = () => {
      if (system) Application.cancelQuitRequest()
    }
    if (host.handoff.page() === "copying") {
      cancel()
      return
    }
    if (!acceptQuit(quitting, updates.phase(), cancel)) return
    const review = () => chat.supervisor.quit.intercept(scope => void request(false, scope), reviewed)
    if (review()) return cancel()
    quitting = true
    if (activeBundledEngine(chat.base())) await flushBeforeQuit(chat.flushForReturn)
    if (host.handoff.page() === "copying" || review()) {
      quitting = false
      cancel()
      return
    }
    if (host.control()) await host.stop()
    Application.quit()
  }
  const stop = listenForDesktopQuit(request)
  cleanup(() => {
    clearTimeout(initial)
    clearInterval(daily)
    stop()
    updates.dispose()
  })
  return updates
}
