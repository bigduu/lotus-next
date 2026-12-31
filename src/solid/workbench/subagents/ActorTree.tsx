import { createEffect, createMemo, createSignal, createUniqueId, For, Show, untrack, type Accessor } from "solid-js"
import { Dynamic, type JSX } from "@solidjs/web"
import { defaultRangeExtractor, observeElementRect, type Rect, type VirtualItem, type Virtualizer } from "@tanstack/virtual-core"
import {
  ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDot, CircleMinus, CircleOff,
  CirclePause, CircleSlash, CircleX, Clock3, RefreshCw, type LucideIcon,
} from "@lucide/solid"

import { cn } from "@/lib/utils"
import type { ActorHealth } from "@services/chat/actorTopology"
import type { ActorTreeData, ActorTreeNode } from "@services/chat/actorTreeView"

import { createElementVirtualizer } from "../../history/createElementVirtualizer"
import { createUiText } from "../../shell/uiText"
import { createStatusMotion } from "../../ui/statusMotion"
import { Button } from "../../ui/button"

import { ActorAvatar } from "./ActorAvatar"
import { actorLifecycleLabel, actorTitle, agentDisplayName } from "./actorLabels"
import type { BranchSummary } from "@services/chat/subagentList"

const ROW_HEIGHT = 54
const WORKBENCH_ROW_HEIGHT = 68
const INITIAL_RECT = { width: 320, height: 320 }

type Text = ReturnType<typeof createUiText>
type Key = Parameters<Text>[0]

const placementKeys: Record<ActorTreeNode["placement"], Key | null> = {
  docker: "container_6d23f04b",
  ssh: null,
  schedulable: "pending_scheduling_d8eb0fb8",
  local: "local_8a94c4a1",
  remote: "remote_edca84b9",
  container: "container_6d23f04b",
  scheduled: "pending_scheduling_d8eb0fb8",
  unknown: "actor_placement_not_reported",
}

export function actorPlacement(node: ActorTreeNode, text: Text) {
  const key = placementKeys[node.placement]
  return key ? text(key) : "SSH"
}

const healthKeys: Record<ActorHealth, Key> = {
  healthy: "healthy_296de0e3",
  waiting: "waiting_26c8cfcb",
  stalled: "stalled_97daa1e1",
  failed: "unhealthy_428fb8bf",
  orphaned: "orphaned_a1d6c892",
  blocked_needs_input: "waiting_for_input_6569c6e6",
  lost: "disconnected_481cf3ad",
  unknown: "unknown_state_93e474c6",
}

/** One glanceable per-row status icon family (outlined circles), keyed by lifecycle. */
const LIFECYCLE_ICON: Record<ActorTreeNode["lifecycle"], { Icon: LucideIcon | null; cls: string }> = {
  active: { Icon: CircleDot, cls: "text-primary" },
  unknown: { Icon: CircleSlash, cls: "text-muted-foreground" },
  unconfirmed: { Icon: CircleSlash, cls: "text-muted-foreground" },
  cold: { Icon: CircleOff, cls: "text-muted-foreground" },
  queued: { Icon: Clock3, cls: "text-amber-500" },
  running: { Icon: null, cls: "text-primary" },
  suspended: { Icon: CirclePause, cls: "text-muted-foreground" },
  completed: { Icon: CircleCheck, cls: "text-emerald-500" },
  failed: { Icon: CircleX, cls: "text-destructive" },
  cancelled: { Icon: CircleMinus, cls: "text-muted-foreground" },
  retired: { Icon: CircleMinus, cls: "text-muted-foreground" },
  lost: { Icon: CircleAlert, cls: "text-destructive" },
}

/** Only an idle parent inherits a busy subtree; its own terminal outcome wins. */
const INHERITS_RUNNING: ReadonlySet<ActorTreeNode["lifecycle"]> = new Set(["active", "cold", "unknown"])

