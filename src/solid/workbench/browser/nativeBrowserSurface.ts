import { setNativeSurface, type SurfaceRequest } from "@services/browser/nativeBrowserBridge"

// AppKit siblings sit above WebKit regardless of z-index. Withdraw the native
// view whenever another surface would cover the browser, including portals.
function visibleRect(element: HTMLElement, view: Window): DOMRect | null {
  const doc = element.ownerDocument
  if (!element.isConnected || doc.hidden || element.closest('[inert],[hidden],[aria-hidden="true"]')) return null
  const rect = element.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2 || rect.left < -1 || rect.top < -1 ||
    rect.right > view.innerWidth + 1 || rect.bottom > view.innerHeight + 1) return null
  for (const modal of doc.querySelectorAll('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[aria-modal="true"],dialog[open],[data-slot="popover-content"]')) {
    if (modal.contains(element)) continue
    const box = modal.getBoundingClientRect()
    if (box.width && box.height && box.left < rect.right && rect.left < box.right &&
      box.top < rect.bottom && rect.top < box.bottom) return null
  }
  // The draggable splitter intentionally extends 6–14px into both panes.
  const inset = Math.min(16, rect.width / 2, rect.height / 2)
  for (const [x, y] of [[rect.left + inset, rect.top + inset], [rect.right - inset, rect.top + inset],
    [rect.left + inset, rect.bottom - inset], [rect.right - inset, rect.bottom - inset],
    [rect.left + rect.width / 2, rect.top + rect.height / 2]] as const) {
    if (!element.contains(doc.elementFromPoint(x, y))) return null
  }
  return rect
}

// Order hide before a subsequent show, even when the previous IPC is in flight.
// Queued measurements from an inactive tab are discarded before crossing IPC.
let surfaceQueue = Promise.resolve()
export function attachBrowserSurface(element: HTMLElement, id: string, unavailable: (value: boolean) => void) {
  const doc = element.ownerDocument
  const view = doc.defaultView
  if (!view) { unavailable(true); return }
  let disposed = false
  let frame: number | undefined
  let lastPosition = ""
  let sequence = 0

  const send = (request: SurfaceRequest) => {
    const current = ++sequence
    surfaceQueue = surfaceQueue.then(async () => {
      if (request.action === "show" && (disposed || sequence !== current)) return
      const ok = await setNativeSurface(request).catch(() => false)
      if (!disposed && sequence === current && request.action === "show") unavailable(!ok)
    })
  }
  const hide = () => {
    if (lastPosition) send({ action: "hide", id })
    lastPosition = ""
  }
  const measure = (heartbeat: boolean) => {
    if (disposed) return
    const rect = visibleRect(element, view)
    if (!rect) return hide()
    const { left: x, top: y, width, height } = rect
    const { innerWidth: windowWidth, innerHeight: windowHeight } = view
    const key = [x, y, width, height, windowWidth, windowHeight].join(",")
    if (!heartbeat && key === lastPosition) return
    lastPosition = key
    send({ action: "show", id, x, y, width, height, windowWidth, windowHeight })
  }
  const schedule = () => {
    if (frame !== undefined) return
    frame = view.requestAnimationFrame(() => { frame = undefined; measure(false) })
  }
  const visibility = () => doc.hidden ? hide() : schedule()
  const observer = new view.ResizeObserver(schedule)
  observer.observe(element)
  const overlays = new view.MutationObserver((records) => {
    if (records.some(record => record.type === "attributes" ||
      [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1))) schedule()
  })
  overlays.observe(doc.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: ["inert", "hidden", "aria-hidden", "aria-modal", "open", "data-expanded"] })
  const lease = view.setInterval(() => measure(true), 500)
  view.addEventListener("resize", schedule)
  view.addEventListener("scroll", schedule, true)
  view.addEventListener("pagehide", hide)
  doc.addEventListener("visibilitychange", visibility)
  measure(false)
  return () => {
    disposed = true
    if (frame !== undefined) view.cancelAnimationFrame(frame)
    view.clearInterval(lease)
    observer.disconnect()
    overlays.disconnect()
    view.removeEventListener("resize", schedule)
    view.removeEventListener("scroll", schedule, true)
    view.removeEventListener("pagehide", hide)
    doc.removeEventListener("visibilitychange", visibility)
    hide()
  }
}
