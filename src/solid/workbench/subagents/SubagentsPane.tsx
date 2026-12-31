import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Dynamic } from "@solidjs/web"
import { AudioLines, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, ListTree, Monitor, RefreshCw, Search, X } from "@lucide/solid"

import { cn } from "@/lib/utils"
import type { BranchExpansion, WorkbenchSubagents } from "@/lib/workbenchState"
import { actorSnapshotTree } from "@services/chat/actorSnapshot"
import type { ActorTreeData, ActorTreeNode } from "@services/chat/actorTreeView"

import type { HistoryReadingAnchor } from "../../history/VirtualHistory"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "../../ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover"

import { ActorSnapshotNotice } from "./ActorSnapshotNotice"
import { TeamOverview } from "./TeamOverview"
import { ActorAvatar } from "./ActorAvatar"
import { branchSummaries, subagentList, type SubagentFilter } from "@services/chat/subagentList"
import "./subagents.css"
import { ActorTree, ActorStatus, actorPlacement, createActorOrder, type UpdateExpansion } from "./ActorTree"
import { actorLifecycleLabel, actorTitle, agentDisplayName } from "./actorLabels"
import { createActorSnapshot } from "./createActorSnapshot"
import { SubagentTranscriptPane, type SubagentTranscriptPaneProps } from "./SubagentTranscriptPane"

type Text = ReturnType<typeof createUiText>

function parentPath(node: ActorTreeNode, topology: ActorTreeData, text: Text) {
  const parents: string[] = []
  const visited = new Set<string>()
  let actorId = node.parentActorId
  while (actorId && !visited.has(actorId)) {
    visited.add(actorId)
    const parent = topology.byId[actorId]
    if (!parent) break
    parents.push(actorTitle(parent, text))
    actorId = parent.parentActorId
  }
  return parents.reverse().join(" / ")
}

