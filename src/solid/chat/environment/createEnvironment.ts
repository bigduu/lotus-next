import { createEffect, createMemo, createSignal, createUniqueId, type Accessor } from "solid-js"
import { sessionLayoutStorageKey } from "@/lib/sessionLayoutStorage"
import { getBackendStorageScope } from "@services/api"
import { MIN_DOCKED_CHAT_WIDTH } from "../../ui/resizable-layout"

type Preference = "auto" | "open" | "closed"

const MESSAGE_WORKSPACE_WIDTH = 1152
const ENVIRONMENT_OCCUPIED_WIDTH = 332
const SIDE_BY_SIDE_MIN_WIDTH = MIN_DOCKED_CHAT_WIDTH + ENVIRONMENT_OCCUPIED_WIDTH
const AUTO_SHOW_MIN_WIDTH = MESSAGE_WORKSPACE_WIDTH + ENVIRONMENT_OCCUPIED_WIDTH

export function createEnvironment(options: {
  sessionId: Accessor<string | null>
  pageVisible: Accessor<boolean>
  sidePaneOpen: Accessor<boolean>
  temporaryOpen?: Accessor<boolean>
}, backend: Accessor<string> = getBackendStorageScope) {
  const controlsId = createUniqueId()
  const [layout, bindLayout] = createSignal<HTMLDivElement>()
  const [width, setWidth] = createSignal(0)
  const visit = createMemo(() => ({ key: sessionLayoutStorageKey("environment", backend(), options.sessionId()) }), {
    equals: (previous, next) => previous.key === next.key,
  })
  const [override, setOverride] = createSignal<{ visit: ReturnType<typeof visit>; preference: Preference }>()
  const [dismissedVisit, setDismissedVisit] = createSignal<ReturnType<typeof visit>>()
  const [historyVisit, setHistoryVisit] = createSignal<ReturnType<typeof visit>>()
  const preference = createMemo<Preference>(() => {
    const currentVisit = visit()
    const current = override()
    if (current?.visit === currentVisit) return current.preference
    if (!currentVisit.key) return "auto"
    try {
      const saved = localStorage.getItem(currentVisit.key)
      if (saved === "open" || saved === "closed") return saved
    } catch {
      // Auto is usable when storage is unavailable.
    }
    return "auto"
  })
  // A manually opened card can fit beside chat before the pane is wide enough for automatic display.
  const sideBySide = () => width() >= SIDE_BY_SIDE_MIN_WIDTH
  const wide = () => width() >= AUTO_SHOW_MIN_WIDTH
  const temporaryOpen = () => options.temporaryOpen?.() === true
  // A saved side panel must not cover messages on a new visit to a narrow pane.
  const open = () => temporaryOpen() || (preference() === "open"
    ? sideBySide() || override()?.visit === visit()
    : preference() === "auto" && wide())
  const disabled = () => !visit().key || !options.pageVisible() || options.sidePaneOpen()
  const visible = () => !disabled() && open() && dismissedVisit() !== visit()
  const visibleVisit = () => visible() ? visit() : null
  // Layout changes do not start or restart a history read.
  const requestsHistory = () => options.pageVisible() && historyVisit() === visit()
  const reservedWidth = () => visible() && sideBySide() ? ENVIRONMENT_OCCUPIED_WIDTH : 0

  createEffect(options.pageVisible, (pageVisible) => {
    if (pageVisible) return
    setHistoryVisit(undefined)
    // Returning from Settings must not reopen an overlay the reader dismissed.
    if (sideBySide()) setDismissedVisit(undefined)
  })

  createEffect(layout, (element) => {
    if (!element) return
    const measure = () => setWidth(Math.round(element.getBoundingClientRect().width))
    measure()
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure)
      return () => window.removeEventListener("resize", measure)
    }

    let frame: number | undefined
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        measure()
      })
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  })

  const clearDismissal = () => setDismissedVisit(undefined)
  const toggle = () => {
    if (disabled()) return
    const currentVisit = visit()
    if (temporaryOpen()) {
      setDismissedVisit(visible() ? currentVisit : undefined)
      return
    }
    if (dismissedVisit() === currentVisit) {
      clearDismissal()
      if (open()) return
    }
    const opening = !open()
    const next = opening ? "open" : "closed"
    setOverride({ visit: currentVisit, preference: next })
    if (sideBySide() && currentVisit.key) {
      try { localStorage.setItem(currentVisit.key, next) } catch {
        // Keep the manual choice for this visit when storage is full or disabled.
      }
    }
    setHistoryVisit(opening ? currentVisit : undefined)
  }

  const restoreAutomaticLayout = () => {
    const currentVisit = visit()
    if (!currentVisit.key || !options.pageVisible() || preference() === "auto") return
    setHistoryVisit(undefined)
    setOverride({ visit: currentVisit, preference: "auto" })
    try { localStorage.removeItem(currentVisit.key) } catch {
      // This visit can still use automatic layout when storage is unavailable.
    }
  }

  const dismiss = () => {
    if (visible()) setDismissedVisit(visit())
  }

  const loadEarlier = () => {
    if (visible()) setHistoryVisit(visit())
  }

  return {
    controlsId, bindLayout, layoutWidth: width, preference, sideBySide, wide, visible, visibleVisit, disabled,
    requestsHistory, reservedWidth, toggle, dismiss, clearDismissal, loadEarlier, restoreAutomaticLayout,
  }
}

export type EnvironmentController = ReturnType<typeof createEnvironment>
