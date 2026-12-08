import { createEffect, createMemo, createSignal, createUniqueId, type Accessor } from "solid-js"

type Preference = "auto" | "open" | "closed"

const MESSAGE_WORKSPACE_WIDTH = 1152
const ENVIRONMENT_OCCUPIED_WIDTH = 332
const AUTO_SHOW_MIN_WIDTH = MESSAGE_WORKSPACE_WIDTH + ENVIRONMENT_OCCUPIED_WIDTH

export function createEnvironment(options: {
  sessionId: Accessor<string | null>
  pageVisible: Accessor<boolean>
  sidePaneOpen: Accessor<boolean>
}) {
  const controlsId = createUniqueId()
  const [layout, bindLayout] = createSignal<HTMLDivElement>()
  const [width, setWidth] = createSignal(0)
  const visit = createMemo(() => ({ id: options.sessionId() }), {
    equals: (previous, next) => previous.id === next.id,
  })
  const [override, setOverride] = createSignal<{ visit: ReturnType<typeof visit>; preference: Preference }>()
  const [dismissedVisit, setDismissedVisit] = createSignal<ReturnType<typeof visit>>()
  const [historyVisit, setHistoryVisit] = createSignal<ReturnType<typeof visit>>()
  const preference = () => {
    const current = override()
    return current?.visit === visit() ? current.preference : "auto"
  }
  const floating = () => width() >= AUTO_SHOW_MIN_WIDTH
  const open = () => preference() === "open" || (preference() === "auto" && floating())
  const disabled = () => !visit().id || !options.pageVisible() || options.sidePaneOpen()
  const visible = () => !disabled() && open() && dismissedVisit() !== visit()
  // Layout changes do not start or restart a history read.
  const requestsHistory = () => options.pageVisible() && historyVisit() === visit()
  const reservedWidth = () => visible() && floating() ? ENVIRONMENT_OCCUPIED_WIDTH : 0

  createEffect(options.pageVisible, (pageVisible) => {
    if (pageVisible) return
    setHistoryVisit(undefined)
    setDismissedVisit(undefined)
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

  const toggle = () => {
    if (disabled()) return
    const currentVisit = visit()
    if (dismissedVisit() === currentVisit) {
      setDismissedVisit(undefined)
      if (open()) return
    }
    const opening = !open()
    setOverride({ visit: currentVisit, preference: opening ? "open" : "closed" })
    setHistoryVisit(opening ? currentVisit : undefined)
  }

  const dismiss = () => {
    if (visible()) setDismissedVisit(visit())
  }

  const loadEarlier = () => {
    if (visible()) setHistoryVisit(visit())
  }

  return { controlsId, bindLayout, layoutWidth: width, preference, floating, visible, disabled, requestsHistory, reservedWidth, toggle, dismiss, loadEarlier }
}

export type EnvironmentController = ReturnType<typeof createEnvironment>