/**
 * A running descendant means its ancestors are orchestrating, not idle. Compute
 * the set of actors whose subtree contains a running node, so an idle parent
 * row can show the running indicator while keeping its own lifecycle text.
 */
function actorsWithRunningDescendant(topology: ActorTreeData): ReadonlySet<string> {
  const withRunningDescendant = new Set<string>()
  const hasRunningDescendant = (actorId: string, visited: Set<string>): boolean => {
    if (visited.has(actorId)) return false
    visited.add(actorId)
    let descendantRunning = false
    for (const childId of topology.childrenById[actorId] ?? []) {
      const child = topology.byId[childId]
      if (child && hasRunningDescendant(childId, visited)) descendantRunning = true
    }
    if (topology.byId[actorId]?.lifecycle === "running") descendantRunning = true
    if (descendantRunning) withRunningDescendant.add(actorId)
    return descendantRunning
  }
  if (topology.byId[topology.rootActorId]) {
    hasRunningDescendant(topology.rootActorId, new Set())
  }
  return withRunningDescendant
}

function showsRunning(node: ActorTreeNode | undefined, runningSubtrees: ReadonlySet<string>): boolean {
  return !!node && (node.lifecycle === "running"
    || INHERITS_RUNNING.has(node.lifecycle) && runningSubtrees.has(node.actorId))
}

/** Keep existing running siblings ahead of newly running ones, within each parent. */
function prioritizeRunningSiblings(
  topology: ActorTreeData,
  runningSubtrees: ReadonlySet<string>,
  previous?: ActorTreeData,
  approvalId?: string,
): ActorTreeData {
  const priority = new Set<string>()
  let id = approvalId
  while (id && topology.byId[id] && !priority.has(id)) {
    priority.add(id)
    id = topology.byId[id].parentActorId ?? undefined
  }
  const prior = previous?.rootActorId === topology.rootActorId ? previous : undefined
  const childrenById: Record<string, readonly string[]> = Object.create(null)
  for (const [parentId, childIds] of Object.entries(topology.childrenById)) {
    const remaining = new Set(childIds)
    const stableIds = (prior?.childrenById[parentId] ?? []).filter((id) => remaining.delete(id))
    stableIds.push(...remaining)
    childrenById[parentId] = stableIds.sort((left, right) =>
      Number(priority.has(right)) - Number(priority.has(left)) ||
      Number(showsRunning(topology.byId[right], runningSubtrees))
      - Number(showsRunning(topology.byId[left], runningSubtrees)))
  }
  return { ...topology, childrenById }
}

// Navigation and filtering share the live tree order, including collapsed branches.
export function createActorOrder(topology: Accessor<ActorTreeData>, approvalId?: Accessor<string | undefined>) {
  const running = createMemo(() => actorsWithRunningDescendant(topology()))
  const ordered = createMemo<ActorTreeData>(prior => prioritizeRunningSiblings(topology(), running(), prior, approvalId?.()))
  return { ordered, running }
}

interface VisibleActorRow {
  node: ActorTreeNode
  parentActorId: string | null
  position: number
  siblingCount: number
  hasChildren: boolean
  guides: number[]
}

