import "./workbench-motion.css"
import { useTabsContext, type TabsContextValue } from "@kobalte/core/tabs"
import { createContext, createEffect, createMemo, createSignal, For, Loading, onCleanup, onSettled, Show, useContext, type Accessor } from "solid-js"
import { Dynamic, type JSX } from "@solidjs/web"
import { DragDropManager } from "@dnd-kit/dom"
import { isSortable, Sortable } from "@dnd-kit/dom/sortable"
import { hideOthers } from "aria-hidden"
import { ArrowLeft, Bot, ChartLine, ChevronDown, Columns2, FileDiff, Globe2, GripVertical, ListChecks, Maximize2, MessageSquare, Minimize2, PanelRight, Plus, SlidersHorizontal, Workflow, X } from "@lucide/solid"

import { workbenchDragCancellation } from "@/lib/workbench/workbenchDragCancellation"
import { workbenchSensors } from "@/lib/workbench/workbenchSensors"
import { cn } from "@/lib/utils"
import type { RightWorkbenchTab, WorkbenchToolTab } from "@/lib/workbenchTabTypes"
import { visibleWorkbenchTabIds } from "@/lib/workbenchTabs"
import type { BrowserTabSummary } from "@services/browser/types"

import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "../ui/dropdown-menu"
import { DialogLayerMount } from "../ui/layer-scope"
import { revealPanel } from "../ui/panelMotion"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip"

export type { RightWorkbenchTab, WorkbenchToolTab } from "@/lib/workbenchTabTypes"

export interface WorkbenchTabDrag {
  isActive: () => boolean
  getSourceId: () => string | null
  cancel: () => void
}

type DragRef = { current: WorkbenchTabDrag | null }
type UiText = ReturnType<typeof createUiText>
type WorkbenchTextKey = Parameters<UiText>[0]

interface WorkbenchSurfaceProps {
  children: JSX.Element
  onClose: () => void
  focusScopeKey?: string | null
  getCurrentFocusScope?: () => string | null
  docked?: boolean
  expanded?: boolean
  onToggleExpanded?: () => void
  onRestore?: () => void
  visible?: boolean
  pageVisible?: boolean
  interactionSuspended?: boolean
  tabDragRef?: DragRef
  width?: number | string
}

export interface RightWorkbenchProps extends Omit<WorkbenchSurfaceProps, "children"> {
  preview?: () => JSX.Element
  environmentAction?: JSX.Element
  onShowBesideChat?: () => void
  activeTab: RightWorkbenchTab | null
  openToolTabs: WorkbenchToolTab[]
  onTabChange: (tab: RightWorkbenchTab | null) => void
  onToolClose: (tab: WorkbenchToolTab) => void
  tabOrder?: string[]
  onTabReorder?: (order: string[]) => void
  inspector: JSX.Element
  review: JSX.Element
  results?: JSX.Element
  browser: JSX.Element
  subagents: JSX.Element
  sideChat?: JSX.Element
  sideChatEnabled?: boolean
  // Checking availability in the tool menu must not instantiate a graph.
  taskDag?: () => JSX.Element
  work?: JSX.Element
  workEnabled?: boolean
  browserEnabled?: boolean
  browserSessionAvailable?: boolean
  browserEntryOpen?: boolean
  browserTabs?: BrowserTabSummary[] | null
  activeBrowserTabId?: string | null
  browserBusy?: boolean
  onBrowserActivate?: (tabId: string) => void
  onBrowserClose?: (tabId: string) => void
}

const toolEntries = [
  { id: "side-chat", label: "side_chat_title", description: "side_chat_description", icon: MessageSquare },
  { id: "work", label: "supervisor_work_tab", description: "supervisor_work_description", icon: ListChecks },
  { id: "inspector", label: "inspector_fc48a7f2", description: "view_current_session_ea4cbea5", icon: SlidersHorizontal },
  { id: "review", label: "workbench_review", description: "view_file_changes_93cce2ed", icon: FileDiff },
  { id: "results", label: "workbench_results", description: "workbench_results_description", icon: ChartLine },
  { id: "browser", label: "browser_e19c3b9e", description: "enter_a_url_to_open_0d932314", icon: Globe2 },
  { id: "subagents", label: "subagent_workbench_tab", description: "subagent_workbench_description", icon: Bot },
  { id: "task-dag", label: "session_task_dag_title", description: "session_task_dag_description", icon: Workflow },
] as const satisfies readonly {
  id: RightWorkbenchTab
  label: WorkbenchTextKey
  description: WorkbenchTextKey
  icon: typeof Bot
}[]

