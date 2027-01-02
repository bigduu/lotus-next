import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js"
import type { JSX } from "@solidjs/web"

import { uiText } from "@shared/i18n/text"

import { clampPanelWidth, type WidthBounds } from "./createPanelWidth"
import { ResizeHandle } from "./resize-handle"

export const MIN_WORKBENCH_WIDTH = 360
export const MIN_CHAT_WIDTH = 360
export const MIN_DOCKED_CHAT_WIDTH = 416

export function getWorkbenchMaxWidth(containerWidth: number, sidebarWidth: number): number {
  return Math.max(0, containerWidth - sidebarWidth - MIN_DOCKED_CHAT_WIDTH - (sidebarWidth > 0 ? 2 : 1))
}

type Side = "sidebar" | "dock"
type WidthPreference = { width: number; setWidth: (width: number) => void }

interface ResizeGesture {
  side: Side
  pointerId: number
  handle: HTMLDivElement
  from: number
  width: number
  bounds: WidthBounds
}

interface ResizableLayoutProps {
  sidebar: JSX.Element
  children: JSX.Element
  workbench: JSX.Element
  desktopSidebar: boolean
  projectWork?: JSX.Element
  dock: "workbench" | "project-work" | null
  sidebarWidth: WidthPreference
  dockWidth: WidthPreference & { reset: () => void }
  containerWidth: number
  suspended: boolean
  scopeKey: string | null
}

const roundedWidth = (width: number) => Math.round(width * 1000) / 1000