/** Flatten only authorized, expanded nodes. The virtualizer mounts a bounded subset. */
function visibleActorRows(
  topology: ActorTreeData,
  expandedActorIds: ReadonlySet<string>,
): VisibleActorRow[] {
  const root = topology.byId[topology.rootActorId]
  if (!root) return []

  const result: VisibleActorRow[] = []
  const visited = new Set<string>()
  const stack: Array<{ actorId: string; parentActorId: string | null; position: number; siblingCount: number; guides: number[] }> = [
    { actorId: topology.rootActorId, parentActorId: null, position: 1, siblingCount: 1, guides: [] },
  ]
  while (stack.length > 0) {
    const next = stack.pop()!
    if (visited.has(next.actorId)) continue
    const node = topology.byId[next.actorId]
    if (!node) continue
    visited.add(next.actorId)
    const childIds = topology.childrenById[next.actorId] ?? []
    result.push({
      node,
      parentActorId: next.parentActorId,
      position: next.position,
      siblingCount: next.siblingCount,
      hasChildren: childIds.length > 0,
      guides: next.guides,
    })
    if (!expandedActorIds.has(next.actorId)) continue
    const guides = next.position < next.siblingCount && node.depth < 4
      ? [...next.guides, node.depth - 1] : next.guides
    for (let index = childIds.length - 1; index >= 0; index -= 1) {
      stack.push({
        actorId: childIds[index],
        parentActorId: next.actorId,
        position: index + 1,
        siblingCount: childIds.length,
        guides,
      })
    }
  }
  return result
}

type TreeVirtualizer = Virtualizer<HTMLDivElement, HTMLDivElement>

function observeTreeRect(instance: TreeVirtualizer, callback: (rect: Rect) => void) {
  return observeElementRect(instance, (rect) => callback({
    width: rect.width || INITIAL_RECT.width,
    height: rect.height || INITIAL_RECT.height,
  }))
}

export type UpdateExpansion = (previous: ReadonlySet<string>) => ReadonlySet<string>

interface ActorBranches {
  statusReady: boolean
  running: ReadonlySet<string>
  branches: ReadonlyMap<string, BranchSummary>
  approvalId?: string
}

export interface ActorTreeProps {
  topology: ActorTreeData
  unconfirmed?: boolean
  selectedActorId: string | null
  onSelectActor: (actorId: string) => void
  revealSelected?: boolean
  fillHeight?: boolean
  externalHeading?: boolean
  inspector?: ActorBranches
  workbench?: ActorBranches & {
    filtered: boolean
    contributions?: ReadonlyMap<string, string>
  }
  expansion?: { ids: ReadonlySet<string>; update: (change: UpdateExpansion) => void }
  unreadActorIds?: ReadonlySet<string>
  error?: string | null
  onRetry?: () => void
  retryable?: boolean
  class?: string
}

