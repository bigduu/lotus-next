import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import type { ThresholdGroup, ThresholdSweep } from "@services/metrics"
import { cn } from "@/lib/utils"
import { createUiText } from "../../shell/uiText"
import { Badge } from "../../ui/badge"
import { Skeleton } from "../../ui/skeleton"
import type { SweepState } from "./createThresholdSweep"
import { createMetricFormatters } from "./format"

const sameRatio = (a: number, b: number) => Math.abs(a - b) < 1e-6
const groupKey = (g: ThresholdGroup) => JSON.stringify([g.provider, g.model, g.windowTokens])

function reasonKey(reason: string) {
  switch (reason) {
    case "observed truncation or budget overflow": return "sweep_overflow"
    case "current trigger is below the measured reset prompt": return "sweep_current_low"
    case "no candidate exceeds the measured reset prompt": return "sweep_all_low"
    case "no candidate exceeds the configured target ratio": return "sweep_target"
    case "requires ten rounds, three measured compactions and positive prompt growth": return "sweep_minimum"
    default: return "sweep_no_estimate"
  }
}

function CandidateTable(props: { group: ThresholdGroup; verdict: Extract<ThresholdGroup["recommendation"], { kind: "band" }> }) {
  const uiText = createUiText()
  const { compact, exact, percent } = createMetricFormatters()
  const ratio = (value: number) => percent(value * 100)
  const signed = (value: number) => (value < 0 ? "−" : value > 0 ? "+" : "") + percent(Math.abs(value))
  const verdict = createMemo(() => {
    const { band, savingVsCurrentPercent: saving } = props.verdict
    const bounds = [band.fromRatio, band.toRatio]
    const tokens = bounds.map((r) => props.group.candidates.find((c) => sameRatio(c.triggerRatio, r))?.triggerTokens)
    const span = sameRatio(band.fromRatio, band.toRatio) ? ratio(band.fromRatio) : bounds.map(ratio).join("–")
    const range = tokens[0] != null && tokens[1] != null
      ? span + " (" + (tokens[0] === tokens[1] ? compact(tokens[0]) : tokens.map(compact).join("–")) + ")"
      : span
    const current = props.group.currentTriggerRatio
    const within = (current > band.fromRatio || sameRatio(current, band.fromRatio))
      && (current < band.toRatio || sameRatio(current, band.toRatio))
    const values = { v0: ratio(current), v1: range, v2: percent(Math.max(0, saving)) }
    if (saving <= 0) return uiText("sweep_optimal", values)
    return uiText(within ? "sweep_within" : "sweep_saving", values)
  })
  return (
    <>
      <p class="rounded-md bg-muted/60 px-3 py-2 text-sm font-medium tabular-nums">{verdict()}</p>
      <div class="max-h-72 overflow-auto rounded-md border">
        <table class="w-full text-right text-xs tabular-nums">
          <caption class="sr-only">{uiText("sweep_caption")}</caption>
          <thead class="sticky top-0 z-10 bg-background text-muted-foreground">
            <tr class="[&>th]:px-2 [&>th]:py-1.5 [&>th]:font-medium">
              <th scope="col" class="text-left">{uiText("sweep_ratio")}</th>
              <th scope="col">{uiText("sweep_trigger")}</th>
              <th scope="col">{uiText("sweep_compactions")}</th>
              <th scope="col">{uiText("sweep_delta")}</th>
            </tr>
          </thead>
          <tbody>
            <For each={props.group.candidates}>{(row) => {
              const current = () => sameRatio(row.triggerRatio, props.group.currentTriggerRatio)
              const best = () => sameRatio(row.triggerRatio, props.verdict.bestRatio)
              return (
                <tr class={cn("border-t [&>td]:px-2 [&>td]:py-1.5", best() && "bg-primary/5", current() && "font-medium")}>
                  <th scope="row" class="px-2 py-1.5 text-left font-medium">
                    <div class="flex flex-wrap items-center gap-1.5">
                      {ratio(row.triggerRatio)}
                      <Show when={current()}><Badge variant="outline"><span aria-hidden="true">●</span> {uiText("sweep_current")}</Badge></Show>
                      <Show when={best()}><Badge variant="success"><span aria-hidden="true">★</span> {uiText("sweep_best")}</Badge></Show>
                    </div>
                  </th>
                  <td title={exact(row.triggerTokens)}>{compact(row.triggerTokens)}</td>
                  <td>{exact(row.expectedCompactions)}</td>
                  <td>{signed(row.deltaVsCurrentPercent)}</td>
                </tr>
              )
            }}</For>
          </tbody>
        </table>
      </div>
    </>
  )
}

