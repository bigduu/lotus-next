import { Minus, Plus } from "@lucide/solid"
import { createEffect, createSignal, onSettled } from "solid-js"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../ui/dialog"
import type { MarkdownText } from "./text"

type Size = { width: number; height: number }
export type MermaidImage = { url: string; size?: Size }

const ZOOM_STEP = 1.25
const MAX_SCALE = 4

export function MermaidViewer(props: { image: MermaidImage; text: MarkdownText; triggerClass: string }) {
  return (
    <Dialog>
      <DialogTrigger class={props.triggerClass}>{props.text("mermaid_expand")}</DialogTrigger>
      <DialogContent
        class="flex h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[calc(100dvh-2rem)] sm:w-[calc(100vw-2rem)] sm:max-w-none"
        closeLabel={props.text("close_3fd47edc")}>
        <DiagramPanel image={props.image} text={props.text} />
      </DialogContent>
    </Dialog>
  )
}

function DiagramPanel(props: { image: MermaidImage; text: MarkdownText }) {
  const [viewportSize, setViewportSize] = createSignal<Size>()
  const [naturalSize, setNaturalSize] = createSignal<Size>()
  const [zoom, setZoom] = createSignal<number | "window">()
  const diagramSize = () => props.image.size ?? naturalSize()
  const fit = (wholeDiagram: boolean) => {
    const bounds = viewportSize()
    const size = diagramSize()
    if (!bounds || !size) return 1
    const fitWidth = Math.min(1, bounds.width / size.width)
    return wholeDiagram ? Math.min(fitWidth, bounds.height / size.height) : fitWidth
  }
  const scale = () => {
    const value = zoom()
    return typeof value === "number" ? value : fit(value === "window")
  }
  const minScale = () => Math.min(0.25, fit(true))
  const scaledSize = () => {
    const size = diagramSize()
    return size && { width: size.width * scale(), height: size.height * scale() }
  }
  const canPan = () => {
    const bounds = viewportSize()
    const size = scaledSize()
    return !!bounds && !!size && (Math.round(size.width) > bounds.width || Math.round(size.height) > bounds.height)
  }
  const imageStyle = () => {
    const size = scaledSize()
    return size && { width: `${size.width}px`, height: `${size.height}px` }
  }

  let viewport!: HTMLDivElement
  let image!: HTMLImageElement
  let zoomAnchor: { x: number; y: number } | undefined
  let drag: { pointerId: number; x: number; y: number } | undefined

  onSettled(() => {
    const measure = () => {
      const width = viewport.offsetWidth
      const height = viewport.offsetHeight
      if (width && height) setViewportSize({ width, height })
    }
    // Measuring the outer box keeps Fit independent of scrollbars from the previous zoom.
    const observer = new ResizeObserver(measure)
    observer.observe(viewport, { box: "border-box" })
    measure()
    return () => observer.disconnect()
  })

  const changeZoom = (next: number) => {
    if (next !== scale()) {
      const bounds = viewport.getBoundingClientRect()
      const chart = image.getBoundingClientRect()
      if (chart.width && chart.height) {
        zoomAnchor = {
          x: (bounds.left + viewport.clientWidth / 2 - chart.left) / chart.width,
          y: (bounds.top + viewport.clientHeight / 2 - chart.top) / chart.height,
        }
      }
    }
    setZoom(next)
  }

  createEffect(scale, () => {
    if (!zoomAnchor) return
    const bounds = viewport.getBoundingClientRect()
    const chart = image.getBoundingClientRect()
    viewport.scrollTo(
      viewport.scrollLeft + chart.left - bounds.left + zoomAnchor.x * chart.width - viewport.clientWidth / 2,
      viewport.scrollTop + chart.top - bounds.top + zoomAnchor.y * chart.height - viewport.clientHeight / 2,
    )
    zoomAnchor = undefined
  })

  return (
    <>
      <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 sm:pl-4 sm:pr-12">
        <DialogTitle class="w-full pr-9 text-sm sm:mr-auto sm:w-auto sm:pr-0">{props.text("mermaid_diagram_2a0d4106")}</DialogTitle>
        <div class="flex flex-wrap items-center">
          <Button size="icon" variant="ghost" aria-label={props.text("mermaid_zoom_out")} title={props.text("mermaid_zoom_out")}
            disabled={!diagramSize() || scale() <= minScale()} onClick={() => changeZoom(Math.max(minScale(), scale() / ZOOM_STEP))}>
            <Minus aria-hidden="true" />
          </Button>
          <span aria-live="polite" class="w-10 text-center text-xs tabular-nums text-muted-foreground">
            {Math.round(scale() * 100)}%
          </span>
          <Button size="icon" variant="ghost" aria-label={props.text("mermaid_zoom_in")} title={props.text("mermaid_zoom_in")}
            disabled={!diagramSize() || scale() >= MAX_SCALE} onClick={() => changeZoom(Math.min(MAX_SCALE, scale() * ZOOM_STEP))}>
            <Plus aria-hidden="true" />
          </Button>
          <Button size="sm" variant="ghost" class="h-9 px-2" disabled={!diagramSize()} onClick={() => changeZoom(1)}>
            {props.text("mermaid_actual_size")}
          </Button>
          <Button size="sm" variant="ghost" class="h-9 px-2" disabled={!diagramSize()} onClick={() => setZoom("window")}>
            {props.text("mermaid_fit_window")}
          </Button>
        </div>
      </div>
      <div class="relative min-h-0 flex-1">
        <div ref={(element) => { viewport = element }} role="region" aria-label={props.text("mermaid_viewport")} tabindex={0}
          class={[
            "absolute inset-2 overflow-auto overscroll-contain rounded-sm ring-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inset-3",
            canPan() && "cursor-grab active:cursor-grabbing",
          ]}
          onPointerDown={(event) => {
            if (!canPan() || drag || event.pointerType === "touch" || event.button !== 0) return
            const element = event.currentTarget
            element.setPointerCapture(event.pointerId)
            drag = { pointerId: event.pointerId, x: element.scrollLeft + event.clientX, y: element.scrollTop + event.clientY }
          }}
          onPointerMove={(event) => {
            if (drag?.pointerId !== event.pointerId) return
            event.currentTarget.scrollTo(drag.x - event.clientX, drag.y - event.clientY)
          }}
          onLostPointerCapture={(event) => {
            if (drag?.pointerId === event.pointerId) drag = undefined
          }}>
          <div class="flex min-h-full w-max min-w-full">
            <img ref={(element) => { image = element }} src={props.image.url} alt={props.text("mermaid_diagram_2a0d4106")}
              draggable={false} class="m-auto block max-w-none shrink-0 select-none object-contain"
              style={imageStyle()}
              onLoad={(event) => {
                const { naturalWidth: width, naturalHeight: height } = event.currentTarget
                if (!props.image.size && width && height) setNaturalSize({ width, height })
              }} />
          </div>
        </div>
      </div>
    </>
  )
}