/** Public topology is rendered independently of the caller's content authority. */
export function ActorTree(props: ActorTreeProps) {
  const text = createUiText()
  const id = createUniqueId()
  const [viewport, setViewport] = createSignal<HTMLDivElement | null>(null, { ownedWrite: true })
  const [localExpansion, setLocalExpansion] = createSignal<ReadonlySet<string>>(untrack(() => new Set([props.topology.rootActorId])))
  const expandedIds = () => props.expansion?.ids ?? localExpansion()
  const expansionUpdate = () => props.expansion?.update ?? setLocalExpansion
  const [activeActorId, setActiveActorId] = createSignal<string | null>(untrack(() => props.selectedActorId ?? props.topology.rootActorId))
  let previousSelection: string | null = null
  let selectedInFilter = false

  const context = () => props.workbench ?? props.inspector
  const order = createActorOrder(() => props.topology)
  const runningSubtrees = () => context()?.running ?? order.running()
  const ordered = () => context() ? props.topology : order.ordered()

  const rows = createMemo(() => visibleActorRows(ordered(), expandedIds()))
  const activeIndex = createMemo(() => Math.max(0, rows().findIndex((row) => row.node.actorId === activeActorId())))
  const selectedIndex = createMemo(() => rows().findIndex((row) => row.node.actorId === props.selectedActorId))
  const virtualizer = createElementVirtualizer<HTMLDivElement, HTMLDivElement>(() => {
    const entries = rows()
    const index = activeIndex()
    return {
      count: entries.length,
      getScrollElement: viewport,
      getItemKey: (index) => entries[index]?.node.actorId ?? index,
      estimateSize: () => props.workbench ? WORKBENCH_ROW_HEIGHT : ROW_HEIGHT,
      overscan: 4,
      initialRect: INITIAL_RECT,
      observeElementRect: observeTreeRect,
      rangeExtractor: (range) => {
        const visible = defaultRangeExtractor(range)
        // Keep the active descendant mounted even after the user scrolls away.
        return !entries.length || visible.includes(index) ? visible : [...visible, index].sort((left, right) => left - right)
      },
    }
  })

  const rootActorId = createMemo(() => props.topology.rootActorId)
  createEffect(rootActorId, (rootId) => {
    previousSelection = null
    selectedInFilter = false
    setLocalExpansion(new Set([rootId]))
    setActiveActorId(props.selectedActorId ?? rootId)
  })
  createEffect(() => {
    const selected = props.selectedActorId
    return { selected, topology: props.topology, filtered: !!props.workbench?.filtered, update: expansionUpdate() }
  }, ({ selected, topology, filtered, update }) => {
    // Reveal explicit navigation, including a new selection made in search.
    // A saved selection or a filter round trip is not a request to undo a fold.
    if (selected === previousSelection && !(selectedInFilter && !filtered)) return
    if (!selected) { previousSelection = null; return }
    const actor = topology.byId[selected]
    if (!actor) return
    const restoringTree = previousSelection === null && props.workbench && props.revealSelected
    previousSelection = selected
    selectedInFilter = filtered
    setActiveActorId(selected)
    if (restoringTree) return
    update((current) => {
      const next = new Set(current)
      const visited = new Set<string>()
      let parentId = actor.parentActorId
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId)
        next.add(parentId)
        parentId = topology.byId[parentId]?.parentActorId ?? null
      }
      return next.size === current.size ? current : next
    })
  })
  createEffect(() => [props.revealSelected, selectedIndex()] as const, ([reveal, index]) => {
    if (index < 0 || (!reveal && !props.workbench)) return
    const frame = requestAnimationFrame(() => {
      // In a narrow workbench the tree stays mounted but has no scrollable box.
      if (reveal || viewport()?.clientHeight) virtualizer.instance.scrollToIndex(index, { align: "auto" })
    })
    return () => cancelAnimationFrame(frame)
  })

  const toggle = (actorId: string) => {
    const update = expansionUpdate()
    update((current) => {
      const next = new Set(current)
      if (next.has(actorId)) next.delete(actorId)
      else next.add(actorId)
      return next
    })
  }
  const activate = (index: number) => {
    const row = rows()[index]
    if (!row) return
    setActiveActorId(row.node.actorId)
    virtualizer.instance.scrollToIndex(index, { align: "auto" })
  }
  const onTreeKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
    const entries = rows()
    const index = activeIndex()
    const row = entries[index]
    if (!row) return
    switch (event.key) {
      case "ArrowDown": activate(Math.min(entries.length - 1, index + 1)); break
      case "ArrowUp": activate(Math.max(0, index - 1)); break
      case "Home": activate(0); break
      case "End": activate(entries.length - 1); break
      case "ArrowRight":
        if (row.hasChildren && !expandedIds().has(row.node.actorId)) toggle(row.node.actorId)
        else if (row.hasChildren) activate(index + 1)
        break
      case "ArrowLeft":
        if (row.hasChildren && expandedIds().has(row.node.actorId)) toggle(row.node.actorId)
        else if (row.parentActorId) activate(entries.findIndex((entry) => entry.node.actorId === row.parentActorId))
        break
      case "Enter":
      case " ": props.onSelectActor(row.node.actorId); break
      default: return
    }
    event.preventDefault()
  }

  return (
    <div class={cn("@container flex min-h-0 min-w-0 flex-col", props.class)} data-actor-tree="">
      <Show when={!props.externalHeading}>
        <div class="flex items-center justify-between gap-2 px-3 py-2 text-sm font-medium">
          <span>{text("agent_structure_4cf93237")}</span>
          <Show when={props.topology.needsSnapshot}>
            <span role="status" class="text-xs font-normal text-muted-foreground">{text("syncing_954ec984")}</span>
          </Show>
        </div>
      </Show>
      <Show when={props.error}>
        <div role="alert" class="flex items-center gap-2 px-3 py-2 text-xs text-destructive">
          <span class="min-w-0 flex-1 break-words">{props.error}</span>
          <Show when={props.onRetry && props.retryable !== false}>
            <Button size="sm" variant="outline" onClick={props.onRetry}><RefreshCw />{text("retry_b8784c8d")}</Button>
          </Show>
        </div>
      </Show>
      <Show when={rows().length > 0} fallback={
        <p class="px-3 py-4 text-sm text-muted-foreground">
          {props.topology.needsSnapshot ? text("loading_agent_structure_53ba2f19") : props.error ? null : text("no_agents_to_display_ea1f7e8b")}
        </p>
      }>
        <div
          ref={setViewport}
          role="tree"
          aria-label={text("agent_session_structure_0bfa0e40")}
          aria-activedescendant={`${id}-actor-${activeIndex()}`}
          tabindex={0}
          onKeyDown={onTreeKeyDown}
          class={cn("min-h-0 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring",
            props.fillHeight ? "flex-1" : "max-h-80")}
          data-actor-tree-scroll=""
        >
          <div class="relative w-full" style={{ height: `${virtualizer.totalSize()}px` }} data-actor-tree-virtual="">
            <For each={virtualizer.items()} keyed={(item) => item.key}>{(item) => (
              <ActorRow
                workbench={props.workbench}
                branches={context()?.branches}
                branchStatusReady={context()?.statusReady ?? !props.unconfirmed}
                pending={context()?.approvalId === rows()[item().index]?.node.actorId}
                item={item}
                row={() => rows()[item().index]}
                id={`${id}-actor-${item().index}`}
                text={text}
                active={activeIndex() === item().index}
                selected={props.selectedActorId === rows()[item().index]?.node.actorId}
                expanded={expandedIds()}
                unconfirmed={props.unconfirmed}
                runningSubtrees={runningSubtrees()}
                unreadIds={props.unreadActorIds}
                onClick={(actorId, disclose) => {
                  setActiveActorId(actorId)
                  viewport()?.focus()
                  if (disclose) toggle(actorId)
                  else props.onSelectActor(actorId)
                }}
              />
            )}</For>
          </div>
        </div>
      </Show>
    </div>
  )
}

