import { DragDropManager, Draggable, Droppable, Feedback, PointerActivationConstraints } from "@dnd-kit/dom"
import { GripVertical } from "@lucide/solid"
import { createEffect, createMemo, createSignal, onSettled, Show, type Component } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { appStore } from "@shared/store/appStore/state"
import {
  sidebarDragSource, sidebarDropTarget, validSidebarDrop, validSidebarSource,
  type SidebarDragPickup, type SidebarDragSource, type SidebarDragState, type SidebarDropTarget,
} from "@/lib/workbench/sidebarDrag"
import { workbenchDragCancellation } from "@/lib/workbench/workbenchDragCancellation"
import { getProjectSections, getSessionSection } from "@/lib/projectSidebarPreferences"
import { WorkbenchKeyboardSensor, WorkbenchPointerSensor } from "@/lib/workbench/workbenchSensors"
import { createCategoryDrag, type CategoryDrop } from "./categoryDrag"
import { revealSidebarChange } from "../sidebarMotion"
import { createUiText } from "../uiText"

// The keyboard sensor and drag feedback stay anchored to the grip. The same
// draggable also accepts a desktop pointer on the row, after real movement.
class SidebarPointerSensor extends WorkbenchPointerSensor {
  override bind(source: Draggable) {
    if (sidebarDragSource(source.data)?.kind !== "session") return super.bind(source)
    return super.bind(source, {
      activatorElements: item => [item.element?.closest("[data-sidebar-session]") ?? item.element],
      activationConstraints: event => event.pointerType === "touch"
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
      preventActivation: (event, item) => {
        const target = event.target
        if (!(target instanceof Element)) return true
        if (item.element?.contains(target)) return false
        if (event.pointerType === "touch" || target.closest("input, textarea, select, a, [contenteditable], [role=checkbox]")) return true
        const action = target.closest("button, [role=button]")
        return !!action && !action.hasAttribute("data-sidebar-session-open")
      },
    })
  }
}

interface HandleProps {
  source: SidebarDragSource
  label: string
  disabled?: boolean
}

type TargetProps = ComponentProps<"div"> & {
  target: SidebarDropTarget
  disabled?: boolean
  "data-project-drop"?: string
}

export interface SidebarDragParts {
  Handle: Component<HandleProps>
  Target: Component<TargetProps>
  pending: () => boolean
  bound: () => boolean
}

export interface DragBindings {
  Handle: Component<HandleProps>
  BindTarget: Component<{ element: HTMLDivElement; input: TargetProps }>
  isOver: (target: TargetProps) => boolean
  style: typeof highlightedStyle
}

export type SidebarProjectDragProps = SidebarDragState & {
  scopeKey: string
  onOpenSession?: (id: string) => void
  onMoveCategory?: (drop: CategoryDrop) => void
  onMoveSession: (pickup: SidebarDragPickup, target: SidebarDropTarget, after?: boolean) => Promise<boolean>
  onMoveSection: (pickup: SidebarDragPickup, target: SidebarDropTarget, after: boolean) => void
  onReady: (bindings: DragBindings) => void
}

interface FocusReturn {
  source: SidebarDragPickup
  sidebar: Element | null | undefined
  sourceElement: Element | undefined
  scope: string
  version: number
}

const HIDDEN = '[inert], [hidden], [aria-hidden="true"]'
const FOCUS_LAYER = '[role="dialog"], [role="menu"]'
const OPEN_LAYER = '[role="dialog"]:not([data-state="closed"]):not([hidden]), [role="menu"]:not([data-state="closed"]):not([hidden])'
const CLONE_WITHOUT_DROP_ANIMATION = Feedback.configure({ feedback: "clone", dropAnimation: null })

const sourceId = (source: SidebarDragSource) => JSON.stringify([source.kind, source.projectId, source.id])

/** Choose a row position within the drop bucket without making nested rows droppables. */
function rowUnderPointer(target: Element | undefined, position: { x: number; y: number }) {
  const { x, y } = position
  if (!target || !Number.isFinite(x) || !Number.isFinite(y)) return null
  for (const element of document.elementsFromPoint(x, y)) {
    const row = element.closest<HTMLElement>("[data-sidebar-session]")
    const sessionId = row?.dataset.sidebarSession
    if (!row || !sessionId || !target.contains(row)) continue
    const { top, height } = row.getBoundingClientRect()
    return { sessionId, element: row, after: y > top + height / 2 }
  }
  return null
}

