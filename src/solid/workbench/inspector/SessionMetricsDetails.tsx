import { ChartColumn } from "@lucide/solid"
import { createMemo, createSignal, Show } from "solid-js"
import type { InspectorMetrics } from "./inspectorMetrics"
import { formatDuration } from "@/lib/settings/metricsFormat"

import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { InspectorRow } from "./UsageDetails"

export function SessionMetricsDetails(props: { metrics: InspectorMetrics }) {
  const text = createUiText()
  const [expanded, setExpanded] = createSignal(false)
  return (
    <details class="inspector-row" onToggle={(event) => setExpanded(event.currentTarget.open)} data-session-metrics="">
      <summary class="cursor-pointer select-none text-xs font-medium text-muted-foreground"><ChartColumn class="size-4" aria-hidden="true" />{text("session_metrics_cumulative")}</summary>
      <Show when={expanded()}><SessionMetricsBody metrics={props.metrics} /></Show>
    </details>
  )
}

function SessionMetricsBody(props: { metrics: InspectorMetrics }) {
  const text = createUiText()
  const locale = createUiLocale()
  const format = createMemo(() => new Intl.NumberFormat(locale()))
  const { detail, active: duration, failed, refresh } = props.metrics
  const compact = createMemo(() => new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }))
  const tokens = createMemo(() => {
    const counts = detail()?.session.total_token_usage
    if (!counts) return null
    const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = counts
    if (![input, output, total].every((count) => Number.isSafeInteger(count) && count >= 0)) return null
    const show = (count: number) => count >= 10_000 ? compact().format(count) : format().format(count)
    return {
      input: show(input), output: show(output), total: show(total),
      share: total > 0 && input + output === total ? input / total : undefined,
    }
  })
  const percent = createMemo(() => new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 }))
  const emptyPollRate = createMemo(() => {
    const usage = detail()?.command_poll_usage
    if (!usage) return
    const { polls, empty_running_polls: empty, empty_poll_ratio: ratio } = usage
    if (!Number.isSafeInteger(polls) || polls <= 0 || !Number.isSafeInteger(empty) || empty < 0 || empty > polls
      || !Number.isFinite(ratio) || ratio < 0 || ratio > 1 || Math.abs(ratio - empty / polls) > Number.EPSILON) return
    return `${percent().format(ratio)} (${format().format(empty)} / ${format().format(polls)})`
  })
  const cacheRate = createMemo(() => {
    const usage = detail()?.prefix_cache_usage
    if (!usage || !Number.isFinite(usage.input_tokens) || !Number.isFinite(usage.cache_read_input_tokens)
      || usage.input_tokens <= 0 || usage.cache_read_input_tokens < 0
      || usage.cache_read_input_tokens > usage.input_tokens
      || !Number.isSafeInteger(usage.measured_calls) || usage.measured_calls <= 0) return null
    return percent().format(usage.cache_read_input_tokens / usage.input_tokens)
  })

  return (
    <div class="pb-3">
      <Show when={!failed()} fallback={
        <div class="flex items-center justify-between gap-2">
          <p role="status" class="text-xs text-muted-foreground">{text("session_metrics_load_failed")}</p>
          <Button variant="outline" size="sm" onClick={refresh}>{text("retry_b8784c8d")}</Button>
        </div>
      }>
        <Show when={detail()?.session} fallback={
          <p role="status" class="text-xs text-muted-foreground">
            {text(detail() === null ? "session_metrics_empty" : "loading_4927a53b")}
          </p>
        }>{(session) => (
          <>
            <Show when={tokens()}>{(counts) =>
              <div class="usage-summary tabular-nums">
                <div class="flex flex-wrap items-baseline gap-2">
                  <strong class="text-xl font-semibold tracking-tight">{counts().total}</strong>
                  <span class="text-xs font-medium text-muted-foreground">{text("total_tokens_660bf040")}</span>
                </div>
                <Show when={counts().share !== undefined}>
                  <div class="usage-split" aria-hidden="true"><span class="usage-fill" style={{ "--usage-fill": String(counts().share) }} /></div>
                </Show>
                <div class="flex flex-wrap justify-between gap-1 text-xs">
                  <span>{text("usage_input")} <b class="font-medium">{counts().input}</b></span>
                  <span>{text("usage_output")} <b class="font-medium">{counts().output}</b></span>
                </div>
              </div>
            }</Show>
            <details class="usage-exact">
              <summary class="cursor-pointer py-2 text-xs text-muted-foreground">{text("usage_exact")}</summary>
              <InspectorRow label={text("total_tokens_660bf040")} value={format().format(session().total_token_usage.total_tokens)} />
              <InspectorRow label={text("session_metrics_input_tokens")} value={format().format(session().total_token_usage.prompt_tokens)} />
              <InspectorRow label={text("session_metrics_output_tokens")} value={format().format(session().total_token_usage.completion_tokens)} />
              <InspectorRow label={text("session_metrics_cache_hit_rate")} value={cacheRate() ?? text("no_data_yet_497c8569")} />
              <Show when={emptyPollRate()}>{(rate) => (
                <InspectorRow label={text("session_metrics_empty_poll_rate")} value={rate()} />
              )}</Show>
              <Show when={duration()}>{(milliseconds) => (
                <InspectorRow label={text("session_metrics_execution_time")} value={formatDuration(milliseconds())} />
              )}</Show>
              <InspectorRow label={text("session_metrics_rounds")} value={format().format(session().total_rounds)} />
              <InspectorRow label={text("tool_calls_a8ca3c13")} value={format().format(session().tool_call_count)} />
              <p class="mt-2 text-xs text-muted-foreground">
                {text("usage_retained_hint")}
                <Show when={cacheRate()}>{" "}{text("session_metrics_cache_scope")}</Show>
                <Show when={emptyPollRate()}>{" "}{text("session_metrics_empty_poll_scope")}</Show>
              </p>
            </details>
          </>
        )}</Show>
      </Show>
    </div>
  )
}