function ActorRow(props: {
  workbench?: ActorTreeProps["workbench"]
  branches?: ReadonlyMap<string, BranchSummary>
  pending: boolean
  item: Accessor<VirtualItem>
  row: Accessor<VisibleActorRow | undefined>
  id: string
  text: Text
  active: boolean
  selected: boolean
  expanded: ReadonlySet<string>
  branchStatusReady: boolean
  runningSubtrees: ReadonlySet<string>
  unconfirmed?: boolean
  unreadIds?: ReadonlySet<string>
  onClick: (actorId: string, disclose: boolean) => void
}) {
  return <Show when={props.row()}>{(entry) => {
    const node = () => entry().node
    const text = props.text
    const expanded = () => props.expanded.has(node().actorId)
    const folded = () => {
      const branch = !expanded() && props.branches?.get(node().actorId)
      if (!branch) return
      const count = text("subagent_hidden_count", { n: branch.count })
      if (!props.branchStatusReady) return count + " · " + text("unconfirmed_c098e854")
      // Put actionable descendants first even when a narrow row truncates the caption.
      return [
        branch.approvals && text("subagent_pending_approval") + " " + branch.approvals,
        branch.attention && text("subagent_attention") + " " + branch.attention,
        count,
        branch.running && text("running_1f0eb99b") + " " + branch.running,
      ].filter(Boolean).join(" · ")
    }
    const contribution = () => props.unconfirmed ? undefined : props.workbench?.contributions?.get(node().actorId)
    const unread = () => props.unreadIds?.has(node().actorId) ?? false
    const lifecycle = () => actorLifecycleLabel(node(), text)
    const stopWarning = () => node().localTaskDiagnostic === "stop_unconfirmed" && node().lifecycle !== "unknown"
      ? text("native_task_stop_unconfirmed") : null
    const placement = () => actorPlacement(node(), text)
    const description = () => node().placement !== "unknown" ? undefined : text(
      node().placementUnavailableReason === "no_activation" ? "actor_placement_no_activation"
        : node().placementUnavailableReason === "native_task" ? "actor_placement_native_task" : "actor_placement_missing",
    )
    const health = () => {
      const state = node().health
      return text(state === null ? "health_unknown_d7b6f7ae" : healthKeys[state])
    }
    const counts = () => [
      node().queuedCount !== null && node().queuedCount! > 0 ? text("queued_0d272e30", { v0: node().queuedCount }) : null,
      node().waitingForCount !== null && node().waitingForCount! > 0 ? text("waiting_23f9a84a", { v0: node().waitingForCount }) : null,
      node().pendingRequestCount !== null && node().pendingRequestCount! > 0 ? text("requests_25082fa5", { v0: node().pendingRequestCount }) : null,
    ].filter(Boolean)
    const inheritsRunning = () => node().lifecycle !== "running" && showsRunning(node(), props.runningSubtrees)
    // A parent can display a busy descendant without running a task itself.
    const bindStatus = createStatusMotion(() => {
      const state = node().lifecycle
      if (props.unconfirmed || state === "unconfirmed" || state === "unknown") return
      if (state === "running") return "running"
      return state === "completed" ? "done" : "waiting"
    })
    const statusIcon = () => LIFECYCLE_ICON[inheritsRunning() ? "running" : node().lifecycle]
    const indent = (depth: number) => `min(${Math.min(depth, 6) * 18}px, ${Math.min(depth, 6) * 4}cqi)`

    return (
      <div
        id={props.id}
        role="treeitem"
        tabindex={-1}
        aria-level={node().depth + 1}
        aria-posinset={entry().position}
        aria-setsize={entry().siblingCount}
        aria-expanded={entry().hasChildren ? expanded() ? "true" : "false" : undefined}
        aria-selected={props.selected ? "true" : "false"}
        aria-label={[
          actorTitle(node(), text), node().role || text("agent_5e84ea61"),
          props.workbench && props.unconfirmed ? text("unconfirmed_c098e854") : lifecycle(),
          contribution(), stopWarning(), placement(), health(), ...counts(), folded(), props.pending ? text("subagent_pending_approval") : null, unread() ? text("has_unread_messages") : null,
        ].filter(Boolean).join(text("list_separator"))}
        aria-description={description()}
        data-actor-id={node().actorId}
        class={props.workbench ? "absolute left-0 top-0 flex w-full cursor-pointer items-center text-sm" : cn(
          "absolute left-0 top-0 flex w-full cursor-pointer items-center gap-1.5 overflow-hidden rounded-lg px-2 text-left text-sm hover:bg-accent/50",
          props.selected && "bg-accent text-accent-foreground",
          !props.selected && props.active && "bg-primary/10",
        )}
        style={{
          height: `${props.item().size}px`,
          transform: `translateY(${props.item().start}px)`,
          "box-shadow": !props.workbench && props.selected ? "inset 2px 0 var(--primary)" : undefined,
          "padding-inline-start": props.workbench ? undefined : `calc(8px + ${indent(node().depth)})`,
        }}
        onClick={(event) => {
          props.onClick(node().actorId, entry().hasChildren && !!event.target.closest("[data-actor-toggle]"))
        }}
      >
        <Show when={props.workbench} fallback={
          <>
            <For each={entry().guides}>{level =>
              <span aria-hidden="true" class="inspector-tree-guide"
                style={{ "inset-inline-start": `calc(18px + ${indent(level)})` }} />
            }</For>
            <Show when={node().depth > 0 && node().depth <= 6}>
              <span class="inspector-tree-elbow" aria-hidden="true"
                data-continues={entry().position < entry().siblingCount ? "" : undefined}
                style={{ "inset-inline-start": `calc(18px + ${indent(node().depth - 1)})` }} />
            </Show>
            <span data-actor-toggle="" aria-hidden="true" class="flex size-5 shrink-0 items-center justify-center">
              <Show when={entry().hasChildren}>
                <Show when={expanded()} fallback={<ChevronRight class="size-4" />}><ChevronDown class="size-4" /></Show>
              </Show>
            </span>
            <span
              ref={bindStatus}
              data-actor-status={node().lifecycle}
              data-inherits-running={inheritsRunning() ? "true" : undefined}
              aria-hidden="true"
              title={inheritsRunning() ? text("running_1f0eb99b") : lifecycle()}
              class={cn("flex size-3.5 shrink-0 items-center justify-center", statusIcon().cls)}
            >
              <Show when={statusIcon().Icon} fallback={<span class="activity-pulse" />}>
                {(Icon) => <Dynamic component={Icon()} class="size-3.5" />}
              </Show>
            </span>
            <span class="min-w-0 flex-1">
              <span class="flex min-w-0 items-center gap-1">
                <span data-actor-title="" class="truncate font-medium leading-tight" title={node().title}>
                  {actorTitle(node(), text)}
                </span>
                <Show when={unread()}><span class="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" /></Show>
              </span>
              <span class="block truncate text-xs text-muted-foreground" title={[node().role, lifecycle(), stopWarning(), placement(), health(), ...counts()].filter(Boolean).join(" · ")}>
                <span class={cn((node().lifecycle === "failed" || node().lifecycle === "lost") && "text-destructive")}>{lifecycle()}</span>
                <Show when={props.pending}> · {text("subagent_pending_approval")}</Show>
                <Show when={folded()}> · {folded()}</Show>
                <Show when={stopWarning()}> · {stopWarning()}</Show>
                {counts().length ? ` · ${counts().join(" · ")}` : ""}
                <Show when={node().health !== null}> · {health()}</Show>
                <span class={node().placement === "unknown" ? "sr-only" : undefined}> · <span data-actor-placement="" title={description()}>{placement()}</span></span>
                <span class="sr-only">{node().role || text("agent_5e84ea61")}</span>
              </span>
            </span>
          </>
        }>
          <WorkbenchRow entry={entry()} expanded={expanded()} selected={props.selected} active={props.active}
            pending={props.pending} description={description()} unconfirmed={props.unconfirmed}
            folded={folded()} contribution={contribution()} />
        </Show>
      </div>
    )
  }}</Show>
}