function SweepReport(props: { report: ThresholdSweep }) {
  const uiText = createUiText()
  const { exact, compact, dateTime } = createMetricFormatters()
  const [selection, setSelection] = createSignal("")
  const groups = createMemo(() => [...props.report.groups].sort((a, b) => b.rounds - a.rounds))
  const active = () => groups().find((g) => groupKey(g) === selection()) ?? groups()[0]
  const label = (g: ThresholdGroup) => [g.provider, g.model, compact(g.windowTokens)].join(" · ")
  const excluded = () => props.report.excluded
  const assumptions = () => props.report.assumptions

  return (
    <>
      <Show when={active()} fallback={<p class="text-muted-foreground">{uiText("sweep_empty")}</p>}>{(group) => {
        const rec = () => group().recommendation
        return (
          <>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="text-muted-foreground">
                {uiText("sweep_sample", { v0: exact(group().rounds), v1: exact(group().epochs) })}
                <Show when={group().observedTriggerTokens != null}>
                  {" · "}{uiText("sweep_peak", { v0: compact(group().observedTriggerTokens) })}
                </Show>
              </div>
              <Show when={groups().length > 1} fallback={<span class="break-all">{label(group())}</span>}>
                <select class="h-7 min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-xs"
                  aria-label={uiText("sweep_group")} value={groupKey(group())}
                  onChange={(event) => setSelection(event.currentTarget.value)}>
                  <For each={groups()}>{(g) => <option value={groupKey(g)}>{label(g)}</option>}</For>
                </select>
              </Show>
            </div>
            <Show when={rec()} keyed>{(verdict) => verdict.kind === "band"
              ? <CandidateTable group={group()} verdict={verdict} />
              : <div class="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{uiText("sweep_insufficient")}</Badge>
                  <span>{uiText(reasonKey(verdict.reason))}</span>
                </div>
            }</Show>
          </>
        )
      }}</Show>
      <div class="space-y-1 leading-relaxed text-muted-foreground">
        <Show when={groups().length > 0}>
          <p>{uiText("sweep_assumptions", {
            v0: exact(assumptions().cacheReadMultiplier), v1: exact(assumptions().cacheWriteMultiplier),
            v2: exact(assumptions().outputMultiplier),
          })}</p>
        </Show>
        <Show when={excluded().callsWithoutEpoch || excluded().rowsWithoutWindow}>
          <p>{uiText("sweep_excluded", { v0: exact(excluded().callsWithoutEpoch), v1: exact(excluded().rowsWithoutWindow) })}</p>
        </Show>
        <Show when={excluded().rowsWithoutPrompt || excluded().incompleteIdentity || excluded().retrievalWindowCalls}>
          <p>{uiText("sweep_other_exclusions", {
            v0: exact(excluded().rowsWithoutPrompt), v1: exact(excluded().incompleteIdentity), v2: exact(excluded().retrievalWindowCalls),
          })}</p>
        </Show>
        <Show when={props.report.localUsageLoggingEnabled === false}><p>{uiText("sweep_logging_off")}</p></Show>
        <div class="flex flex-wrap items-center gap-2">
          <time datetime={props.report.scannedAt}>{uiText("sweep_scanned", { v0: dateTime(props.report.scannedAt) })}</time>
          <Show when={props.report.stale}><Badge variant="outline">{uiText("sweep_stale")}</Badge></Show>
        </div>
      </div>
    </>
  )
}

export function ThresholdSweepCard(props: { state: SweepState }) {
  const uiText = createUiText()
  const ready = () => props.state.status === "ready" ? props.state : undefined
  return (
    <section class={cn("min-w-0 space-y-2 rounded-lg border p-3 text-xs", ready()?.refreshing && "opacity-60")}
      aria-label={uiText("sweep_title")} aria-busy={props.state.status === "loading" || ready()?.refreshing ? "true" : "false"}>
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="font-medium text-muted-foreground">{uiText("sweep_title")}</h3>
        <Badge variant="outline">{uiText("sweep_read_only")}</Badge>
      </div>
      <Switch fallback={<p class="text-muted-foreground">{uiText("metrics_data_unavailable")}</p>}>
        <Match when={props.state.status === "loading"}>
          <Skeleton class="h-5 w-1/2" /><Skeleton class="h-9" />
        </Match>
        <Match when={props.state.status === "unsupported"}>
          <p class="text-muted-foreground">{uiText("sweep_unavailable")}</p>
        </Match>
        <Match when={ready()}>{(value) => <SweepReport report={value().report} />}</Match>
      </Switch>
      <p class="text-muted-foreground">{uiText("sweep_no_changes")}</p>
    </section>
  )
}