const nameOf = (entry: typeof toolEntries[number], text: UiText) => text(entry.label)
const entryFor = (id: RightWorkbenchTab) => toolEntries.find((entry) => entry.id === id)!
const triggerClass = "h-full min-w-0 flex-1 justify-start gap-1.5 bg-transparent px-1 text-[13px] feedback-motion"
const triggerStyle = { color: "inherit", "background-color": "transparent", "border-color": "transparent", "box-shadow": "none", "outline-width": "2px" }
const closeClass = "flex size-6 shrink-0 items-center justify-center rounded-sm outline-none feedback-motion transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"

const WorkbenchScope = createContext<{
  drag: Accessor<DragRef>
  escape: (event: KeyboardEvent) => void
}>()

function canRestoreFocus(target: HTMLElement | null): target is HTMLElement {
  if (!target?.isConnected || target === document.body || target === document.documentElement || target.matches(":disabled") || target.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.display === "none" || style.visibility === "hidden") return false
  }
  return true
}

export function RightWorkbenchSurface(props: WorkbenchSurfaceProps) {
  const text = createUiText()
  const internalDrag: DragRef = { current: null }
  const drag = () => props.tabDragRef ?? internalDrag
  const [panel, setPanel] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true })
  const visible = () => props.visible !== false
  const pageVisible = () => props.pageVisible !== false
  const modal = () => visible() && pageVisible() && !props.docked
  let focusGeneration = 0

  createEffect(() => [visible(), pageVisible(), props.focusScopeKey] as const, () => {
    const active = drag()
    return () => { active.current?.cancel() }
  })
  createEffect(() => props.interactionSuspended, (suspended) => {
    if (suspended) drag().current?.cancel()
  })

  createEffect(
    () => ({ modal: modal(), element: panel(), scope: props.focusScopeKey, currentScope: props.getCurrentFocusScope }),
    ({ modal, element, scope, currentScope }) => {
      if (!modal || !element) return
      const generation = ++focusGeneration
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const fallback = document.querySelector<HTMLElement>('[aria-controls="right-workbench"]')
      if (!element.contains(document.activeElement)) element.focus({ preventScroll: true })

      return () => {
        // Moving to a docked pane or hiding the chat page must leave the current focus alone.
        if (!pageVisible() || (props.docked && visible())) return
        requestAnimationFrame(() => {
          if (focusGeneration !== generation || (currentScope && currentScope() !== scope) || modalElementVisible()) return
          const active = document.activeElement
          if (active instanceof HTMLElement && !element.contains(active) && canRestoreFocus(active)) return
          [opener, fallback].find(canRestoreFocus)?.focus({ preventScroll: true })
        })
      }
    },
  )

  // A non-modal collapse hides the pane while focus is still inside it, so the
  // browser drops focus to the body. Modal dismissal returns to its own opener
  // above; the docked pane hands focus back to the launcher that owns it.
  const returnDockedFocus = (element: HTMLElement | undefined) => {
    const scope = props.focusScopeKey
    const currentScope = props.getCurrentFocusScope
    const frame = requestAnimationFrame(() => {
      if (!pageVisible() || modal() || (currentScope && currentScope() !== scope)) return
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body && !element?.contains(active)) return
      const launcher = document.querySelector<HTMLElement>('[aria-controls="right-workbench"]')
      if (canRestoreFocus(launcher)) launcher.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }
  createEffect(() => ({ open: visible(), modal: modal(), element: panel() }), (state, previous) => {
    if (!previous?.open || state.open || previous.modal) return
    return returnDockedFocus(state.element)
  })
  onCleanup(() => {
    // The pane can be removed in the same update that hides it, before the
    // effect above observes the closed state.
    const element = panel()
    const orphaned = document.activeElement === document.body || element?.contains(document.activeElement) === true
    if (!orphaned || !pageVisible()) return
    returnDockedFocus(element)
  })

  createEffect(
    () => [modal() && !props.interactionSuspended, panel()] as const,
    ([active, element]) => {
      if (!active || !element) return
      const externalDialog = (target: Element | null) => {
        const dialog = target?.closest('[aria-modal="true"]')
        return dialog && dialog !== element && !element.contains(dialog)
      }
      const restoreBackground = hideOthers(element)
      const onTab = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.key !== "Tab") return
        const current = document.activeElement
        if (externalDialog(current)) return
        const stops = [...element.querySelectorAll<HTMLElement>(
          'a[href], button, input, select, textarea, iframe, summary, [contenteditable="true"], [tabindex]',
        )].filter((target) => target.tabIndex >= 0 && canRestoreFocus(target))
        const first = stops[0]
        const last = stops.at(-1)
        if (!first || !last || !element.contains(current) || current === element ||
          (event.shiftKey ? current === first : current === last)) {
          event.preventDefault()
          const target = (event.shiftKey ? last : first) ?? element
          target.focus({ preventScroll: true })
        }
      }
      const onFocus = (event: FocusEvent) => {
        const target = event.target
        if (target instanceof Element && !element.contains(target) && !externalDialog(target)) {
          element.focus({ preventScroll: true })
        }
      }
      document.addEventListener("keydown", onTab)
      document.addEventListener("focusin", onFocus)
      return () => {
        document.removeEventListener("keydown", onTab)
        document.removeEventListener("focusin", onFocus)
        restoreBackground()
      }
    },
  )

  const modalElementVisible = () => visible() && pageVisible() && panel()?.isConnected && panel()?.matches('[aria-modal="true"]')

  const onEscape = (event: KeyboardEvent) => {
    if (!modal() || props.interactionSuspended || event.key !== "Escape" || event.defaultPrevented || event.isComposing || drag().current?.isActive()) return
    // A nested menu owns Escape while its expanded trigger still has focus.
    if (event.target instanceof Element && event.target.closest(
      '[role=listbox], [role=menu], [data-slot=popover-content], ' +
      '[aria-expanded="true"]:is([aria-haspopup="listbox"], [data-slot="dropdown-menu-trigger"])',
    )) return
    event.preventDefault()
    if (props.onRestore) props.onRestore()
    else props.onClose()
  }

  return (
    <WorkbenchScope value={{ drag, escape: onEscape }}>
      <Show when={modal()}>
        <div
          data-slot="dialog-overlay"
          class="fixed inset-0 z-40 touch-none bg-black/50"
          style={{ "pointer-events": "auto" }}
          onClick={(event) => {
            if (!event.defaultPrevented && event.button === 0 && !event.ctrlKey) props.onClose()
          }}
        />
      </Show>
      <aside
          ref={setPanel}
          tabindex={-1}
          id="right-workbench"
          role={modal() ? "dialog" : "complementary"}
          aria-modal={modal() ? "true" : undefined}
          aria-label={text("workbench_c2730bc7")}
          hidden={!visible()}
          class={cn("flex min-h-0 min-w-0 flex-col bg-background", props.docked ? "shrink-0" : "fixed inset-y-0 right-0 z-50 shadow-lg md:border-l")}
          style={{
            width: props.docked ? typeof props.width === "string" ? props.width : `${props.width ?? 520}px` : "100%",
            "max-width": props.docked || props.expanded ? undefined : "min(56rem, max(calc(100vw - 3rem), 48rem))",
            display: visible() ? undefined : "none",
          }}
          onKeyDown={onEscape}
        >
          <DialogLayerMount value={panel}>{props.children}</DialogLayerMount>
      </aside>
    </WorkbenchScope>
  )
}