export function ActorStatus(props: { node: ActorTreeNode; pending?: boolean; unconfirmed?: boolean; pill?: boolean }) {
  const text = createUiText()
  const state = () => props.pending ? "suspended" : props.unconfirmed ? "unconfirmed" : props.node.lifecycle
  const label = () => props.pending ? text("subagent_pending_approval")
    : props.unconfirmed ? text("unconfirmed_c098e854") : actorLifecycleLabel(props.node, text)
  const icon = () => LIFECYCLE_ICON[state()]
  const bind = createStatusMotion(() => props.unconfirmed ? undefined
    : state() === "running" ? "running" : state() === "completed" ? "done" : "waiting")
  return (
    <span title={label()} class={cn("inline-flex min-w-0 items-center gap-1 text-xs font-medium",
      props.pill ? "max-w-full rounded-full bg-muted px-2 py-1" : "subagent-row-status shrink-0",
      state() === "completed" ? "text-muted-foreground" : icon().cls,
      state() === "running" && "subagent-running", state() === "running" && props.pill && "subagent-live-pill",
      props.pending && "text-amber-700 dark:text-amber-300", props.pending && props.pill && "bg-amber-500/15")}>
      <span ref={bind} data-actor-status={props.pending ? "approval" : state()}
        class="grid size-3.5 shrink-0 place-items-center" aria-hidden="true">
        <Show when={icon().Icon} fallback={<span class="activity-pulse" />}>
          {(Icon) => <Dynamic component={Icon()} class="size-3.5" />}
        </Show>
      </span>
      <span class="truncate">{label()}</span>
    </span>
  )
}

