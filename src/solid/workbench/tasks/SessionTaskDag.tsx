import { ArrowLeft, Check, ChevronDown, Focus, Maximize2, Minimize2, Minus, Plus, Scan, X } from "@lucide/solid"
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import { motionTiming } from "@shared/theme/motion"
import { uiList } from "@shared/i18n/text"
import type { TaskItem } from "@services/chat/AgentService"
import { layoutSessionTaskDag, relatedTasks, taskArrowLength, taskNodeHeight } from "@/lib/chat/sessionTaskDagLayout"
import { cn } from "@/lib/utils"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../ui/dropdown-menu"
import { revealPanel } from "../../ui/panelMotion"
import { selectSessionTasks } from "./createSessionTaskDag"

const MIN_ZOOM = 0.125
const MIN_AUTO_ZOOM = 0.88
const MAX_ZOOM = 2
const ZOOM_STEP = 1.25

const STATUS_STYLE = {
  pending: { label: "session_task_dag_pending", color: "text-muted-foreground" },
  in_progress: { label: "ticket_in_progress_5026a63b", color: "text-primary" },
  completed: { label: "completed_f28461bb", color: "text-green-700 dark:text-green-400" },
  blocked: { label: "session_task_dag_blocked", color: "text-destructive" },
} as const

function TaskStatus(props: { status: TaskItem["status"]; pulse?: boolean }) {
  const text = createUiText()
  const current = () => STATUS_STYLE[props.status] ?? STATUS_STYLE.pending
  let checkmark: SVGSVGElement | undefined
  createEffect(() => props.status, (status, previous) => {
    const icon = checkmark
    if (previous === undefined || previous === "completed" || status !== "completed" || !icon) return
    const document = icon.ownerDocument
    if (document.hidden || document.body.dataset.vdiSafe === "true" ||
      document.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const animation = icon.animate?.([
      { opacity: 0.4, transform: "scale(0.65)" },
      { opacity: 1, transform: "scale(1.18)", offset: 0.65 },
      { opacity: 1, transform: "scale(1)" },
    ], motionTiming(icon))
    return () => animation?.cancel()
  })
  return (
    <span class={cn("inline-flex shrink-0 items-center gap-1.5 text-xs font-medium", current().color)}>
      <span class="inline-flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
        <Show when={props.status === "completed"}
          fallback={props.status === "in_progress" && props.pulse ? <span class="activity-pulse" /> :
            <span class="size-1.5 rounded-full" style={{ "background-color": "currentColor" }} />}>
          <Check ref={(element) => { checkmark = element }} class="size-3" strokeWidth={2.5} />
        </Show>
      </span>
      {text(current().label)}
    </span>
  )
}

function GraphButton(props: { label: string; onClick: () => void; disabled?: boolean; children: JSX.Element }) {
  return (
    <Button type="button" size="icon" variant="ghost" class="size-8 shrink-0"
      aria-label={props.label} title={props.label} disabled={props.disabled}
      onClick={() => props.onClick()}>{props.children}</Button>
  )
}

function TaskDagDetails(props: { task: TaskItem; items: readonly TaskItem[]; id: string; onClose: () => void }) {
  const text = createUiText()
  const names = createMemo(() => new Map(props.items.map((item) => [item.id, item.description])))
  const steps = createMemo(() => props.items.filter((item) => item.parent_id === props.task.id && item.id !== props.task.id))
  const parentName = createMemo(() => {
    const parent = props.task.parent_id
    return parent && parent !== props.task.id ? names().get(parent) : undefined
  })
  const prerequisites = (item: TaskItem) => (
    <Show when={item.depends_on?.length}>
      <p class="break-words text-xs text-muted-foreground">
        {text("session_task_dag_prerequisites", { tasks: uiList((item.depends_on ?? []).map((key) => names().get(key) ?? key)) })}
      </p>
    </Show>
  )
  return (
    <section id={props.id} aria-label={props.task.description} style={{ "max-height": "40%" }}
      class="shrink-0 space-y-2 overflow-y-auto px-3 py-2">
      <div class="flex items-start gap-2">
        <h3 class="min-w-0 flex-1 break-words text-sm font-medium">{props.task.description}</h3>
        <TaskStatus status={props.task.status} />
        <GraphButton label={text("project_work_close_details")} onClick={props.onClose}><X /></GraphButton>
      </div>
      <Show when={typeof props.task.notes === "string" && props.task.notes.trim() && props.task.notes !== props.task.description}>
        <p class="whitespace-pre-wrap break-words text-sm">{props.task.notes}</p>
      </Show>
      <Show when={parentName()}>
        <p class="break-words text-xs text-muted-foreground">{text("session_task_dag_parent", { task: parentName() })}</p>
      </Show>
      {prerequisites(props.task)}
      <Show when={steps().length}>
        <ol class="space-y-2 border-l pl-3" aria-label={text("session_task_dag_steps")}>
          <For each={steps()} keyed={(task) => task.id}>{(step) => (
            <li>
              <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
                <span class="min-w-0 break-words">{step().description}</span>
                <TaskStatus status={step().status} />
              </div>
              {prerequisites(step())}
            </li>
          )}</For>
        </ol>
      </Show>
    </section>
  )
}

function TaskNode(props: {
  task: TaskItem
  selected: boolean
  pulse: boolean
  hasChildren: boolean
  detailId: string
  style?: JSX.CSSProperties
  toggle: (element: HTMLButtonElement) => void
}) {
  return (
    <button type="button" title={props.task.description} style={props.style} data-task-id={props.task.id}
      data-task-lead={props.pulse ? "" : undefined}
      aria-expanded={props.selected ? "true" : "false"}
      aria-controls={props.selected ? props.detailId : undefined}
      onClick={(event) => props.toggle(event.currentTarget)}
      class={cn("feedback-motion transition-colors flex cursor-pointer flex-col justify-center gap-1 rounded-lg bg-background px-2.5 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ring-inset",
        props.style ? "absolute border" : "min-w-0", props.selected && "ring-2 ring-primary")}>
      <span class="flex w-full items-start gap-1">
        <span class="line-clamp-2 min-w-0 flex-1 break-words text-[13px] font-medium leading-4">{props.task.description}</span>
        <Show when={props.hasChildren}><ChevronDown class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /></Show>
      </span>
      <TaskStatus status={props.task.status} pulse={props.pulse} />
    </button>
  )
}

export interface SessionTaskDagProps {
  sessionId: string
  scopeKey?: string | null
  selections?: Map<string, { id: string; related: boolean }>
  request?: { id: string | null }
  onRequestHandled?: (request: { id: string | null }) => void
  expanded?: boolean
  onToggleExpanded?: () => void
}

export function SessionTaskDag(props: SessionTaskDagProps) {
  const items = selectSessionTasks(() => props.sessionId)
  return <TaskGraph {...props} items={items()} />
}

/** A graph can also be bound to an already scoped, validated task projection. */
export function TaskGraph(props: SessionTaskDagProps & { items: readonly TaskItem[] }) {
  const text = createUiText()
  const items = () => props.items
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [focusMode, setFocusMode] = createSignal(false)
  const [availableWidth, setAvailableWidth] = createSignal(Infinity)
  const [scale, setScale] = createSignal(1)
  const [sizing, setSizing] = createSignal<"auto" | "fit" | "manual">("auto")
  let host: HTMLElement | undefined
  let viewport: HTMLDivElement | undefined
  let selectedButton: HTMLButtonElement | undefined
  let scrollAfterZoom: { left: number; top: number } | null = null
  let drag: { pointerId: number; left: number; top: number } | null = null
  const arrowId = createUniqueId()
  const selectedArrowId = createUniqueId()
  const detailId = createUniqueId()
  const selected = createMemo(() => items().find((item) => item.id === selectedId()))
  // Keep the navigation key stable when progress replaces the selected item.
  const focusId = createMemo(() => focusMode() ? selectedId() : null)
  const visibleItems = createMemo(() => {
    const task = focusMode() ? selected() : undefined
    return task ? relatedTasks(items(), task) : items()
  })
  const layout = createMemo(() => visibleItems().length ? layoutSessionTaskDag(visibleItems(), availableWidth()) : null)
  const hasLayout = createMemo(() => layout() !== null)
  const completed = createMemo(() => items().filter((item) => item.status === "completed").length)
  const parents = createMemo(() => new Set(items().flatMap((item) =>
    item.parent_id && item.parent_id !== item.id ? [item.parent_id] : [],
  )))
  // One running node owns the halo and incoming highlight. Keep every
  // structural line and arrowhead stationary while the highlight moves.
  const lead = createMemo(() => selected()?.status === "in_progress" ? selectedId()
    : visibleItems().find(item => item.status === "in_progress")?.id)
  const flowEdges = createMemo(() => {
    const id = selectedId()
    const edge = layout()?.edges.find(edge => edge.kind === "dependency" && edge.to === lead()
      && (!id || edge.from === id || edge.to === id))
    return edge ? [edge] : []
  })
  const hasStepLines = createMemo(() => layout()?.edges.some((edge) => edge.kind === "step"))

  const selectionKey = () => props.scopeKey ?? props.sessionId
  const remember = (id: string | null, related: boolean) => {
    if (id) props.selections?.set(selectionKey(), { id, related })
    else props.selections?.delete(selectionKey())
  }
  // Handle a card jump and restoration together. On a phone the panel mounts
  // on each open, so the overview must override a saved branch on that first render.
  const [jump, setJump] = createSignal(0)
  createEffect(() => ({ key: selectionKey(), request: props.request }), ({ key, request }, previous) => {
    if (key === previous?.key && !request) return
    selectedButton = undefined
    scrollAfterZoom = null
    drag = null
    const saved = props.selections?.get(key)
    const target = request?.id && items().find(item => item.id === request.id)
    const id = target ? target.id : saved?.id ?? null
    const related = request ? Boolean(target) : saved?.related ?? false
    setSelectedId(id)
    setFocusMode(related)
    setSizing("auto")
    if (key !== previous?.key) setScale(1)
    if (viewport) {
      viewport.scrollTop = 0
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2
    }
    if (request) {
      remember(id, related)
      setJump(value => value + 1)
      props.onRequestHandled?.(request)
    }
  })
  createEffect(() => selectedId() !== null && !selected(), (removed) => {
    if (!removed) return
    remember(null, false)
    selectedButton = undefined
    setSelectedId(null)
    setFocusMode(false)
    setSizing("auto")
  })
  createEffect(focusId, (id, previous) => {
    if ((id || previous) && viewport?.isConnected) return revealPanel(viewport, "fade")
  })
  // A progress update should not move the user's reading position.
  const bounds = createMemo(() => ({ width: layout()?.width, height: layout()?.height }), {
    equals: (a, b) => a?.width === b.width && a?.height === b.height,
  })
  const view = () => ({ ...bounds(), mode: sizing(), session: props.sessionId, focus: focusId(), jump: jump() })
  createEffect(view, ({ mode, width, height, focus }) => {
    const element = viewport
    if (!element || !width || !height) { drag = null; return }
    if (mode === "manual") return
    const measure = () => {
      if (!element.clientWidth || !element.clientHeight) return
      setAvailableWidth(element.clientWidth)
      // Keep large plans readable on entry. Explicit Fit shows the complete plan.
      const ratio = Math.min(1, element.clientWidth / width, element.clientHeight / height)
      const next = mode === "fit" ? ratio : Math.max(MIN_AUTO_ZOOM, ratio)
      const graph = layout()
      const point = focus && graph ? graph.positions.get(focus) : undefined
      const center = point && graph ? point.x + graph.nodeWidth / 2 : width / 2
      const target = {
        left: Math.max(0, center * next - element.clientWidth / 2),
        top: mode === "fit" ? 0 : point ? (point.y + taskNodeHeight / 2) * next - element.clientHeight / 2 : element.scrollTop,
      }
      if (next === scale()) element.scrollTo(target)
      else {
        scrollAfterZoom = target
        setScale(next)
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  })
  createEffect(scale, () => {
    if (scrollAfterZoom) viewport?.scrollTo(scrollAfterZoom)
    scrollAfterZoom = null
  })

  const zoom = (next: number) => {
    const graph = layout()
    const element = viewport
    const previous = scale()
    if (!element || !graph || next === previous) return
    setSizing("manual")
    const ratio = next / previous
    const margin = Math.max(0, (element.clientWidth - graph.width * previous) / 2)
    scrollAfterZoom = {
      left: (element.scrollLeft + element.clientWidth / 2 - margin) * ratio - element.clientWidth / 2,
      top: (element.scrollTop + element.clientHeight / 2) * ratio - element.clientHeight / 2,
    }
    setScale(next)
  }
  const fit = () => {
    scrollAfterZoom = null
    setSizing("fit")
    viewport?.scrollTo(0, 0)
  }
  const showRelated = (task: TaskItem) => {
    selectedButton = undefined
    scrollAfterZoom = null
    remember(task.id, true)
    setSelectedId(task.id)
    setFocusMode(true)
    setSizing("auto")
  }
  const showAll = () => {
    remember(selectedId(), false)
    scrollAfterZoom = null
    setFocusMode(false)
    setSizing("auto")
    viewport?.scrollTo(0, 0)
  }
  const toggle = (task: TaskItem, element: HTMLButtonElement) => {
    const opening = selectedId() !== task.id
    if (focusMode()) {
      if (opening) showRelated(task)
      else showAll()
    }
    selectedButton = opening ? element : undefined
    remember(opening ? task.id : null, focusMode())
    setSelectedId(opening ? task.id : null)
  }
  const close = () => {
    const restored = selectedButton?.isConnected ? selectedButton :
      Array.from(host?.querySelectorAll<HTMLButtonElement>("[data-task-id]") ?? [])
        .find((node) => node.dataset.taskId === selectedId())
    const fallback = viewport?.isConnected ? viewport : undefined
    if (focusMode()) showAll()
    ;(restored ?? fallback)?.focus()
    remember(null, false)
    selectedButton = undefined
    setSelectedId(null)
  }

  return (
    <section ref={(element) => { host = element }} aria-label={text("session_task_dag_title")} class="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !focusMode()) return
        event.preventDefault()
        event.stopPropagation()
        showAll()
      }}>
      <Show when={items().length || props.expanded}>
        <div class="flex shrink-0 flex-wrap items-center justify-between gap-x-1 px-2 py-1">
          <div class="flex min-w-0 flex-1 items-center">
            <Show when={selected() && (hasLayout() || focusMode())}>
              <GraphButton label={text(focusMode() ? "task_map_all" : "task_map_focus")}
                onClick={() => focusMode() ? showAll() : showRelated(selected()!)}>
                {focusMode() ? <ArrowLeft /> : <Focus />}
              </GraphButton>
            </Show>
            <Show when={items().length}>
              <DropdownMenu placement="bottom-start">
                <DropdownMenuTrigger as={Button} variant="ghost" size="sm"
                  class="h-8 min-w-0 gap-1 px-1 text-xs tabular-nums text-muted-foreground"
                  aria-label={text("task_map_find")} title={text("task_map_find")}>
                  <span class="truncate" aria-live="polite">
                    {focusId() ? text("task_map_related") : text("session_task_dag_progress", { completed: completed(), total: items().length })}
                  </span>
                  <ChevronDown class="size-3 shrink-0" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent class="max-h-[min(60dvh,28rem)] w-80 max-w-[90vw] overflow-y-auto">
                  <For each={items()} keyed={(task) => task.id}>{(task) => (
                    <DropdownMenuItem onSelect={() => showRelated(task())} textValue={task().description}>
                      <span class="min-w-0 flex-1 whitespace-normal break-words">{task().description}</span>
                      <TaskStatus status={task().status} />
                    </DropdownMenuItem>
                  )}</For>
                </DropdownMenuContent>
              </DropdownMenu>
            </Show>
          </div>
          <div class="flex items-center gap-0.5">
            <Show when={hasLayout()}>
              <GraphButton label={text("session_task_dag_zoom_out")} disabled={scale() <= MIN_ZOOM}
                onClick={() => zoom(Math.max(MIN_ZOOM, scale() / ZOOM_STEP))}><Minus /></GraphButton>
              <span class="w-10 text-center text-xs tabular-nums">{Math.round(scale() * 100)}%</span>
              <GraphButton label={text("session_task_dag_zoom_in")} disabled={scale() >= MAX_ZOOM}
                onClick={() => zoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale() * ZOOM_STEP)))}><Plus /></GraphButton>
              <GraphButton label={text("session_task_dag_fit")} onClick={fit}><Scan /></GraphButton>
            </Show>
            <Show when={props.onToggleExpanded}>
              <GraphButton label={text(props.expanded ? "session_task_dag_restore" : "session_task_dag_expand")}
                onClick={() => props.onToggleExpanded?.()}>{props.expanded ? <Minimize2 /> : <Maximize2 />}</GraphButton>
            </Show>
          </div>
        </div>
      </Show>
      <Show when={hasStepLines()}>
        <div class="flex shrink-0 flex-wrap gap-x-4 gap-y-1 px-3 py-2 text-xs text-muted-foreground">
          <span class="inline-flex items-center gap-1.5"><span aria-hidden="true" class="w-4 border-t border-current" />
            {text("session_task_dag_dependency_line")}</span>
          <span class="inline-flex items-center gap-1.5"><span aria-hidden="true" class="w-4 border-t border-dashed border-current" />
            {text("session_task_dag_step_line")}</span>
        </div>
      </Show>
      <Show when={layout()} fallback={
        <Show when={items().length} fallback={<p class="p-4 text-sm text-muted-foreground">{text("session_task_dag_empty")}</p>}>
          <div class="min-h-0 flex-1 space-y-2 overflow-auto bg-muted/30 p-3">
            <p class="text-xs text-muted-foreground">{text("session_task_dag_cycle")}</p>
            <div class="grid gap-2 sm:grid-cols-2">
              <For each={visibleItems()} keyed={(task) => task.id}>{(task) => (
                <TaskNode task={task()} pulse={lead() === task().id} selected={selected()?.id === task().id} hasChildren={parents().has(task().id)}
                  detailId={detailId} toggle={(element) => toggle(task(), element)} />
              )}</For>
            </div>
          </div>
        </Show>
      }>
        {(graph) => (
          <div role="region" aria-label={text("session_task_dag_dependencies")} tabindex={0}
            ref={(element) => { viewport = element }}
            class="min-h-0 min-w-0 flex-1 cursor-grab select-none overflow-auto overscroll-contain bg-muted/30 ring-inset active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onPointerDown={(event) => {
              if (event.pointerType === "touch" || event.button !== 0 || drag ||
                event.target instanceof Element && event.target.closest("button")) return
              const element = event.currentTarget
              element.setPointerCapture(event.pointerId)
              drag = { pointerId: event.pointerId, left: element.scrollLeft + event.clientX, top: element.scrollTop + event.clientY }
            }}
            onPointerMove={(event) => {
              if (drag?.pointerId !== event.pointerId) return
              setSizing("manual")
              event.currentTarget.scrollTo(drag.left - event.clientX, drag.top - event.clientY)
            }}
            onLostPointerCapture={(event) => {
              if (drag?.pointerId === event.pointerId) drag = null
            }}>
            <div class="relative mx-auto overflow-hidden"
              style={{ width: `${Math.ceil(graph().width * scale())}px`, height: `${Math.ceil(graph().height * scale())}px` }}>
              <div class="absolute left-0 top-0" style={{
                width: `${graph().width}px`, height: `${graph().height}px`, transform: `scale(${scale()})`, "transform-origin": "top left",
              }}>
                <svg aria-hidden="true" width={graph().width} height={graph().height}
                  class="pointer-events-none absolute inset-0 text-muted-foreground">
                  <defs>
                    <For each={[arrowId, selectedArrowId]}>{(id) => (
                      <marker id={id} viewBox="0 0 8 8" refX="0" refY="4" markerUnits="userSpaceOnUse"
                        markerWidth={taskArrowLength} markerHeight={taskArrowLength} orient="auto"
                        class={id === selectedArrowId ? "text-primary" : undefined}>
                        <path d="M 0 0 L 8 4 L 0 8 Z" fill="currentColor" />
                      </marker>
                    )}</For>
                  </defs>
                  <For each={graph().edges} keyed={(edge) => JSON.stringify([edge.from, edge.to, edge.kind])}>{(edge) => {
                    const highlighted = () => edge().from === selected()?.id || edge().to === selected()?.id
                    return (
                      <path d={edge().path} data-edge-from={edge().from} data-edge-to={edge().to}
                        opacity={selected() && !highlighted() ? 0.28 : 1} class={highlighted() ? "task-link text-primary" : "task-link"}
                        fill="none" stroke="currentColor" stroke-width={highlighted() ? 2 : 1.5} stroke-linejoin="round" stroke-linecap="round"
                        stroke-dasharray={edge().kind === "step" ? "4 3" : undefined}
                        marker-end={edge().kind === "dependency" ? `url(#${highlighted() ? selectedArrowId : arrowId})` : undefined} />
                    )
                  }}</For>
                  <For each={flowEdges()} keyed={(edge) => JSON.stringify([edge.from, edge.to])}>{(edge) => (
                    <path class="task-flow text-primary" d={edge().path} pathLength="100" fill="none"
                      stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="10 100" />
                  )}</For>
                </svg>
                <For each={visibleItems()} keyed={(item) => item.id}>{(item) => {
                  const position = () => graph().positions.get(item().id)
                  return (
                    <TaskNode task={item()} pulse={lead() === item().id} selected={selected()?.id === item().id} hasChildren={parents().has(item().id)}
                      detailId={detailId} toggle={(element) => toggle(item(), element)} style={{
                        left: `${position()?.x ?? 0}px`, top: `${position()?.y ?? 0}px`,
                        width: `${graph().nodeWidth}px`, height: `${taskNodeHeight}px`,
                      }} />
                  )
                }}</For>
              </div>
            </div>
          </div>
        )}
      </Show>
      <Show when={selected()}>{(task) => <TaskDagDetails task={task()} items={items()} id={detailId} onClose={close} />}</Show>
    </section>
  )
}