function highlightedStyle(style: TargetProps["style"], active: boolean) {
  if (!active) return style
  const shadow = "inset 0 0 0 2px var(--ring)"
  const background = "color-mix(in oklab, var(--primary) 5%, transparent)"
  return typeof style === "string"
    ? `${style};box-shadow:${shadow};background-color:${background}`
    : { ...(typeof style === "object" ? style : undefined), "box-shadow": shadow, "background-color": background }
}

export function SidebarProjectDrag(props: SidebarProjectDragProps) {
  const text = createUiText()
  const categories = createCategoryDrag()
  const manager = new DragDropManager({ sensors: [SidebarPointerSensor, WorkbenchKeyboardSensor] })
  const currentState = (): SidebarDragState => ({
    projects: appStore.getState().projects, chats: props.chats, preferences: props.preferences, busy: props.busy,
  })
  let pickup: SidebarDragPickup | null = null
  let focusVersion = 0
  const [dragging, setDragging] = createSignal<string | null>(null)
  const [over, setOver] = createSignal<{
    id?: string; hint?: string; line?: { top: string; left: string; width: string }
  }>({})
  const [rejected, setRejected] = createSignal<string>()
  let rejectionTimer: ReturnType<typeof setTimeout> | undefined
  const [returnFocus, setReturnFocus] = createSignal<FocusReturn | null>(null)

  const clear = () => {
    clearTimeout(rejectionTimer)
    setRejected(undefined)
    categories.clear()
    pickup = null
    focusVersion += 1
    setDragging(null)
    setOver({})
    setReturnFocus(null)
  }
  const explain = (message: string) => {
    setRejected(message)
    rejectionTimer = setTimeout(() => setRejected(undefined), 4000)
  }

  const overDiscussion = (point: { x: number; y: number }) =>
    document.elementFromPoint?.(point.x, point.y)?.closest("[data-sidebar-discussion]")

  function preview(target: { id: unknown; data: unknown; element?: Element } | null | undefined, point: { x: number; y: number }) {
    const zone = sidebarDropTarget(target?.data)
    if (!pickup) return setOver({})
    if (pickup.kind === "session" && overDiscussion(point)) return setOver({ hint: text("sidebar_drop_discussion") })
    if (!zone) return setOver({})
    if (pickup.projectId !== zone.projectId) return setOver({ hint: text("sidebar_cross_project_drop_unavailable") })
    const project = props.projects[zone.projectId]
    if (!project) return setOver({})
    const id = typeof target?.id === "string" ? target.id : undefined
    const name = (section: string | null) => getProjectSections(props.preferences, project.id, project.section)
      .find(item => item.id === section)?.name ?? text("sidebar_no_section")
    const insertion = (element: Element, title: string) => {
      const bounds = element.getBoundingClientRect()
      const after = point.y > bounds.top + bounds.height / 2
      setOver({ id, hint: text(after ? "sidebar_drop_after" : "sidebar_drop_before", { v0: title }),
        line: { top: (after ? bounds.bottom : bounds.top) + "px", left: bounds.left + "px", width: bounds.width + "px" } })
    }
    if (pickup.kind === "section") {
      const header = target?.element?.querySelector("[data-sidebar-section-header]")
      if (header && pickup.id !== zone.sectionId) return insertion(header, name(zone.sectionId))
    } else if (getSessionSection(props.preferences, project.id, pickup.id, project.section) !== zone.sectionId) {
      return setOver({ id, hint: text("sidebar_drop_move", { v0: name(zone.sectionId) }) })
    } else {
      const row = rowUnderPointer(target?.element, point)
      if (row && row.sessionId !== pickup.id) {
        return insertion(row.element, row.element.querySelector("[data-session-title]")?.textContent || row.sessionId)
      }
    }
    setOver({})
  }
  const sensorActive = () => {
    const operation = manager.dragOperation
    return !operation.controller?.signal.aborted && (operation.status.initializing || operation.status.initialized || operation.status.dragging)
  }
  const cancellation = workbenchDragCancellation(manager, sensorActive)
  const cancel = () => { clear(); cancellation.cancel() }

  function Handle(input: HandleProps) {
    let element!: HTMLButtonElement
    let entity: Draggable | undefined
    const id = createMemo(() => sourceId(input.source))
    const active = () => dragging() === id()
    onSettled(() => {
      const item = new Draggable({
        id: id(), data: input.source, element, disabled: input.disabled === true, plugins: [CLONE_WITHOUT_DROP_ANIMATION],
      }, manager)
      entity = item
      return () => {
        if (manager.dragOperation.source === item && sensorActive()) cancel()
        entity = undefined
        item.destroy()
      }
    })
    createEffect(() => ({ id: id(), source: input.source, disabled: input.disabled === true }), ({ id, source, disabled }) => {
      if (!entity) return
      entity.id = id
      entity.data = source
      entity.disabled = disabled
    })
    return <button ref={(handle) => { element = handle }} type="button" disabled={input.disabled}
      aria-label={input.label} title={input.label} data-sidebar-drag-handle={`${input.source.kind}:${input.source.id}`}
      data-sidebar-dragging={active() ? "true" : undefined}
      class={"shrink-0 rounded p-1 text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        + (input.source.kind === "session" ? " md:opacity-40 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100" : "")}
      style={{ "touch-action": "none", cursor: "grab", opacity: active() ? "0.6" : undefined }}
      onClick={(event) => { event.preventDefault(); event.stopPropagation() }}
      onDragStart={(event) => { event.preventDefault(); event.stopPropagation() }}>
      <GripVertical aria-hidden="true" class="size-3" />
    </button>
  }

  const targetId = (input: TargetProps) =>
    JSON.stringify(["target", input.target.projectId, input.target.sectionId, input["data-project-drop"] !== undefined])

  function BindTarget(props: { element: HTMLDivElement; input: TargetProps }) {
    const input = props.input
    let entity: Droppable | undefined
    const id = createMemo(() => targetId(input))
    onSettled(() => {
      const item = new Droppable({ id: id(), data: input.target, element: props.element, disabled: input.disabled === true }, manager)
      entity = item
      return () => {
        entity = undefined
        item.destroy()
      }
    })
    createEffect(() => ({ id: id(), target: input.target, disabled: input.disabled === true }), ({ id, target, disabled }) => {
      if (!entity) return
      entity.id = id
      entity.data = target
      entity.disabled = disabled
    })
    return null
  }

  createEffect(() => props.scopeKey, () => cancel())
  createEffect(
    () => [props.projects, props.chats, props.preferences, props.busy] as const,
    () => { if (pickup && (!validSidebarSource(pickup, currentState(), pickup.revision) || !categories.valid(pickup, currentState()))) cancel() },
  )
  createEffect(
    () => ({ focus: returnFocus(), scope: props.scopeKey, busy: props.busy, projects: props.projects }),
    ({ focus, scope, busy }) => {
      if (!focus) return
      const { source, sidebar, sourceElement, version } = focus
      if (version !== focusVersion || focus.scope !== scope
        || (document.activeElement !== document.body && document.activeElement !== sourceElement)) {
        setReturnFocus(null)
        return
      }
      if (busy.has(source.projectId)) return
      if (!validSidebarSource(source, currentState())) {
        setReturnFocus(null)
        return
      }
      const frame = requestAnimationFrame(() => {
        if (version !== focusVersion || props.scopeKey !== scope
          || (document.activeElement !== document.body && document.activeElement !== sourceElement)) return
        const handles = sidebar?.querySelectorAll<HTMLElement>(`[data-sidebar-drag-handle="session:${CSS.escape(source.id)}"]`)
        const handle = Array.from(handles ?? []).find((element) =>
          element.isConnected && element.getClientRects().length > 0 && !element.closest(HIDDEN),
        )
        handle?.focus()
        revealSidebarChange(handle?.closest("[data-sidebar-session]")?.querySelector<HTMLElement>("[data-session-title]"))
        setReturnFocus(null)
      })
      return () => cancelAnimationFrame(frame)
    },
  )

  onSettled(() => {
    const listen = manager.monitor.addEventListener.bind(manager.monitor)
    const dispose = [
      listen("beforedragstart", (event) => {
        const source = sidebarDragSource(event.operation.source?.data)
        clear()
        const state = currentState()
        if (!source || !validSidebarSource(source, state)) { event.preventDefault(); return }
        pickup = { ...source, revision: state.projects[source.projectId]!.revision }
        if (props.onMoveCategory) categories.start(pickup, state, event.operation.source?.element, event.operation.activatorEvent)
      }),
      listen("dragstart", () => {
        if (pickup) setDragging(sourceId(pickup))
      }),
      listen("dragmove", ({ to, operation }) => {
        if (!to) return
        categories.move(to)
        preview(operation.target, to)
      }),
      listen("dragover", ({ operation }) => { preview(operation.target, operation.position.current) }),
      listen("dragend", (event) => {
        const source = pickup
        const operation = event.operation
        const point = event.nativeEvent instanceof PointerEvent
          ? { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY } : operation.position.current
        const category = categories.finish(point)
        const valid = source && categories.valid(source, currentState())
        const zone = sidebarDropTarget(operation.target?.data)
        clear()
        if (!source || !valid) return
        if (event.canceled) return explain(text("sidebar_drop_cancelled"))
        if (category !== undefined) {
          if (category && validSidebarSource(source, currentState(), source.revision)) props.onMoveCategory?.(category)
          return
        }
        if (source.kind === "session" && event.nativeEvent instanceof PointerEvent) {
          const element = document.elementFromPoint(point.x, point.y)
          if (element?.closest('[data-session-drop-target="main"]')) {
            if (validSidebarSource(source, currentState(), source.revision)
              && currentState().chats.some(chat => chat.id === source.id && (!chat.kind || chat.kind === "root"))) {
              props.onOpenSession?.(source.id)
            }
            return
          }
        }
        if (source.kind === "session" && overDiscussion(point)) return explain(text("sidebar_drop_discussion"))
        if (!zone) return
        if (zone.projectId !== source.projectId) return explain(text("sidebar_cross_project_drop_unavailable"))
        if (!validSidebarDrop(source, zone, currentState())) return
        if (source.kind === "section") {
          const element = operation.target?.element
          const header = element?.querySelector("[data-sidebar-section-header]") ?? element
          const bounds = header?.getBoundingClientRect()
          props.onMoveSection(source, zone, !!bounds && operation.position.current.y > bounds.top + bounds.height / 2)
          return
        }
        const row = rowUnderPointer(operation.target?.element, operation.position.current)
        const target = row && row.sessionId !== source.id ? { ...zone, sessionId: row.sessionId } : zone
        const sourceElement = operation.source?.element
        const sidebar = sourceElement?.closest("aside")
        const scope = props.scopeKey
        const version = focusVersion
        void props.onMoveSession(source, target, row?.after ?? false).then((saved) => {
          if (saved && version === focusVersion && props.scopeKey === scope) {
            setReturnFocus({ source, sidebar, sourceElement, scope, version })
          }
        })
      }),
    ]
    const externalFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest(FOCUS_LAYER)) cancel()
    }
    const visibility = () => { if (document.visibilityState !== "visible") cancel() }
    const key = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) cancel()
    }
    const observer = new MutationObserver(() => {
      const source = manager.dragOperation.source?.element
      if (sensorActive() && (!source?.isConnected || source.closest(HIDDEN) || document.querySelector(OPEN_LAYER))) cancel()
    })
    observer.observe(document.body, { childList: true, attributes: true, attributeFilter: ["inert", "hidden", "aria-hidden"], subtree: true })
    document.addEventListener("focusin", externalFocus, true)
    document.addEventListener("contextmenu", cancel, true)
    document.addEventListener("pointerdown", cancel, true)
    document.addEventListener("visibilitychange", visibility)
    document.addEventListener("keydown", key, true)
    window.addEventListener("blur", cancel)
    window.addEventListener("resize", cancel, true)
    props.onReady({ Handle, BindTarget, style: (style, active) => highlightedStyle(style, active && !over().line),
      isOver: input => over().id === targetId(input) })
    return () => {
      cancel()
      observer.disconnect()
      for (const unsubscribe of dispose) unsubscribe()
      cancellation.dispose()
      document.removeEventListener("focusin", externalFocus, true)
      document.removeEventListener("contextmenu", cancel, true)
      document.removeEventListener("pointerdown", cancel, true)
      document.removeEventListener("visibilitychange", visibility)
      document.removeEventListener("keydown", key, true)
      window.removeEventListener("blur", cancel)
      window.removeEventListener("resize", cancel, true)
      manager.destroy()
    }
  })

  return <>
    <Show when={over().line}>{line =>
      <div data-sidebar-insertion="" aria-hidden="true" class="pointer-events-none fixed z-50 h-0.5 bg-primary" style={line()} />
    }</Show>
    <div role="status" aria-atomic="true" class="pointer-events-none fixed bottom-3 left-2 z-50"
      style={{ width: "min(18rem, 78vw, calc(var(--sidebar-w) - 1rem))" }}>
      {over().hint || rejected() ? (
        <p class="rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
          {over().hint ?? rejected()}
        </p>
      ) : null}
    </div>
    <categories.Targets />
  </>
}