function WorkbenchRow(props: {
  entry: VisibleActorRow
  expanded: boolean
  selected: boolean
  active: boolean
  pending: boolean
  unconfirmed?: boolean
  description?: string
  folded?: string
  contribution?: string
}) {
  const text = createUiText()
  const node = () => props.entry.node
  const depth = () => Math.min(4, node().depth)
  const root = () => node().parentActorId === null
  const offset = (level: number) => `calc(24px + ${level} * clamp(14px, 5cqi, 22px))`
  const title = () => actorTitle(node(), text)
  const subtitle = () => [props.folded, props.contribution].filter(Boolean).join(" · ")
  const disclosure = () => (
    <span data-actor-toggle={root() ? "" : undefined} aria-hidden="true" class="z-10 grid size-5 shrink-0 place-items-center rounded-md border bg-background text-muted-foreground hover:text-primary">
      <Show when={props.expanded} fallback={<ChevronRight class="size-3.5" />}><ChevronDown class="size-3.5" /></Show>
    </span>
  )
  return (
    <>
      <For each={props.entry.guides}>{level =>
        <span aria-hidden="true" class="absolute inset-y-0 border-l" style={{ left: offset(level) }} />
      }</For>
      <Show when={!root()}>
        <span aria-hidden="true" style={{ left: offset(depth() - 1) }}
          class={cn("subagent-elbow absolute top-0 border-b border-l", props.selected && "subagent-connector")} />
        <Show when={props.entry.position < props.entry.siblingCount}>
          <span aria-hidden="true" style={{ left: offset(depth() - 1) }} class="absolute inset-y-0 border-l" />
        </Show>
        <Show when={props.entry.hasChildren}>
          <span class="absolute z-10 grid size-8 -translate-x-1/2 place-items-center" data-actor-toggle=""
            style={{ left: offset(depth() - 1) }}>{disclosure()}</span>
        </Show>
      </Show>
      <Show when={props.expanded && props.entry.hasChildren}>
        <span aria-hidden="true" class="absolute bottom-0 h-4 border-l" style={{ left: offset(depth()) }} />
      </Show>
      <span class={cn("subagent-row flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2 hover:bg-accent/60",
          props.entry.hasChildren && "bg-muted/50",
          props.selected && !root() && "subagent-selected",
          props.active && "subagent-active")}
        style={{ "margin-inline-start": root() ? "0" : `calc(${offset(depth() - 1)} + 8px)` }}>
        <ActorAvatar id={node().actorId} root={root()} class="size-8" />
        <span class="min-w-0 flex-1">
          <span class="flex items-center justify-between gap-1.5">
            <span data-actor-title="" class="truncate font-semibold" title={title()}>{root() ? title() : agentDisplayName(title())}</span>
            <Show when={!root()} fallback={<Show when={props.entry.hasChildren}>{disclosure()}</Show>}>
              <ActorStatus node={node()} pending={props.pending} unconfirmed={props.unconfirmed} />
            </Show>
          </span>
          <Show when={subtitle() || root() || node().placement !== "unknown"}>
            <span class="mt-0.5 block truncate text-xs text-muted-foreground"
              title={subtitle() || props.description} data-actor-placement={subtitle() ? undefined : ""}>
              {subtitle() || (root() ? text("subagent_root") : actorPlacement(node(), text))}
            </span>
          </Show>
        </span>
      </span>
    </>
  )
}
