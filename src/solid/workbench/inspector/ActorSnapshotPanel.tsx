import { createEffect, createMemo, createSignal, createUniqueId, For, Show, untrack } from "solid-js"
import { RefreshCw, Search } from "@lucide/solid"
import { actorSnapshotTree } from "@services/chat/actorSnapshot"
import type { ActorTreeData } from "@services/chat/actorTreeView"

import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { ActorSnapshotNotice } from "../subagents/ActorSnapshotNotice"
import { branchSummaries, subagentList, type SubagentFilter } from "@services/chat/subagentList"
import { ActorTree, createActorOrder } from "../subagents/ActorTree"
import { createActorSnapshot } from "../subagents/createActorSnapshot"

export function ActorSnapshotPanel(props: {
  rootId: string | null
  active: boolean
  initiallyCollapsed?: boolean
  selectedActorId: string | null
  descendantCountHint: number | null
  approvalId?: string
  onSelectActor: (actorId: string) => void
}) {
  const text = createUiText()
  const treeId = createUniqueId()
  const [collapsed, setCollapsed] = createSignal(untrack(() => props.initiallyCollapsed ?? false))
  const rootId = createMemo(() => props.rootId)
  const active = createMemo(() => props.active && !collapsed())
  const { state, refresh, showRefresh, motionReady, statusReady } = createActorSnapshot(rootId, active,
    () => props.selectedActorId, () => props.descendantCountHint)
  createEffect(() => state().error, (error) => { if (error) setCollapsed(false) })
  let previousTree: ActorTreeData | undefined
  const tree = createMemo(() => {
    const { snapshot, loading } = state()
    return snapshot ? actorSnapshotTree(snapshot, loading, previousTree) : {
      rootActorId: rootId() ?? "", byId: Object.create(null), childrenById: Object.create(null), needsSnapshot: loading,
    }
  })
  createEffect(tree, (next) => { previousTree = next })
  const [query, setQuery] = createSignal("")
  const [filter, setFilter] = createSignal<SubagentFilter>("all")
  const count = () => {
    const snapshot = state().snapshot
    return active() && snapshot ? snapshot.nodes.length - 1 : props.descendantCountHint
  }
  const approvalId = () => statusReady() ? props.approvalId : undefined
  const order = createActorOrder(tree, approvalId)
  const list = createMemo(() => subagentList(order.ordered(), query(), filter(), approvalId()))
  const branches = createMemo(() => branchSummaries(list().tree, approvalId()))
  const [folds, setFolds] = createSignal(() => {
    query()
    filter()
    return new Set<string>()
  })
  const revealed = createMemo(() => new Set([...branches().keys()].filter(id => !folds().has(id))))
  const filters = [
    ["all", "subagent_all"], ["running", "running_1f0eb99b"],
    ["attention", "subagent_attention"], ["completed", "completed_f28461bb"],
  ] as const
  createEffect(rootId, () => { setQuery(""); setFilter("all") })
  return (
    <section class="inspector-row" data-actor-snapshot-panel aria-busy={state().loading ? "true" : "false"}>
      <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <button type="button" class="inspector-label min-w-0 whitespace-nowrap text-foreground"
          aria-expanded={collapsed() ? "false" : "true"} aria-controls={treeId} title={text("actor_saved_state")}
          onClick={() => setCollapsed((value) => !value)}>
          {text("agent_structure_4cf93237")}
          <Show when={count() != null}><span class="inspector-file-count">{count()}</span></Show>
          <span class="min-w-0 flex-1 truncate text-end text-xs font-normal text-muted-foreground">
            <Show when={!collapsed()}>
              <Show when={tree().needsSnapshot} fallback={text(statusReady() ? "actor_saved_state" : "unconfirmed_c098e854")}>
                <span role="status">{text("syncing_954ec984")}</span>
              </Show>
            </Show>
          </span>
        </button>
        <Show when={!collapsed()}><div class="flex shrink-0 items-center gap-1">
          <Show when={rootId()}>
            <ActorSnapshotNotice reason={state().gapReason} actorId={state().gapActorId}
              error={state().snapshot ? state().error : null}
              onRetry={state().retryable ? () => void refresh() : undefined} />
          </Show>
          <Show when={showRefresh()}>
            <Button size="sm" variant="ghost" disabled={state().loading || !active()}
              onClick={() => void refresh()} aria-label={text("refresh_agent_structure_277bb85d")}><RefreshCw /></Button>
          </Show>
        </div></Show>
      </div>
      <div id={treeId} hidden={collapsed()}>
        <Show when={(state().snapshot?.nodes.length ?? 0) > 5 || (state().snapshot && list().narrowed)}>
          <label class="workbench-search">
            <Search aria-hidden="true" />
            <input type="search" value={query()} placeholder={text("inspector_search_actors")} aria-label={text("search_subagents")}
              onInput={event => setQuery(event.currentTarget.value)}
              onKeyDown={event => {
                if (event.key === "Escape" && query()) { event.preventDefault(); event.stopPropagation(); setQuery("") }
                if (event.key === "Enter" && !event.isComposing && list().matches.length === 1) props.onSelectActor(list().matches[0].actorId)
              }} />
          </label>
          <div class="inspector-actor-filters" role="group" aria-label={text("task_view_status")}>
            <For each={filters}>{([key, label]) => (
              <button type="button" aria-pressed={filter() === key ? "true" : "false"}
                onClick={() => setFilter(current => current === key ? "all" : key)} data-filter={key}>
                {text(label)} <span>{list().counts[key]}</span>
              </button>
            )}</For>
          </div>
          <Show when={list().narrowed && !list().matches.length && state().snapshot}>
            <p role="status" class="py-4 text-center text-xs text-muted-foreground">{text("no_matching_subagents")}</p>
          </Show>
        </Show>
        <Show when={rootId()} keyed fallback={<p class="px-3 py-4 text-sm text-muted-foreground">{text("select_a_root_session_to_load_agent_structure_abe1ec98")}</p>}>
          {(_root) => <ActorTree externalHeading topology={list().tree}
            inspector={{ running: order.running(), branches: branches(), statusReady: statusReady(), approvalId: approvalId() }}
            class={list().narrowed && !list().matches.length && state().snapshot ? "hidden" : undefined}
            expansion={list().narrowed ? {
              ids: revealed(),
              update: change => {
                const next = change(revealed())
                setFolds(new Set([...branches().keys()].filter(id => !next.has(id))))
              },
            } : undefined}
            selectedActorId={props.selectedActorId} onSelectActor={props.onSelectActor}
            unconfirmed={!motionReady()}
            error={state().snapshot ? null : state().error} onRetry={() => void refresh()} retryable={state().retryable} />}
        </Show>
      </div>
    </section>
  )
}
