import { For, Show } from "solid-js"
import { uiList } from "@shared/i18n/text"
import type { ClusterFabric } from "./createClusterFabric"
import { blockerLabels } from "./schedulingSnapshot"

export function PoolScheduling(props: { fabric: ClusterFabric }) {
  const { text, scheduling } = props.fabric
  const decision = () => scheduling()?.decision
  const mappings = () => {
    const bindings = scheduling()?.bindings
    if (!bindings) return text("pool_unknown")
    if (!bindings.size) return text("pool_unbound")
    return uiList([...bindings].map(([role, pool]) => role + " → " + pool))
  }
  return <section class="space-y-2 py-3" data-slot="pool-scheduling" aria-label={text("pool_scheduling")}>
    <h3 class="settings-subheading">{text("pool_scheduling")}</h3>
    <dl class="grid grid-cols-[min(32%,11rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm [overflow-wrap:anywhere]">
      <dt class="text-muted-foreground">{text("pool_mappings")}</dt>
      <dd>{mappings()}</dd>
      <dt class="text-muted-foreground">{text("pool_eligible")}</dt>
      <dd>
        <Show when={decision()} fallback={text("pool_unknown")}>{(entry) => <>
          <Show when={scheduling()?.bindings?.size !== 1}>{entry().role} → {entry().pool} · </Show>
          {entry().eligible}/{entry().candidates}
          <For each={entry().blockers}>{(reason) =>
            <p class="settings-help">
              {text(blockerLabels[reason])}
              <Show when={reason === "missing_tools" && entry().tools.length}>
                {" "}<code>{uiList(entry().tools)}</code>
              </Show>
            </p>
          }</For>
        </>}</Show>
      </dd>
      <dt class="text-muted-foreground">{text("pool_delivery")}</dt>
      <dd>
        <Show when={decision()} fallback={text("pool_unknown")}>{(entry) =>
          <Show when={entry().dispatched} fallback={text("pool_unconfirmed")}>
            {text("pool_dispatched")}<Show when={entry().worker}>{(name) => <> · {name()}</>}</Show>
          </Show>
        }</Show>
      </dd>
    </dl>
    <p class="settings-help">{text("pool_freshness")}</p>
  </section>
}
