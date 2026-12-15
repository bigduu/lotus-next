import { createMemo, createSignal, For, Show } from "solid-js"
import type { CompactionHistory, SummaryVersionInfo } from "@services/chat/AgentService"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { summaryDiff } from "./summaryDiff"

const origins = {
  generated: "summary_origin_generated", edited: "summary_origin_edited", restored: "summary_origin_restored",
  exact: "summary_origin_exact", rebuilt: "summary_origin_rebuilt",
} as const

type Event = CompactionHistory["events"][number]
type Version = CompactionHistory["versions"][number]

export function VersionLabel(props: { info?: SummaryVersionInfo | null }) {
  const text = createUiText()
  return <Show when={props.info} fallback={<span>{text("summary_version_unknown")}</span>}>{v =>
    <span class="font-medium">v{v().number} · {v().restored_from
      ? text("summary_restored_from", { number: v().restored_from })
      : text(origins[v().origin])}</span>
  }</Show>
}

export function EarlierVersion(props: {
  item: Version; current: NonNullable<CompactionHistory["current"]>; locked: boolean; restore?: () => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const [compare, setCompare] = createSignal(false)
  const changes = createMemo(() => compare() ? summaryDiff(props.item.content, props.current.content) : null)
  const delta = () => props.current.tokens - (props.item.tokens ?? 0)
  return <div class="space-y-2 border-t py-2">
    <VersionLabel info={props.item.info} />
    <div class="text-muted-foreground">{new Date(props.item.updated_at).toLocaleString(locale())}
      <Show when={props.item.tokens !== undefined}> · {props.item.tokens} tokens</Show>
    </div>
    <Show when={changes()} fallback={<p class="max-h-36 overflow-auto whitespace-pre-wrap select-text">{props.item.content}</p>}>
      {diff => <div data-summary-diff="" class="space-y-1">
        <p>{text("summary_diff_direction")}<Show when={props.item.tokens !== undefined}> · {delta() > 0 ? "+" : ""}{delta()} tokens</Show></p>
        <Show when={diff().coarse}><p class="text-muted-foreground">{text("summary_diff_large")}</p></Show>
        <div class="max-h-52 overflow-auto whitespace-pre-wrap select-text">
          <For each={diff().blocks}>{block =>
            <div data-change={block.kind} class={block.kind === "removed" ? "bg-destructive/10 p-1" : block.kind === "added" ? "bg-primary/10 p-1" : "p-1 text-muted-foreground"}>
              <Show when={block.kind !== "same"}>
                <strong class="block">{text(block.kind === "added" ? "summary_diff_added" : "summary_diff_removed")}</strong>
              </Show>
              {block.text}
            </div>
          }</For>
        </div>
      </div>}
    </Show>
    <div class="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" aria-expanded={compare() ? "true" : "false"} onClick={() => setCompare(!compare())}>
        {text(compare() ? "summary_diff_hide" : "summary_diff_show")}
      </Button>
      <Show when={compare() && props.restore}>
        <Button size="sm" variant="outline" disabled={props.locked} onClick={() => props.restore?.()}>{text("summary_history_restore")}</Button>
      </Show>
    </div>
  </div>
}

const outcomes = {
  retained: "summary_check_retained", recovered: "summary_check_recovered", missing: "summary_check_missing",
} as const
const tones = { retained: "bg-primary", recovered: "bg-muted-foreground", missing: "bg-destructive" }
const categories = ["retained", "recovered", "missing"] as const

export function SummaryReview(props: { event: Event; disabled: boolean; reveal?: (id: string) => void }) {
  const text = createUiText()
  const locale = createUiLocale()
  const amount = (n: number) => n.toLocaleString(locale())
  const total = () => {
    const q = props.event.quality
    return q ? q.retained + q.recovered + q.missing : 0
  }
  return <div data-summary-review="" class="mb-2 space-y-3 rounded-md border p-3 tabular-nums">
    <Show when={props.event.projection} fallback={<p class="text-muted-foreground">{text("summary_projection_unknown")}</p>}>{p => {
      const saved = () => p().before - p().after
      const max = () => Math.max(1, p().before, p().after)
      return <div class="space-y-1" data-summary-projection="">
        <div class="font-medium">{text(saved() < 0 ? "summary_increase" : saved() > 0 ? "summary_savings" : "summary_unchanged", { tokens: amount(Math.abs(saved())) })}</div>
        <div class="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 text-muted-foreground">
          <For each={["before", "after"] as const}>{key => <>
            <span>{text(key === "before" ? "summary_before" : "summary_after")}</span>
            <div class="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div class={key === "before" ? "h-full bg-muted-foreground" : "h-full bg-primary"} style={{ width: (100 * p()[key] / max()) + "%" }} />
            </div>
            <span class="min-w-14 text-right">{amount(p()[key])}</span>
          </>}</For>
        </div>
      </div>
    }}</Show>
    <Show when={props.event.quality} fallback={<p class="text-muted-foreground">{text(props.event.strategy === "retrieval_window" ? "summary_check_retrieval" : "summary_check_unknown")}</p>}>
      {q => <div class="space-y-2 border-t pt-2" data-summary-quality="">
        <div class="font-medium">{text("summary_check_title", { count: q().sources })}</div>
        <Show when={total() > 0} fallback={<p>{text("summary_check_empty")}</p>}>
          <div class="flex h-2 overflow-hidden rounded-full" aria-hidden="true">
            <For each={categories}>{k => <span class={tones[k]} style={{ width: (100 * q()[k] / total()) + "%" }} />}</For>
          </div>
          <div class="flex flex-wrap justify-between gap-1">
            <For each={categories}>{k => <span class="flex items-center gap-1">
              <span class={"size-2 rounded-sm " + tones[k]} aria-hidden="true" />{text(outcomes[k])} {q()[k]}
            </span>}</For>
          </div>
        </Show>
        <p>{text("summary_check_repairs", { redirects: q().redirected, uncertain: q().ambiguous, notes: q().notes })}</p>
        <p class="text-muted-foreground">{text("summary_check_size", { count: q().generated_tokens })} · {text("summary_check_scope")}</p>
        <Show when={q().examples.length}>
          <details data-summary-examples="">
            <summary>{text("summary_check_examples", { count: q().examples.length })}</summary>
            <For each={q().examples}>{x =>
              <div class="flex flex-wrap items-center justify-between gap-1 border-t py-1">
                <span>{text(outcomes[x.outcome])} · <code class="select-text">{x.code}</code></span>
                <Show when={props.reveal}>
                  <Button size="sm" variant="ghost" disabled={props.disabled} onClick={() => props.reveal?.(x.source)}>{text("summary_history_reveal")}</Button>
                </Show>
              </div>
            }</For>
          </details>
        </Show>
      </div>}
    </Show>
  </div>
}
