import { AttachmentImage } from "@/solid/chat/AttachmentImage"
import { Minus, Plus } from "@lucide/solid"
import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { Button } from "../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { createUiText } from "./uiText"

type Point = { x: number; y: number }
type Size = { width: number; height: number }
type View = Point & { zoom: number }

const center: Point = { x: 0, y: 0 }
const fitView: View = { ...center, zoom: 1 }
const zoomStep = 1.25
// Fit may enlarge screenshots, but keep tiny icons from filling a desktop window.
const maxFitUpscale = 4
const maxZoom = 8
const panKeys = new Map<string, Point>([
  ["ArrowLeft", { x: 40, y: 0 }],
  ["ArrowRight", { x: -40, y: 0 }],
  ["ArrowUp", { x: 0, y: 40 }],
  ["ArrowDown", { x: 0, y: -40 }],
])

const midpoint = (first: Point, second: Point) => ({ x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 })
const distance = (first: Point, second: Point) => Math.hypot(first.x - second.x, first.y - second.y)

export function ImagePreviewDialog(props: { src: string | null; onClose: () => void; onRestoreFocus: () => void }) {
  const text = createUiText()
  const [viewport, setViewport] = createSignal<HTMLDivElement>()
  const focusPreview = () => {
    const surface = viewport()
    if (!props.src || !surface?.isConnected) return
    const panel = surface.closest('[role="dialog"]')
    if (!panel?.contains(surface.ownerDocument.activeElement)) surface.focus({ preventScroll: true })
  }
  const [bounds, setBounds] = createSignal<Size>()
  const [naturalSize, setNaturalSize] = createSignal<Size>()
  const [view, setView] = createSignal<View>(fitView)
  const pointers = new Map<number, Point>()
  const fit = createMemo(() => {
    const available = bounds()
    const size = naturalSize()
    if (!available?.width || !available.height || !size) return
    const scale = Math.min(maxFitUpscale, available.width / size.width, available.height / size.height)
    return { width: size.width * scale, height: size.height * scale, scale }
  })

  const panLimit = (zoom: number) => {
    const available = bounds()
    const size = fit()
    if (!available || !size) return { x: 0, y: 0 }
    return {
      x: Math.max(0, (size.width * zoom - available.width) / 2),
      y: Math.max(0, (size.height * zoom - available.height) / 2),
    }
  }
  const constrain = (next: View): View => {
    const limit = panLimit(next.zoom)
    return {
      zoom: next.zoom,
      x: Math.min(limit.x, Math.max(-limit.x, next.x)),
      y: Math.min(limit.y, Math.max(-limit.y, next.y)),
    }
  }
  const current = createMemo(() => constrain(view()))
  const canPan = () => {
    const limit = panLimit(current().zoom)
    return limit.x > 0 || limit.y > 0
  }
  const imageStyle = () => {
    const size = fit()
    if (!size) return
    const { x, y, zoom } = current()
    return { width: `${size.width}px`, height: `${size.height}px`, transform: `translate(${x}px, ${y}px) scale(${zoom})` }
  }
  const relativePoint = (event: MouseEvent): Point => {
    const box = viewport()?.getBoundingClientRect()
    return box
      ? { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 }
      : center
  }
  const zoomAt = (next: number, from: Point = center, to: Point = from) => {
    if (!fit()) return
    const previous = current()
    const zoom = Math.min(maxZoom, Math.max(1, next))
    const ratio = zoom / previous.zoom
    setView(constrain({ zoom, x: to.x - (from.x - previous.x) * ratio, y: to.y - (from.y - previous.y) * ratio }))
  }

  createEffect(() => props.src, () => {
    setNaturalSize(undefined)
    setView(fitView)
    pointers.clear()
  })
  createEffect(() => props.src ? viewport() : undefined, (element) => {
    if (!element) return
    const measure = () => setBounds({ width: element.clientWidth, height: element.clientHeight })
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const frame = requestAnimationFrame(measure)

    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      const unit = [1, 16, element.clientHeight][event.deltaMode] ?? 1
      zoomAt(current().zoom * Math.exp(-event.deltaY * unit / 220), relativePoint(event))
    }
    const legacyWheel = (event: Event) => {
      if (!(event instanceof MouseEvent) || !event.ctrlKey) return
      // Bodhi's Tauri WebView zoom handler listens for mousewheel on window.
      event.preventDefault()
      event.stopPropagation()
    }
    element.addEventListener("wheel", wheel, { passive: false })
    element.addEventListener("mousewheel", legacyWheel, { passive: false })
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      element.removeEventListener("wheel", wheel)
      element.removeEventListener("mousewheel", legacyWheel)
    }
  })

  const keyZoom = (event: KeyboardEvent) => {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.isComposing) return
    switch (event.key) {
      case "+":
      case "=":
        zoomAt(current().zoom * zoomStep)
        break
      case "-":
        zoomAt(current().zoom / zoomStep)
        break
      case "0":
        setView(fitView)
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <ResponsiveDialog open={props.src !== null} onOpenChange={(open) => { if (!open) props.onClose() }}>
      <ResponsiveDialogContent class="gap-0 overflow-hidden sm:max-w-5xl" style={{ height: "85dvh" }}
        closeLabel={text("close_preview_1eb05d31")} onKeyDown={keyZoom}
        onOpenAutoFocus={(event: Event) => {
          event.preventDefault()
          focusPreview()
        }}
        onCloseAutoFocus={(event: Event) => { event.preventDefault(); props.onRestoreFocus() }}>
        <ResponsiveDialogTitle class="sr-only">{text("close_preview_1eb05d31")}</ResponsiveDialogTitle>
        <div class="flex shrink-0 items-center gap-1 border-b px-3 py-2 pr-12">
          <Button type="button" size="icon" variant="ghost" aria-label={text("image_preview_zoom_out")}
            title={text("image_preview_zoom_out")} disabled={!fit() || current().zoom <= 1}
            onClick={() => zoomAt(current().zoom / zoomStep)}>
            <Minus aria-hidden="true" />
          </Button>
          <Button type="button" size="icon" variant="ghost" aria-label={text("image_preview_zoom_in")}
            title={text("image_preview_zoom_in")} disabled={!fit() || current().zoom >= maxZoom}
            onClick={() => zoomAt(current().zoom * zoomStep)}>
            <Plus aria-hidden="true" />
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={!fit()} onClick={() => setView(fitView)}>
            {text("image_preview_fit")}
          </Button>
          <Show when={fit()}>{(size) => (
            <span aria-live="polite" class="ml-1 text-xs tabular-nums text-muted-foreground">
              {Math.round(size().scale * current().zoom * 100)}%
            </span>
          )}</Show>
        </div>
        <div ref={element => {
          setViewport(element)
          // Handle an immediate Escape while the mobile sheet is still entering.
          queueMicrotask(focusPreview)
        }} role="region" aria-label={text("image_preview_viewport")} tabindex={0}
          class={[
            "grid min-h-0 flex-1 touch-none place-items-center overflow-hidden overscroll-contain ring-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            canPan() && "cursor-grab active:cursor-grabbing",
          ]}
          onDblClick={(event) => {
            if (current().zoom > 1) setView(fitView)
            else zoomAt(2, relativePoint(event))
          }}
          onKeyDown={(event) => {
            const delta = panKeys.get(event.key)
            if (!delta || !canPan() || event.ctrlKey || event.metaKey || event.altKey) return
            event.preventDefault()
            zoomAt(current().zoom, center, delta)
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || !fit()) return
            pointers.set(event.pointerId, relativePoint(event))
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const previous = pointers.get(event.pointerId)
            if (!previous) return
            const next = relativePoint(event)
            const [first, second] = pointers.values()
            pointers.set(event.pointerId, next)
            if (!second) {
              zoomAt(current().zoom, previous, next)
              return
            }
            const [nextFirst, nextSecond] = pointers.values()
            const before = distance(first, second)
            if (before > 0) {
              zoomAt(current().zoom * distance(nextFirst, nextSecond) / before,
                midpoint(first, second), midpoint(nextFirst, nextSecond))
            }
          }}
          onPointerUp={(event) => pointers.delete(event.pointerId)}
          onPointerCancel={(event) => pointers.delete(event.pointerId)}
          onLostPointerCapture={(event) => pointers.delete(event.pointerId)}>
          <Show when={props.src} keyed>{(src) => (
            <AttachmentImage src={src} alt="" draggable={false} style={imageStyle()}
              class="block max-h-full max-w-full select-none object-contain"
              onLoad={(event) => {
                const { naturalWidth: width, naturalHeight: height } = event.currentTarget
                if (width && height) setNaturalSize({ width, height })
              }} />
          )}</Show>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