function SortableWorkbenchTab(props: {
  id: string
  index: number
  title: string
  selected: boolean
  manager?: DragDropManager
  dragging: boolean
  single: boolean
  disabled: boolean
  onMove: (id: string, direction: -1 | 1) => void
  text: UiText
  children: JSX.Element
}) {
  const [node, setNode] = createSignal<HTMLDivElement | undefined>(undefined, { ownedWrite: true })
  const [handle, setHandle] = createSignal<HTMLButtonElement | undefined>(undefined, { ownedWrite: true })
  const [sortable, setSortable] = createSignal<Sortable>()

  createEffect(
    () => ({ manager: props.manager, node: node(), handle: handle() }),
    ({ manager, node, handle }) => {
      if (!manager || !node || !handle) return
      const instance = new Sortable({ id: props.id, index: props.index, element: node, handle, disabled: props.disabled }, manager)
      setSortable(instance)
      return () => {
        instance.destroy()
        setSortable(undefined)
      }
    },
  )
  createEffect(() => [sortable(), props.index] as const, ([instance, index]) => {
    if (instance) instance.index = index
  })
  // Suspending interaction can cancel an optimistic DOM move. Keep its live
  // index until the drag manager restores the original order.
  createEffect(() => [sortable(), props.disabled] as const, ([instance, disabled]) => {
    if (instance) instance.disabled = disabled
  })

  return (
    <div
      ref={setNode}
      data-workbench-tab={props.selected ? "active" : "inactive"}
      data-dragging={props.dragging ? "" : undefined}
      class={cn("group/row flex h-full min-w-0 flex-none select-none items-center rounded-md text-muted-foreground feedback-motion switch-feedback",
        props.selected ? "text-[color:var(--workspace-accent,var(--primary))]" : "hover:bg-accent hover:text-foreground")}
      style={{ "max-width": "min(100%, 208px)", opacity: props.dragging ? 0.6 : 1 }}
    >
      <button
        ref={setHandle}
        hidden={props.single}
        type="button"
        aria-label={props.text("reorder_tab_82ab6e1e", { v0: props.title })}
        data-workbench-tab-handle={props.id}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        title={props.text("drag_to_reorder_use_alt_left_right_to_move_bb4c333a")}
        class="flex size-5 shrink-0 items-center justify-center rounded-sm opacity-40 outline-none group-hover/row:opacity-100 group-focus-within/row:opacity-100 feedback-motion transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        style={{ "touch-action": "none", cursor: "grab" }}
        onFocusIn={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (props.disabled || !event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return
          event.preventDefault()
          event.stopPropagation()
          props.onMove(props.id, event.key === "ArrowLeft" ? -1 : 1)
        }}
      ><GripVertical class="size-3.5" aria-hidden="true" /></button>
      {props.children}
    </div>
  )
}

