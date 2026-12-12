import { createSignal, For, Show } from "solid-js"
import { Portal } from "@solidjs/web"
import { readCategory, type CategorySnapshot } from "@services/chat/sessionCategory"
import { projectService } from "@services/project"
import type { SidebarDragPickup, SidebarDragState } from "@/lib/workbench/sidebarDrag"
import { createUiText } from "../uiText"

type Point = { x: number; y: number }
type Destination = { name: string | null; session_count?: number }
export type CategoryDrop = { before: CategorySnapshot; category: string | null; title: string }

export function categoryRoot(source: SidebarDragPickup, state: SidebarDragState) {
  if (source.kind !== "session") return
  return state.chats.find((chat) => chat.id === source.id && chat.kind === "root" && !chat.parentSessionId &&
    !chat.localTextChat && chat.createdAtExact && chat.category !== undefined && chat.config.projectId === source.projectId)
}

/** This surface is outside the sidebar so no category can also be a section drop. */
export function createCategoryDrag() {
  const text = createUiText()
  const [panel, setPanel] = createSignal<{ left: number; top: number; project: string }>()
  const [options, setOptions] = createSignal<Destination[]>([])
  const [failed, setFailed] = createSignal(false)
  const [over, setOver] = createSignal<Destination>()
  let element: HTMLDivElement | undefined
  let controller: AbortController | undefined
  let before: CategorySnapshot | undefined
  let origin: ReturnType<typeof categoryRoot>
  let pointer: Point | undefined
  const label = (option: Destination) => option.name ?? text("project_category_none")

  function clear() {
    controller?.abort()
    controller = undefined
    before = undefined
    origin = undefined
    pointer = undefined
    setPanel(undefined)
    setOver(undefined)
    setOptions([])
    setFailed(false)
  }
  function valid(source: SidebarDragPickup, state: SidebarDragState) {
    if (!origin) return true
    const root = categoryRoot(source, state)
    return !!root && root.createdAtExact === origin.createdAtExact && root.category === origin.category
      && root.categoryRevision === origin.categoryRevision
  }
  function start(source: SidebarDragPickup, state: SidebarDragState, handle: Element | undefined, event: Event | null) {
    if (!(event instanceof PointerEvent) || event.pointerType === "touch") return
    const sidebar = handle?.closest("aside")
    const chat = categoryRoot(source, state)
    if (!sidebar || !chat?.createdAtExact) return
    const left = sidebar.getBoundingClientRect().right + 8
    if (window.innerWidth - left < 220) return
    origin = chat
    controller = new AbortController()
    const { signal } = controller
    setPanel({ left, top: Math.max(8, Math.min(event.clientY - 64, window.innerHeight / 2 - 8)),
      project: state.projects[source.projectId].name })
    // Capture the ETag before offering destinations. Never reacquire it on release.
    void Promise.all([
      readCategory({ id: chat.id, projectId: source.projectId, createdAt: chat.createdAtExact }, signal),
      projectService.sessionCategories(source.projectId, signal),
    ]).then(([snapshot, categories]) => {
      if (signal.aborted) return
      if (snapshot.category !== chat.category || snapshot.revision < (chat.categoryRevision ?? 0)) {
        setFailed(true)
        return
      }
      before = snapshot
      setOptions([{ name: null }, ...categories])
    }, () => { if (!signal.aborted) setFailed(true) })
  }
  // Only registered, visible rows under the pointer can be chosen. A release in
  // the panel's padding, on an error, or above a pending read consumes the drop.
  function hit(point: Point) {
    if (!panel() || !element?.isConnected) return
    const node = document.elementFromPoint(point.x, point.y)
    if (!node || !element.contains(node)) return
    const index = node.closest<HTMLElement>("[data-category-index]")?.dataset.categoryIndex
    return index === undefined ? null : options()[Number(index)] ?? null
  }
  function move(point: Point) {
    if (!panel()) return
    pointer = point
    setOver(hit(point) ?? undefined)
  }
  function finish(point: Point): CategoryDrop | null | undefined {
    const destination = hit(point)
    if (destination === undefined) return
    if (!origin || !before || !destination || destination !== over() || destination.name === before.category) return null
    return { before, category: destination.name, title: origin.title }
  }
  const preview = (project: string) => {
    const destination = over()
    if (destination) return text(destination.name === before?.category ? "category_drag_current" : "category_drag_preview",
      { project, name: label(destination) })
    if (failed()) return text("project_category_error")
    if (!options().length) return text("project_category_loading")
    return text("category_drag_hint", { project })
  }
  const Targets = () => (
    <Show when={panel()}>{(position) => (
      <Portal>
        <div ref={(node) => { element = node }} data-category-destinations=""
          class="fixed z-50 flex flex-col gap-2 rounded-xl border bg-popover p-3 text-popover-foreground shadow-xl"
          style={{ left: position().left + "px", top: position().top + "px", width: `min(20rem, calc(100vw - ${position().left + 8}px))`, "max-height": "50vh" }}>
          <p role="status" class="truncate text-sm font-medium">
            {preview(position().project)}
          </p>
          <div class="min-h-0 overflow-y-auto overscroll-contain" onScroll={() => { if (pointer) move(pointer) }}>
            <For each={options()}>{(option, index) => (
              <div data-category-index={index()} data-drop-active={over() === option ? "true" : undefined}
                class="flex flex-col rounded-md px-3 py-2 text-sm"
                style={over() === option ? { background: "var(--accent)", "box-shadow": "inset 0 0 0 2px var(--ring)" } : {}}>
                <span class="whitespace-pre-wrap break-words">{label(option)}</span>
                <Show when={option.session_count !== undefined}>
                  <span class="text-xs text-muted-foreground">{text("project_category_count", { total: option.session_count! })}</span>
                </Show>
              </div>
            )}</For>
          </div>
        </div>
      </Portal>
    )}</Show>
  )
  return { start, move, finish, clear, valid, Targets }
}
