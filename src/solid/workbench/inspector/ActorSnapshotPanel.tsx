import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js"
import { Network, RefreshCw } from "@lucide/solid"
import { actorSnapshotTree } from "@services/chat/actorSnapshot"
import type { ActorTreeData } from "@services/chat/actorTreeView"

import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { ActorSnapshotNotice } from "../subagents/ActorSnapshotNotice"
import { ActorTree } from "../subagents/ActorTree"
import { createActorSnapshot } from "../subagents/createActorSnapshot"

export function ActorSnapshotPanel(props: {
  rootId: string | null
  active: boolean
  initiallyCollapsed?: boolean
  selectedActorId: string | null
  descendantCountHint: number | null
  onSelectActor: (actorId: string) => void
}) {
  const text = createUiText()
  const treeId = createUniqueId()
  const [collapsed, setCollapsed] = createSignal(props.initiallyCollapsed ?? false)
  const rootId = createMemo(() => props.rootId)
  const active = createMemo(() => props.active && !collapsed())
  const { state, refresh, showRefresh, motionReady } = createActorSnapshot(rootId, active,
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
  return (
    <section class="rounded-lg border" data-actor-snapshot-panel aria-busy={state().loading ? "true" : "false"}>
      <div class="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
        <button type="button" class="inspector-label min-w-0 text-foreground"
          aria-expanded={collapsed() ? "false" : "true"} aria-controls={treeId} title={text("actor_saved_state")}
          onClick={() => setCollapsed((value) => !value)}>
          <Network aria-hidden="true" />{text("agent_structure_4cf93237")}
          <span class="ml-auto truncate text-xs font-normal text-muted-foreground">
            <Show when={!collapsed()} fallback={props.descendantCountHint}>
              <Show when={tree().needsSnapshot} fallback={text("actor_saved_state")}>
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
        <Show when={rootId()} keyed fallback={<p class="px-3 py-4 text-sm text-muted-foreground">{text("select_a_root_session_to_load_agent_structure_abe1ec98")}</p>}>
          {(_root) => <ActorTree externalHeading topology={tree()} selectedActorId={props.selectedActorId} onSelectActor={props.onSelectActor}
            unconfirmed={!motionReady()}
            error={state().snapshot ? null : state().error} onRetry={() => void refresh()} retryable={state().retryable} />}
        </Show>
      </div>
    </section>
  )
}