export function RightWorkbenchContent(props: RightWorkbenchProps) {
  const text = createUiText()
  const scope = useContext(WorkbenchScope)
  const fallbackDrag: DragRef = { current: null }
  const drag = () => props.tabDragRef ?? scope?.drag() ?? fallbackDrag
  const [manager, setManager] = createSignal<DragDropManager>()
  const [draggingId, setDraggingId] = createSignal<string>()
  const [tabMenuOpen, setTabMenuOpen] = createSignal(false)
  const [tabList, setTabList] = createSignal<HTMLDivElement | undefined>(undefined, { ownedWrite: true })
  let tabMenuTrigger: HTMLButtonElement | undefined
  let addTabTrigger: HTMLButtonElement | undefined
  let closingTab: {
    key: string
    focusedButton: HTMLButtonElement | null
    scope: string | null | undefined
    menuReturnTarget?: HTMLButtonElement
  } | null = null
  let tabsContext: TabsContextValue | undefined
  const RegisterTabsContext = () => {
    tabsContext = useTabsContext()
    return null
  }

  const visible = () => props.visible !== false
  const browserEnabled = () => props.browserEnabled !== false
  const browserUnavailable = () => !browserEnabled() || props.browserSessionAvailable === false || props.browserBusy
  const browserTabs = () => browserEnabled() ? props.browserTabs ?? [] : []
  const browserValue = () => !props.browserEntryOpen && props.activeBrowserTabId && browserTabs().some((tab) => tab.tab_id === props.activeBrowserTabId)
    ? `browser:${props.activeBrowserTabId}` : "browser-entry"
  const selectedValue = () => props.activeTab === "browser" ? browserValue() : props.activeTab ?? "launcher"
  let tabsRoot!: HTMLElement
  // Browser polls replace the tab list. Only a change of visible tab should replay the fade.
  const visibleSelection = createMemo(() => visible() && props.pageVisible !== false && selectedValue())
  createEffect(visibleSelection, (value) => {
    if (!value) return
    return revealPanel(tabsRoot?.querySelector<HTMLElement>(':scope > [data-slot="tabs-content"]:not([hidden], .hidden)') ?? null, "fade")
  })
  const virtualTabSelected = () => selectedValue() === "launcher" || selectedValue() === "browser-entry"
  const visibleTabIds = createMemo(() => visibleWorkbenchTabIds(props.openToolTabs, browserTabs(), props.tabOrder))
  // Sortable reads its initial disabled state inside an effect callback. Resolve
  // reactive JSX getters here, while Solid can own their computations.
  const tabsDisabled = createMemo(() => props.interactionSuspended || !visible() || props.pageVisible === false)
  const hasTabs = () => visibleTabIds().length > 0
  // Browser titles can be longer than a single tab. Keep the full label menu for them.
  const canListTabs = () => visibleTabIds().length > 1 || browserTabs().length > 0
  const enabledEntries = createMemo(() => toolEntries.filter((entry) =>
    (browserEnabled() || entry.id !== "browser") &&
    (props.workEnabled || entry.id !== "work") &&
    (props.sideChatEnabled || entry.id !== "side-chat") &&
    (entry.id !== "results" || "results" in props) &&
    (entry.id !== "task-dag" || props.taskDag != null),
  ))

  const reorder = (from: number, to: number) => {
    const current = visibleTabIds()
    if (from === to || from < 0 || to < 0 || from >= current.length || to >= current.length) return
    const next = [...current]
    next.splice(to, 0, next.splice(from, 1)[0]!)
    props.onTabReorder?.(next)
  }
  const moveTab = (id: string, direction: -1 | 1) => {
    const from = visibleTabIds().indexOf(id)
    reorder(from, from + direction)
  }
  const selectValue = (value: string) => {
    if (props.interactionSuspended || drag().current?.isActive()) return
    // A newly opened tab becomes the controlled value before its trigger joins
    // Kobalte's collection. Ignore the primitive's transient first-tab fallback.
    if (!tabsContext?.listState().collection().getItem(selectedValue())) return
    if (value.startsWith("browser:")) props.onBrowserActivate?.(value.slice("browser:".length))
    else if (value !== "launcher" && value !== "browser-entry") props.onTabChange(value as WorkbenchToolTab)
  }
  const openEntry = (entry: RightWorkbenchTab) => {
    if (entry !== "browser" || !browserUnavailable()) props.onTabChange(entry)
  }
  const preserveFocusAfterAddMenu = () => {
    const trigger = addTabTrigger
    const panel = trigger?.closest<HTMLElement>("#right-workbench")
    if (!trigger || !panel) return
    const document = panel.ownerDocument
    const focused = document.activeElement
    const closing = closingTab
    if (closing?.focusedButton && (focused === closing.focusedButton || focused === document.body || focused === panel)) {
      closing.menuReturnTarget = trigger
    }
    if (!(focused instanceof HTMLElement) || focused === panel || focused === trigger ||
      focused.closest('[role="menu"]')) return
    const focusScope = props.focusScopeKey
    // Kobalte focuses the menu trigger after this callback even when the event is cancelled.
    // A docked workbench shares focus with the rest of the chat page.
    queueMicrotask(() => {
      if (visible() && props.pageVisible !== false && props.focusScopeKey === focusScope &&
        (props.docked || panel.contains(focused)) &&
        document.activeElement === trigger && canRestoreFocus(focused)) focused.focus({ preventScroll: true })
    })
  }
  const tabData = (key: string) => {
    const isBrowser = key.startsWith("browser:")
    const browserId = isBrowser ? key.slice("browser:".length) : undefined
    const tab = browserTabs().find((candidate) => candidate.tab_id === browserId)
    const value = isBrowser ? key : key.slice("tool:".length) as WorkbenchToolTab
    const entry = isBrowser ? entryFor("browser") : entryFor(value as WorkbenchToolTab)
    const title = isBrowser ? tab?.title || tab?.url || text("new_tab_9c5d3416") : nameOf(entry, text)
    const browserIndex = isBrowser ? visibleTabIds().slice(0, visibleTabIds().indexOf(key)).filter((id) => id.startsWith("browser:")).length + 1 : undefined
    return { isBrowser, browserId, browserIndex, value, title, icon: entry.icon }
  }

  onSettled(() => {
    const engine = new DragDropManager({ sensors: workbenchSensors })
    const unregisterStart = engine.monitor.addEventListener("dragstart", (event) => {
      if (event.operation.source) setDraggingId(String(event.operation.source.id))
    })
    const unregisterEnd = engine.monitor.addEventListener("dragend", (event) => {
      setDraggingId(undefined)
      const source = event.operation.source
      if (!event.canceled && isSortable(source)) reorder(source.initialIndex, source.index)
    })
    const isActive = () => !engine.dragOperation.controller?.signal.aborted &&
      (engine.dragOperation.status.initializing || engine.dragOperation.status.dragging)
    const cancellation = workbenchDragCancellation(engine, isActive)
    const reference = drag()
    const registration: WorkbenchTabDrag = {
      isActive,
      getSourceId: () => isActive() && engine.dragOperation.sourceIdentifier != null ? String(engine.dragOperation.sourceIdentifier) : null,
      cancel: cancellation.cancel,
    }
    // Drag feedback can move the focused handle out of the pane. Cancel from
    // the keyboard while the manager still owns the gesture, then restore only
    // that handle. Navigation cancellation leaves focus to the new surface.
    const cancelFromKeyboard = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !registration.isActive()) return
      const handle = engine.dragOperation.source?.handle
      event.preventDefault()
      event.stopImmediatePropagation()
      registration.cancel()
      if (!(handle instanceof HTMLElement)) return

      if (canRestoreFocus(handle)) handle.focus({ preventScroll: true })
      requestAnimationFrame(() => {
        if (reference.current === registration && document.activeElement === document.body && canRestoreFocus(handle)) {
          handle.focus({ preventScroll: true })
        }
      })
    }
    window.addEventListener("keydown", cancelFromKeyboard, true)
    reference.current = registration
    setManager(engine)
    return () => {
      window.removeEventListener("keydown", cancelFromKeyboard, true)
      registration.cancel()
      cancellation.dispose()
      unregisterStart()
      unregisterEnd()
      if (reference.current === registration) reference.current = null
      engine.destroy()
    }
  })

  // Scroll only the strip, including the tab's handle and close action.
  const revealTab = (list: HTMLElement | undefined) => {
    const item = list?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.parentElement
    if (!list || !item || !list.clientWidth) return
    const strip = list.getBoundingClientRect()
    const tab = item.getBoundingClientRect()
    if (tab.left < strip.left) list.scrollLeft += tab.left - strip.left
    else if (tab.right > strip.right) list.scrollLeft += tab.right - strip.right
  }
  createEffect(tabList, (element) => {
    if (!element) return
    const observer = new ResizeObserver(() => revealTab(element))
    observer.observe(element)
    return () => observer.disconnect()
  })
  createEffect(() => ({ key: selectedValue(), ids: visibleTabIds(), element: tabList() }), ({ element }) => {
    // The trigger may receive focus before its close button is laid out.
    const frame = requestAnimationFrame(() => revealTab(element))
    return () => cancelAnimationFrame(frame)
  })
  createEffect(visibleTabIds, (ids) => {
    const closing = closingTab
    if (!closing || ids.includes(closing.key)) return
    const frame = requestAnimationFrame(() => {
      if (closingTab !== closing) return
      closingTab = null
      // The last tab and its list may still be in the DOM when the update begins.
      if (!visible() || props.pageVisible === false || props.focusScopeKey !== closing.scope) return
      const focused = document.activeElement
      const panel = addTabTrigger?.closest('#right-workbench[aria-modal="true"]')
      if (focused !== document.body && !(closing.focusedButton &&
        (focused === panel || focused === closing.menuReturnTarget))) return
      const list = tabList()
      const next = (list?.isConnected
        ? list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]:not([aria-hidden="true"])')
          ?? list.querySelector<HTMLElement>('[role="tab"]:not([aria-hidden="true"])')
        : null) ?? addTabTrigger
      next?.focus()
    })
    return () => cancelAnimationFrame(frame)
  })
  createEffect(canListTabs, (available) => {
    if (!available) setTabMenuOpen(false)
  })

  return (
    <Tabs ref={(element: HTMLElement) => { tabsRoot = element }} value={selectedValue()} onValueChange={selectValue} class="min-h-0 flex-1 gap-0">
      <RegisterTabsContext />
      <div class={cn("workbench-tools flex shrink-0 items-center gap-0.5 px-2",
        props.activeTab === "browser"
          ? "h-[38px]"
          : "h-15 border-b")}>
        <Show when={hasTabs()} fallback={
          <Show when={props.activeTab === "browser"} fallback={<span class="min-w-0 flex-1 px-2 text-sm text-muted-foreground">{text("workbench_c2730bc7")}</span>}>
            <Button size="sm" variant="ghost" class="min-w-0 flex-1 justify-start" onClick={() => props.onTabChange(null)}>
              <ArrowLeft class="size-4" />{text("workbench_c2730bc7")}
            </Button>
          </Show>
        }>
          <TabsList
            ref={setTabList}
            aria-label={text("workbench_tabs_e5ddf68a")}
            class="h-full min-w-0 flex-1 justify-start gap-0 overflow-x-auto rounded-none bg-transparent p-0" style={{ "scrollbar-width": "none" }}
            // Kobalte handles Escape even when it cannot clear the tab selection.
            onKeyDown={scope?.escape}
          >
            <For each={visibleTabIds()}>{(key, index) => {
              const tab = createMemo(() => tabData(key))
              const active = () => selectedValue() === tab().value
              return (
                <SortableWorkbenchTab
                  id={key} index={index()} title={tab().title} selected={active()} manager={manager()}
                  dragging={draggingId() === key} single={visibleTabIds().length === 1} disabled={tabsDisabled()}
                  onMove={moveTab} text={text}
                >
                  <Tooltip placement="bottom">
                    <TooltipTrigger
                      as={TabsTrigger} value={tab().value} data-slot="tabs-trigger" data-state={active() ? "active" : "inactive"}
                      aria-label={tab().isBrowser ? text("browser_tab_bc1120de", { v0: tab().browserIndex, v1: tab().title }) : tab().title}
                      style={tab().isBrowser ? triggerStyle : { ...triggerStyle, "max-width": "176px" }}
                      class={triggerClass}
                      {...(virtualTabSelected() ? { tabindex: index() === 0 ? 0 : -1 } : {})}
                    >
                      <Dynamic component={tab().icon} class="size-4" aria-hidden="true" />
                      <span class="truncate">{tab().title}</span>
                    </TooltipTrigger>
                    <TooltipContent style={{ "max-width": "min(24rem, calc(100vw - 2rem))", "overflow-wrap": "anywhere" }}>{tab().title}</TooltipContent>
                  </Tooltip>
                  <button
                    type="button"
                    aria-label={tab().isBrowser ? text("close_browser_tab_df26cd49", { v0: tab().browserIndex, v1: tab().title }) : text("close_tab_547d17ad", { v0: tab().title })}
                    title={tab().isBrowser ? text("close_29f8e760", { v0: tab().title }) : text("close_a70f6657", { v0: tab().title })}
                    disabled={tab().isBrowser && props.browserBusy}
                    data-workbench-tab-close="" class={closeClass}
                    onFocusIn={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      const current = tab()
                      closingTab = {
                        key, scope: props.focusScopeKey,
                        focusedButton: document.activeElement === event.currentTarget ? event.currentTarget : null,
                      }
                      if (current.browserId) props.onBrowserClose?.(current.browserId)
                      else props.onToolClose(current.value as WorkbenchToolTab)
                    }}
                  ><X class="size-3.5" aria-hidden="true" /></button>
                </SortableWorkbenchTab>
              )
            }}</For>
            {/* Kobalte normalizes unknown values to the first real tab. Register
                untabbable placeholders so an intentionally open launcher or
                browser entry does not change the caller's selected tool. */}
            <TabsTrigger value="launcher" aria-hidden="true" style={{ display: "none" }} hidden disabled />
            <TabsTrigger value="browser-entry" aria-hidden="true" style={{ display: "none" }} hidden disabled />
          </TabsList>
        </Show>
        <DropdownMenu open={tabMenuOpen()} onOpenChange={setTabMenuOpen} placement="bottom-end">
          <DropdownMenuTrigger
            as={Button} ref={(node: HTMLButtonElement) => { tabMenuTrigger = node }} size="icon" variant="ghost" class="size-8 shrink-0"
            disabled={!canListTabs()} hidden={!canListTabs()} aria-label={text("workbench_open_tabs")}
          ><ChevronDown class="size-4" /></DropdownMenuTrigger>
          <DropdownMenuContent
            aria-label={text("workbench_open_tabs")} style={{ width: "min(24rem, calc(100vw - 2rem))" }}
            onCloseAutoFocus={(event: Event) => {
              if (tabMenuTrigger?.disabled) {
                event.preventDefault()
                addTabTrigger?.focus()
              }
            }}
          >
            <DropdownMenuRadioGroup value={selectedValue()} onValueChange={selectValue}>
              <For each={visibleTabIds()}>{(key) => {
                const tab = createMemo(() => tabData(key))
                return (
                  <DropdownMenuRadioItem
                    value={tab().value}
                    closeOnSelect
                    aria-label={tab().isBrowser ? text("browser_tab_bc1120de", { v0: tab().browserIndex, v1: tab().title }) : undefined}
                    style={{ "white-space": "normal", "overflow-wrap": "anywhere" }}
                  ><span class="min-w-0">{tab().title}</span></DropdownMenuRadioItem>
                )
              }}</For>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu placement="bottom-end">
          <DropdownMenuTrigger
            as={Button} ref={(node: HTMLButtonElement) => { addTabTrigger = node }} size="icon" variant="ghost" class="size-8 shrink-0"
            aria-label={text("open_workbench_tab_424b2095")}
          ><Plus class="size-4" /></DropdownMenuTrigger>
          <DropdownMenuContent onCloseAutoFocus={preserveFocusAfterAddMenu}>
            <For each={enabledEntries()}>{(entry) => (
              <DropdownMenuItem disabled={entry.id === "browser" && browserUnavailable()} onSelect={() => openEntry(entry.id)}>
                <Dynamic component={entry.icon} aria-hidden="true" />{nameOf(entry, text)}
              </DropdownMenuItem>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenu>
        {props.environmentAction}
        <Show when={props.onShowBesideChat}>
          <Button size="sm" variant="outline" class="h-8 shrink-0 gap-1.5" onClick={event => {
            // The action disappears on docking. Keep keyboard focus in this pane.
            event.currentTarget.closest<HTMLElement>("#right-workbench")?.focus({ preventScroll: true })
            props.onShowBesideChat?.()
          }}>
            <Columns2 aria-hidden="true" />{text("workbench_show_beside_chat")}
          </Button>
        </Show>
        <Show when={props.onToggleExpanded}>
          <Button size="icon" variant="ghost" class="size-8 shrink-0"
            title={text(props.expanded ? "workbench_restore" : "workbench_maximize")}
            aria-label={text(props.expanded ? "workbench_restore" : "workbench_maximize")}
            onClick={() => props.onToggleExpanded?.()}>
            <Show when={props.expanded} fallback={<Maximize2 />}><Minimize2 /></Show>
          </Button>
        </Show>
        <Button size="icon" variant="ghost" class="size-8 shrink-0" aria-label={text("collapse_workbench_739b282d")} onClick={props.onClose}>
          <Show when={props.docked} fallback={<X />}><PanelRight /></Show>
        </Button>
      </div>

      {/* Keep the tab strip and dock mounted while the destination loads. */}
      <Show when={visible() && props.openToolTabs.includes("inspector")}>
        <TabsContent value="inspector" class="flex min-h-0 overflow-hidden">
          <Loading fallback={<span role="status" class="sr-only">{text("loading_4927a53b")}</span>}>{props.inspector}</Loading>
        </TabsContent>
      </Show>
      <Show when={visible() && props.openToolTabs.includes("review")}>
        <TabsContent value="review" class="flex min-h-0 overflow-hidden">
          <Loading fallback={<span role="status" class="sr-only">{text("loading_4927a53b")}</span>}>{props.review}</Loading>
        </TabsContent>
      </Show>
      <Show when={visible() && props.openToolTabs.includes("results")}>
        <TabsContent value="results" class="flex min-h-0 min-w-0 overflow-hidden">
          <Loading fallback={<span role="status" class="sr-only">{text("loading_4927a53b")}</span>}>{props.results}</Loading>
        </TabsContent>
      </Show>
      <Show when={props.workEnabled && props.openToolTabs.includes("work")}>
        <TabsContent value="work" forceMount class={cn("min-h-0 overflow-hidden", props.activeTab === "work" ? "flex" : "hidden")}>{props.work}</TabsContent>
      </Show>
      <Show when={visible() && browserEnabled() && props.activeTab === "browser"}>
        <TabsContent value={browserValue()} forceMount class="flex min-h-0 min-w-0 overflow-hidden">{props.browser}</TabsContent>
      </Show>
      <Show when={visible() && props.openToolTabs.includes("subagents")}>
        <TabsContent value="subagents" forceMount class={cn("min-h-0 min-w-0 overflow-hidden", props.activeTab === "subagents" ? "flex" : "hidden")}>{props.subagents}</TabsContent>
      </Show>
      <Show when={props.sideChatEnabled && props.openToolTabs.includes("side-chat")}>
        <TabsContent value="side-chat" forceMount class={cn("min-h-0 min-w-0 overflow-hidden", visible() && props.activeTab === "side-chat" ? "flex" : "hidden")}>
          {props.sideChat}
        </TabsContent>
      </Show>
      <Show when={visible() && props.taskDag != null && props.openToolTabs.includes("task-dag")}>
        <TabsContent value="task-dag" class="flex min-h-0 min-w-0 overflow-hidden">{props.taskDag?.()}</TabsContent>
      </Show>
      <Show when={props.activeTab === null}>
        <TabsContent value="launcher" forceMount aria-labelledby={undefined} aria-label={text("workbench_c2730bc7")} class="flex min-h-0 flex-col items-center overflow-auto p-4">
          <div class="mt-1 w-full max-w-xs">
            <h2 class="mb-3 px-1 text-xs font-medium text-muted-foreground">{text("nothing_open_yet_7202c019")}</h2>
            <div class="grid gap-1">
              <For each={enabledEntries()}>{(entry) => {
                const disabled = () => entry.id === "browser" && browserUnavailable()
                return (
                  <button
                    type="button" disabled={disabled()}
                    title={text(disabled() ? "open_a_session_first_fc83ec3a" : entry.description)}
                    class="button-interaction flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left break-words outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    onClick={() => openEntry(entry.id)}
                  >
                    <Dynamic component={entry.icon} class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span class="min-w-0 flex-1 text-sm">{nameOf(entry, text)}</span>
                    <span class={disabled() ? "text-xs text-muted-foreground" : "sr-only"}>{text(disabled() ? "open_a_session_first_fc83ec3a" : entry.description)}</span>
                  </button>
                )
              }}</For>
            </div>
          </div>
        </TabsContent>
      </Show>
    </Tabs>
  )
}

export function RightWorkbench(props: RightWorkbenchProps) {
  return <RightWorkbenchSurface {...props}>
    <div class={props.preview ? "hidden" : "contents"}>
      <RightWorkbenchContent {...props} visible={!props.preview && props.visible !== false} />
    </div>
    <Show when={props.preview}>{render => render()()}</Show>
  </RightWorkbenchSurface>
}