function SubagentPicker(props: {
  child: ActorTreeNode
  approvalId?: string
  topology: ActorTreeData
  onSelect: (id: string) => void
}) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const children = createMemo(() => Object.values(props.topology.byId).filter((node) => node.parentActorId !== null))

  return (
    <Popover open={open()} placement="bottom-end" onOpenChange={(next) => {
      if (next) setQuery("")
      setOpen(next)
    }}>
      <PopoverTrigger as={Button} variant="ghost" size="sm" class="subagent-switch min-w-0 shrink gap-1" aria-label={text("switch_subagent")}>
        <span class="truncate text-lg font-semibold" title={actorTitle(props.child, text)}>{agentDisplayName(actorTitle(props.child, text))}</span>
        <ChevronDown />
      </PopoverTrigger>
      <PopoverContent aria-label={text("switch_subagent")}
        class="flex max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
        style={{
          width: "max(20rem, var(--kb-popper-anchor-width, 0px))",
          "max-height": "min(21rem, var(--kb-popper-content-available-height, 100dvh))",
        }}>
        <Command label={text("search_subagents")} class="min-h-0">
          <div class="relative shrink-0">
            <Search aria-hidden="true" class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <CommandInput value={query()} onValueChange={setQuery} placeholder={text("search_subagents")}
              class="h-9 min-w-0 border-b pr-2 pl-8"
              style={{ "--focus-shadow": "inset 0 -2px 0 var(--focus-ring)" }} />
          </div>
          <CommandList label={text("switch_subagent")} class="min-h-0 overscroll-y-contain p-1">
            <CommandEmpty class="p-2 text-xs text-muted-foreground">{text("no_matching_subagents")}</CommandEmpty>
            <For each={children()} keyed={(node) => node.actorId}>{(node) => {
              const title = () => actorTitle(node(), text)
              const path = () => parentPath(node(), props.topology, text)
              const status = () => node().actorId === props.approvalId ? text("subagent_pending_approval") : actorLifecycleLabel(node(), text)
              return (
                <CommandItem value={node().actorId} keywords={[title(), path(), status()]}
                  class="gap-2 rounded-lg px-2.5 py-1.5"
                  onSelect={() => { props.onSelect(node().actorId); setOpen(false) }}>
                  <ActorAvatar id={node().actorId} class="size-8" />
                  <span class="min-w-0 flex-1 wrap-anywhere">
                    <span class="block text-sm font-medium">{title()}</span>
                    <span class="block text-xs text-muted-foreground">{status()} · {path()}</span>
                  </span>
                  <Show when={node().actorId === props.child.actorId}>
                    <Check aria-hidden="true" class="size-4 shrink-0 text-primary" />
                  </Show>
                </CommandItem>
              )
            }}</For>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export interface SubagentsPaneProps extends Pick<SubagentTranscriptPaneProps, "theme" | "onOpenLink" | "onPreviewImage" | "approval"> {
  rootId: string | null
  active: boolean
  descendantCount: number | null
  selection: WorkbenchSubagents
  onSelectChild: (id: string) => void
  onShowTree: () => void
  onMissingChild: (id: string) => void
  onExpandedChange: (expansion: BranchExpansion) => void
  readingAnchors: Map<string, HistoryReadingAnchor>
  expandedChildren: Set<string>
}

export function SubagentsPane(props: SubagentsPaneProps) {
  const text = createUiText()
  const locale = createUiLocale()
  const interestedActor = () => props.selection.view === "messages" && props.selection.childId !== props.rootId
    ? props.selection.childId : null
  const { state, authorizedActor, refresh, showRefresh, motionReady, statusReady } = createActorSnapshot(
    () => props.rootId, () => props.active, interestedActor, () => props.descendantCount,
  )
  const snapshot = createMemo(() => state().snapshot)
  const loading = createMemo(() => state().loading)
  const retainedError = () => snapshot() ? state().error : null
  const notice = () => (
    <ActorSnapshotNotice reason={state().gapReason} actorId={state().gapActorId} error={retainedError()}
      onRetry={state().retryable ? () => void refresh() : undefined} />
  )
  let previousTree: ActorTreeData | undefined
  const topology = createMemo<ActorTreeData>(() => {
    locale()
    const confirmed = snapshot()
    if (confirmed) return actorSnapshotTree(confirmed, loading(), previousTree)
    return { rootActorId: props.rootId ?? "", byId: Object.create(null), childrenById: Object.create(null), needsSnapshot: loading() }
  })
  createEffect(topology, (tree) => { previousTree = tree })

  const child = createMemo(() => {
    const id = props.selection.childId
    const tree = topology()
    const node = id ? tree.byId[id] : undefined
    return node?.parentActorId && tree.rootActorId === props.rootId ? node : null
  })
  const reading = () => props.selection.view === "messages" && child() !== null
  const transcriptId = () => props.active && reading() ? authorizedActor() : null
  let pane: HTMLElement | undefined
  let nextFocus: "tree" | "messages" | null = null
  let focusFrame: number | undefined
  let missingReported: string | null = null

  onCleanup(() => {
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
  })
  createEffect(() => [props.active, reading()] as const, ([active, isReading]) => {
    if (!active || nextFocus !== (isReading ? "messages" : "tree")) return
    nextFocus = null
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    focusFrame = requestAnimationFrame(() => {
      focusFrame = undefined
      if (props.active && reading() === isReading) {
        pane?.querySelector<HTMLElement>(isReading ? "[data-return-to-tree]" : '[role="tree"]')?.focus({ preventScroll: true })
      }
    })
  })

  createEffect(() => ({
    active: props.active, childId: props.selection.childId, child: child(), rootId: props.rootId, state: state(),
  }), ({ active, childId, child, rootId, state }) => {
    if (child || !childId || !rootId || childId === rootId) { missingReported = null; return }
    if (!active || !state.snapshot || state.loading || state.error || state.gapReason || state.rootId !== rootId) return
    const key = JSON.stringify([rootId, childId])
    if (missingReported === key) return
    missingReported = key
    props.onMissingChild(childId)
  })

  const selectChild = (id: string) => {
    const tree = topology()
    if (tree.rootActorId === props.rootId && tree.byId[id]?.parentActorId) props.onSelectChild(id)
  }

  const approvalId = () => statusReady() ? props.approval?.childId : undefined
  const order = createActorOrder(topology, approvalId)
  const [query, setQuery] = createSignal("")
  const [searching, setSearching] = createSignal(false)
  const [filter, setFilter] = createSignal<SubagentFilter>("all")
  const [collapsed, setCollapsed] = createSignal(new Set<string>())
  const list = createMemo(() => subagentList(order.ordered(), query(), filter(), approvalId()))
  const matches = () => list().matches
  const index = createMemo(() => matches().findIndex(node => node.actorId === child()?.actorId))
  const previous = () => matches()[index() - 1]
  const next = () => matches()[index() + 1]
  const suggested = () => matches().find(node => node.actorId === approvalId()) ?? matches()[0]
  const [contributions, setContributions] = createSignal<ReadonlyMap<string, string>>()
  const branches = createMemo(() => branchSummaries(list().tree, approvalId()))
  const expansion = () => props.selection.branchExpansion ?? { defaultExpanded: true, exceptions: [] }
  const expandedIds = createMemo(() => {
    const ids = [...branches().keys()]
    if (list().narrowed) return new Set(ids.filter(id => !collapsed().has(id)))
    const { defaultExpanded, exceptions } = expansion()
    const overrides = new Set(exceptions)
    return new Set(ids.filter(id => overrides.has(id) ? !defaultExpanded : defaultExpanded))
  })
  const updateExpansion = (change: UpdateExpansion) => {
    const current = expandedIds()
    const next = change(current)
    if (next === current) return
    if (list().narrowed) {
      setCollapsed(new Set([...branches().keys()].filter(id => !next.has(id))))
      return
    }
    // Retain explicit choices even if a branch is temporarily a leaf.
    const { defaultExpanded, exceptions } = expansion()
    const overrides = new Set(exceptions)
    for (const id of branches().keys()) {
      if (next.has(id) === defaultExpanded) overrides.delete(id)
      else overrides.add(id)
    }
    props.onExpandedChange({ defaultExpanded, exceptions: [...overrides] })
  }
  const folded = () => [...branches().keys()].some(id => !expandedIds().has(id))
  const toggleAll = () => {
    const defaultExpanded = folded()
    const root = list().tree.rootActorId
    if (list().narrowed) updateExpansion(() => new Set(defaultExpanded ? branches().keys() : [root]))
    else props.onExpandedChange({ defaultExpanded, exceptions: defaultExpanded ? [] : [root] })
  }
  const branchAction = () => text(folded() ? "subagent_expand_all" : "subagent_fold_branches")
  const reset = () => { setQuery(""); setSearching(false); setFilter("all") }
  createEffect(() => props.rootId, reset)
  createEffect(() => [query(), filter()], () => { setCollapsed(new Set<string>()) })
  const readFromList = (id: string) => {
    if (id === props.rootId) {
      if (reading()) props.onShowTree()
      return
    }
    nextFocus = "messages"
    selectChild(id)
  }
  const navigate = (id: string) => {
    if (list().narrowed && !matches().some(node => node.actorId === id)) reset()
    selectChild(id)
  }
  const filters = [
    { value: "all", label: "subagent_all", icon: ListTree, tone: "text-foreground" },
    { value: "running", label: "running_1f0eb99b", icon: AudioLines, tone: "text-primary" },
    { value: "attention", label: "subagent_attention", icon: CircleAlert, tone: "text-amber-700 dark:text-amber-300" },
    { value: "completed", label: "completed_f28461bb", icon: CircleCheck, tone: "text-muted-foreground" },
  ] as const
  const hasChildren = () => (snapshot()?.nodes.length ?? 0) > 1
  const toggleSearch = () => {
    if (searching()) setQuery("")
    setSearching(!searching())
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    focusFrame = requestAnimationFrame(() => {
      focusFrame = undefined
      if (props.active) pane?.querySelector<HTMLElement>(searching()
        ? "[data-subagents-search]" : "[data-search-toggle]")?.focus()
    })
  }
  return (
    <Show when={props.rootId} fallback={
      <p class="p-4 text-sm text-muted-foreground">{text("select_a_root_session_to_load_agent_structure_abe1ec98")}</p>
    }>
      <section ref={(element) => { pane = element }} class="flex min-h-0 min-w-0 flex-1 overflow-hidden"
        data-subagents-pane="" data-reading={reading() ? "" : undefined} aria-busy={loading() ? "true" : "false"}>
        <div data-subagents-list="" class="@container">
          <div class="flex shrink-0 items-center gap-1 px-3 pt-2">
            <Show when={searching() && hasChildren()} fallback={
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <h2 class="min-w-0 text-base font-semibold leading-tight text-balance wrap-anywhere">{text("subagent_session_title")}</h2>
                <Show when={snapshot()}>{confirmed =>
                  <span class="rounded-md bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{confirmed().nodes.length - 1}</span>
                }</Show>
              </div>
            }>
              <input type="search" data-subagents-search="" value={query()} aria-label={text("search_subagents")}
                placeholder={text("search_subagents")} onInput={event => setQuery(event.currentTarget.value)}
                onKeyDown={event => {
                  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); toggleSearch() }
                }}
                class="h-8 min-w-0 flex-1 rounded-lg border bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring" />
            </Show>
            <Show when={!reading()}>{notice()}</Show>
            <Show when={branches().size > 1 && !searching()}>
              <Button size="sm" variant="ghost" data-branch-toggle="" title={branchAction()}
                class="h-8 min-w-0 max-w-[40%] px-1.5 text-xs text-muted-foreground"
                onClick={toggleAll}>
                <span class="truncate">{branchAction()}</span>
              </Button>
            </Show>
            <Show when={hasChildren()}>
              <Button size="icon" variant="ghost" class="size-8 text-muted-foreground" data-search-toggle=""
                aria-label={text(searching() ? "close_3fd47edc" : "search_subagents")}
                aria-expanded={searching() ? "true" : "false"} onClick={toggleSearch}>
                <Show when={searching()} fallback={<Search />}><X /></Show>
              </Button>
            </Show>
            <Show when={showRefresh()}>
              <Button size="icon" variant="ghost" class="size-8 text-muted-foreground" disabled={loading() || !props.active}
                onClick={() => void refresh()} aria-label={text("refresh_agent_structure_277bb85d")}><RefreshCw /></Button>
            </Show>
          </div>
          <Show when={hasChildren()}>
            <div role="group" aria-label={text("task_view_status")} class="mx-2 flex items-center justify-between gap-0.5 border-b py-2">
              <For each={filters}>{item => {
                const label = () => text(item.label) + " " + list().counts[item.value]
                return (
                  <button type="button" title={label()} aria-label={label()} data-subagents-filter={item.value}
                    aria-pressed={filter() === item.value ? "true" : "false"}
                    onClick={() => setFilter(filter() === item.value ? "all" : item.value)}
                    class={cn("flex h-7 min-w-0 items-center gap-1 rounded-lg px-1.5 text-xs tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                      item.tone, filter() === item.value && "font-semibold")}>
                    <Dynamic component={item.icon} class="size-3.5 shrink-0" aria-hidden="true" />
                    <span class="subagent-filter-label truncate">{text(item.label)}</span>
                    <span>{list().counts[item.value]}</span>
                  </button>
                )
              }}</For>
            </div>
          </Show>
          <Show when={hasChildren() && (list().counts.other > 0 || filter() === "other")}>
            <div class="mx-3 flex shrink-0 flex-wrap items-center gap-x-2 pt-2 text-xs text-muted-foreground">
              <button type="button" data-subagents-filter="other" aria-pressed={filter() === "other" ? "true" : "false"}
                class="rounded-lg bg-muted px-2 py-1 font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setFilter(filter() === "other" ? "all" : "other")}>
                {text("subagent_other_states", { count: list().counts.other })}
              </button>
              <Show when={list().unavailable}>
                <span class="min-w-0 flex-1 basis-44">{text("subagent_status_help", { count: list().unavailable })}</span>
              </Show>
            </div>
          </Show>
          <Show when={snapshot() && !list().counts.other}>
            <p data-subagents-hint={hasChildren() ? "" : undefined} class="px-4 pt-2 text-xs text-muted-foreground">
              {hasChildren() ? text("select_a_subagent_to_load_its_message_history_d73b4879") : text("no_subagents_in_session")}
            </p>
          </Show>
          <ActorTree topology={list().tree} selectedActorId={child()?.actorId ?? props.rootId}
            workbench={{ running: order.running(), approvalId: approvalId(), filtered: list().narrowed,
              branches: branches(), statusReady: statusReady(), contributions: contributions() }} unconfirmed={!motionReady()}
            fillHeight revealSelected={!reading()} externalHeading expansion={{ ids: expandedIds(), update: updateExpansion }} onSelectActor={readFromList}
            error={snapshot() ? null : state().error} onRetry={() => void refresh()} retryable={state().retryable}
            class="mx-2 flex-1" />
          <Show when={hasChildren() && !matches().length}>
            <p role="status" class="p-4 text-center text-sm text-muted-foreground">{text("no_matching_subagents")}</p>
          </Show>
          <Show when={props.active && hasChildren() && props.rootId} keyed>
            {(_id) => <TeamOverview approvalId={approvalId()} unconfirmed={!statusReady()} topology={topology()}
              onContributions={setContributions} onSelect={(id) => {
              nextFocus = "messages"
              navigate(id)
            }} />}
          </Show>
        </div>
        <div data-subagents-detail="" data-default={!reading() ? "" : undefined}>
          <Show when={reading() && child()} fallback={
            <div data-subagents-overview="" class="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6">
              <Show when={snapshot()}>
                <h2 class="text-xl font-semibold">{text("subagent_overview")}</h2>
                <p class="mt-2 text-sm text-muted-foreground">{text("subagent_count", { count: matches().length })}</p>
                <Show when={suggested()}><h3 class="mt-6 text-sm font-medium">{text("subagent_choose")}</h3></Show>
                <Show when={suggested()}>{node => (
                  <div class="mt-3 flex min-w-0 flex-wrap items-center gap-3 rounded-2xl border bg-background p-4">
                    <ActorAvatar id={node().actorId} class="size-12" />
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-xs text-muted-foreground">{parentPath(node(), topology(), text)}</p>
                      <h3 class="truncate text-base font-semibold" title={actorTitle(node(), text)}>{actorTitle(node(), text)}</h3>
                    </div>
                    <ActorStatus node={node()} pill pending={approvalId() === node().actorId} unconfirmed={!statusReady()} />
                    <div class="flex w-full items-center justify-between gap-2 border-t pt-3">
                      <span class="truncate text-xs text-muted-foreground">{actorPlacement(node(), text)}</span>
                      <Button size="sm" onClick={() => readFromList(node().actorId)}>{text("subagent_open_messages")}<ChevronRight /></Button>
                    </div>
                  </div>
                )}</Show>
              </Show>
            </div>
          }>{selected => (
            <header class="shrink-0 space-y-2 px-3 pt-2 pb-3">
              <div class="flex min-w-0 items-center gap-1 text-muted-foreground">
                <Button size="sm" variant="ghost" class="gap-0.5 text-xs"
                  aria-label={text("return_to_subagent_tree")} data-return-to-tree="" onClick={() => {
                    nextFocus = "tree"
                    props.onShowTree()
                  }}>
                  <ChevronLeft />{text("return_to_subagent_tree")}
                </Button>
                <span class="min-w-0 flex-1 truncate text-xs" title={parentPath(selected(), topology(), text)}>
                  {parentPath(selected(), topology(), text)}
                </span>
                {notice()}
                <Button size="icon" variant="ghost" class="size-8" aria-label={text("subagent_previous")}
                  disabled={!previous()} onClick={() => navigate(previous().actorId)}><ChevronLeft /></Button>
                <Button size="icon" variant="ghost" class="size-8" aria-label={text("subagent_next")}
                  disabled={!next()} onClick={() => navigate(next().actorId)}><ChevronRight /></Button>
              </div>
              <div class="flex min-w-0 items-center gap-3">
                <ActorAvatar id={selected().actorId} class="size-12" />
                <div class="min-w-0 flex-1">
                  <div class="subagent-heading flex min-w-0 items-center gap-1.5">
                    <SubagentPicker child={selected()} approvalId={approvalId()} topology={topology()} onSelect={navigate} />
                    <ActorStatus node={selected()} pending={selected().actorId === approvalId()} unconfirmed={!statusReady()} pill />
                  </div>
                  <Show when={agentDisplayName(selected().title) !== selected().title}>
                    <details data-subagent-instructions="" class="text-xs">
                      <summary class="cursor-pointer text-muted-foreground">{text("subagent_task_details")}</summary>
                      <p class="max-h-24 overflow-auto whitespace-pre-wrap wrap-anywhere">{selected().title}</p>
                    </details>
                  </Show>
                  <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Monitor class="size-3.5 shrink-0" /><span class="truncate">{actorPlacement(selected(), text)}</span>
                  </span>
                </div>
              </div>
            </header>
          )}</Show>
          <Show when={transcriptId()} keyed>{(actorId) => (
            <SubagentTranscriptPane
              sessionId={actorId}
              approval={props.approval}
              child={child()!}
              node={snapshot()?.nodes.find(item => item.actor_id === actorId)}
              expandedChildren={props.expandedChildren}
              unconfirmed={!statusReady()}
              readingAnchor={props.readingAnchors.get(actorId)}
              onReadingAnchor={(anchor) => {
                if (anchor) props.readingAnchors.set(actorId, anchor)
                else props.readingAnchors.delete(actorId)
              }}
              theme={props.theme}
              onOpenLink={props.onOpenLink}
              onPreviewImage={props.onPreviewImage}
            />
          )}</Show>
        </div>
      </section>
    </Show>
  )
}