export function ResizableLayout(props: ResizableLayoutProps) {
  let gesture: ResizeGesture | undefined
  const [preview, setPreview] = createSignal<{ side: Side; width: number }>()
  const display = createMemo(() => {
    const minimumChat = props.dock ? MIN_DOCKED_CHAT_WIDTH : props.desktopSidebar ? MIN_CHAT_WIDTH : 0
    const separators = Number(props.desktopSidebar) + Number(!!props.dock)
    const space = props.containerWidth > 0 ? Math.max(0, props.containerWidth - minimumChat - separators) : Infinity
    const sidebar = props.desktopSidebar
      ? Math.min(space, clampPanelWidth(props.sidebarWidth.width, { min: 220, max: 420 }))
      : 0
    const dock = props.dock
      ? clampPanelWidth(props.dockWidth.width, { min: MIN_WORKBENCH_WIDTH, max: space - sidebar })
      : 0

    return { sidebar, dock, space }
  })

  const visibleWidth = (side: Side) => {
    const active = preview()
    return active?.side === side ? active.width : display()[side]
  }

  // Reserve the one-pixel divider with either dock. Otherwise observers can
  // see chat resize once for the panel and again for its handle.
  const dockSpan = () => `${visibleWidth("dock") + 1}px`

  const boundsFor = (side: Side): WidthBounds => {
    const current = display()
    const max = Math.max(0, side === "sidebar"
      ? Math.min(420, current.space - current.dock)
      : current.space - current.sidebar)
    return { min: Math.min(max, side === "sidebar" ? 220 : MIN_WORKBENCH_WIDTH), max }
  }

  const cancelGesture = () => {
    const active = gesture
    if (!active) return
    gesture = undefined
    setPreview(undefined)
    if (active.handle.hasPointerCapture(active.pointerId)) active.handle.releasePointerCapture(active.pointerId)
  }

  const gestureOwner = createMemo(() => [
    props.scopeKey, props.suspended, props.desktopSidebar, props.dock, props.containerWidth,
    props.sidebarWidth.width, props.dockWidth.width,
  ] as const, { equals: (previous, next) => Boolean(previous && previous.every((value, index) => value === next[index])) })
  createEffect(gestureOwner, cancelGesture)

  onSettled(() => {
    const escape = (event: KeyboardEvent) => {
      if (!gesture || event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      cancelGesture()
    }
    window.addEventListener("keydown", escape, true)
    window.addEventListener("blur", cancelGesture)
    window.addEventListener("pagehide", cancelGesture)
    return () => {
      cancelGesture()
      window.removeEventListener("keydown", escape, true)
      window.removeEventListener("blur", cancelGesture)
      window.removeEventListener("pagehide", cancelGesture)
    }
  })

  const changeWidth = (side: Side, width: number) => {
    if (props.suspended || width === display()[side]) return
    const preference = side === "sidebar" ? props.sidebarWidth : props.dockWidth
    preference.setWidth(roundedWidth(width))
  }

  const widthAt = (active: ResizeGesture, x: number) =>
    clampPanelWidth(active.width + (x - active.from) * (active.side === "sidebar" ? 1 : -1), active.bounds)

  const handle = (panel: "sidebar" | "workbench" | "project-work") => {
    const side: Side = panel === "sidebar" ? "sidebar" : "dock"
    const label = panel === "sidebar" ? "resize_sidebar" : panel === "project-work" ? "resize_project_work" : "resize_workbench"
    return (
      <ResizeHandle
        id={`${panel}-resize`}
        data-resize-panel={panel}
        aria-label={uiText(label)}
        aria-controls={panel === "project-work" ? "project-work-pane" : `${panel}-panel`}
        aria-keyshortcuts={side === "dock" ? "Enter" : undefined}
        title={side === "dock" ? uiText("workbench_reset_width") : undefined}
        onDblClick={() => {
          if (!props.suspended && side === "dock") props.dockWidth.reset()
        }}
        aria-valuemin={roundedWidth(boundsFor(side).min)}
        aria-valuemax={roundedWidth(boundsFor(side).max)}
        aria-valuenow={roundedWidth(visibleWidth(side))}
        disabled={props.suspended}
        onPointerDown={(event) => {
          if (props.suspended || gesture || (event.pointerType === "mouse" && event.button !== 0)) return
          const element = event.currentTarget
          try {
            element.setPointerCapture(event.pointerId)
          } catch {
            return
          }
          gesture = { side, pointerId: event.pointerId, from: event.clientX, handle: element, width: display()[side], bounds: boundsFor(side) }
          element.focus({ preventScroll: true })
          event.preventDefault()
        }}
        onPointerMove={(event) => {
          if (gesture?.pointerId !== event.pointerId) return
          setPreview({ side, width: widthAt(gesture, event.clientX) })
        }}
        onPointerUp={(event) => {
          if (gesture?.pointerId !== event.pointerId) return
          const width = widthAt(gesture, event.clientX)
          const moved = event.clientX !== gesture.from
          cancelGesture()
          if (moved) changeWidth(side, width)
        }}
        onPointerCancel={(event) => {
          if (gesture?.pointerId === event.pointerId) cancelGesture()
        }}
        onLostPointerCapture={(event) => {
          if (gesture?.pointerId === event.pointerId) cancelGesture()
        }}
        onKeyDown={(event) => {
          if (props.suspended) return
          if (side === "dock" && event.key === "Enter") {
            event.preventDefault()
            props.dockWidth.reset()
            return
          }
          const bounds = boundsFor(side)
          const direction = side === "sidebar" ? 1 : -1
          const step = props.containerWidth * 0.05 || 10
          let next: number
          switch (event.key) {
            case "Home": next = side === "sidebar" ? bounds.min : bounds.max; break
            case "End": next = side === "sidebar" ? bounds.max : bounds.min; break
            case "ArrowLeft": next = visibleWidth(side) - direction * step; break
            case "ArrowRight": next = visibleWidth(side) + direction * step; break
            default: return
          }
          event.preventDefault()
          changeWidth(side, clampPanelWidth(next, bounds))
        }}
      />
    )
  }

  return (
    <div id="chat-panels" class="flex min-h-0 min-w-0 flex-1 touch-auto">
      <div id="sidebar-panel" class="flex min-h-0 min-w-0 shrink-0 touch-auto" style={{ width: `${visibleWidth("sidebar")}px` }}>
        {props.sidebar}
      </div>
      <Show when={props.desktopSidebar}>{handle("sidebar")}</Show>
      <div id="chat-panel" class="flex min-h-0 min-w-0 flex-1 overflow-hidden touch-auto">
        {props.children}
        <div class={props.dock === "project-work" ? "flex min-h-0 min-w-0 shrink-0" : "contents"}
          style={{ width: props.dock === "project-work" ? dockSpan() : undefined }}>
          <Show when={props.dock === "project-work"}>{handle("project-work")}</Show>
          {props.projectWork}
        </div>
      </div>
      <div class="flex min-h-0 min-w-0 shrink-0" style={{ width: props.dock === "workbench" ? dockSpan() : "0px" }}>
        <Show when={props.dock === "workbench"}>{handle("workbench")}</Show>
        <div id="workbench-panel" class="flex min-h-0 min-w-0 flex-1 touch-auto">
          {props.workbench}
        </div>
      </div>
    </div>
  )
}
