import { Gauge } from "@lucide/solid"
import { createEffect, createMemo, Show } from "solid-js"
import { formatTokenCount, getUsagePercentage, getPrefixCachePercentage, getPrefixCacheTotalInputTokens, type TokenUsage } from "@shared/types/tokenBudget"

import { createUiLocale, createUiText } from "../../shell/uiText"

export function InspectorRow(props: { label: string; value: string }) {
  return <div class="flex items-center justify-between gap-3 py-0.5 text-sm">
    <span class="text-muted-foreground">{props.label}</span>
    <span class="text-right font-medium tabular-nums [overflow-wrap:anywhere]">{props.value}</span>
  </div>
}

const tokenValue = (count: number) => `${formatTokenCount(count)} tokens`
const percentage = (count: number) => `${count.toFixed(1).replace(/\.0$/, "")}%`

export function PrefixCacheDetails(props: { usage?: TokenUsage }) {
  const text = createUiText()
  const source = createMemo(() => {
    const cache = props.usage?.prefixCache
    const rate = cache ? getPrefixCachePercentage(cache) : undefined
    return {
      exact: cache && typeof rate === "number" ? { cache, percentage: percentage(rate) } : null,
      read: cache?.cacheReadInputTokens ?? props.usage?.cacheReadInputTokens,
      retained: Boolean(cache?.retainedFromPreviousRound || props.usage?.cacheReadInputTokensRetained),
    }
  })
  return <div data-prefix-cache-details>
    <div class="mb-1 text-xs text-muted-foreground">Prefix Cache</div>
    <Show when={source().exact} fallback={
      <Show when={(source().read ?? 0) > 0} fallback={<>
        <InspectorRow label={text("hit_rate_da9e37af")} value={text("no_data_yet_497c8569")} />
        <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{text("shown_after_a_model_call_reports_provider_usage_709de1e3")}</p>
      </>}>
        <InspectorRow label={text("cache_reads_1ded6559")} value={tokenValue(source().read!)} />
        <InspectorRow label={text("provider_input_cbf1d1f1")} value={text("waiting_for_complete_data_a333ea86")} />
        <InspectorRow label={text("hit_rate_da9e37af")} value={text("waiting_for_exact_data_42730723")} />
        <InspectorRow label={text("data_status_bbd51f73")} value={text(source().retained ? "previous_valid_value_84e70723" : "latest_compatible_data_a6b924c0")} />
        <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{text("hit_rate_requires_provider_input_from_the_same_round_th_3f9518c8")}</p>
      </Show>
    }>{(exact) => <>
      <InspectorRow label={text("hit_rate_da9e37af")} value={exact().percentage} />
      <InspectorRow label={text("cache_reads_1ded6559")} value={tokenValue(exact().cache.cacheReadInputTokens)} />
      <InspectorRow label={text("new_input_56164cf0")} value={tokenValue(exact().cache.inputTokens)} />
      <InspectorRow label={text("cache_creation_92797c69")} value={tokenValue(exact().cache.cacheCreationInputTokens)} />
      <InspectorRow label={text("provider_input_cbf1d1f1")} value={tokenValue(getPrefixCacheTotalInputTokens(exact().cache))} />
      <InspectorRow label={text("data_status_bbd51f73")} value={text(source().retained ? "previous_completed_round_836ba413" : "latest_completed_round_fe872c8f")} />
      <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{text("hit_rate_cache_reads_new_input_cache_creation_cache_rea_ae5ec6f5")}</p>
    </>}</Show>
  </div>
}

export function ContextUsageDetails(props: { usage: TokenUsage; request?: object }) {
  let host!: HTMLDetailsElement
  createEffect(() => props.request, request => {
    if (!request) return
    const frame = requestAnimationFrame(() => {
      host.open = true
      host.querySelector("summary")?.focus({ preventScroll: true })
      host.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  })
  const text = createUiText()
  const locale = createUiLocale()
  const display = createMemo(() => {
    const usage = props.usage
    const pressure = usage.contextPressure
    // A legacy budget is not a model window. Keep the detailed estimates even
    // when we cannot display a meaningful occupancy.
    const limit = pressure?.windowTokens ?? usage.maxContextTokens
    const used = pressure?.estimatedInputTokens ?? usage.totalTokens
    const percent = getUsagePercentage(usage)
    if (!limit || !Number.isFinite(limit) || limit <= 0 || !Number.isFinite(used) || used < 0 ||
        !Number.isFinite(percent) || percent < 0) return undefined
    const format = (value: number) => value.toLocaleString(locale(), { maximumFractionDigits: 1 })
    const trigger = pressure && pressure.triggerTokens > 0 ? pressure.triggerTokens / limit * 100 : undefined
    return {
      label: text("usage_estimate", { percent: format(percent) + "%" }),
      fill: Math.min(100, percent) / 100,
      warning: percent >= (trigger ?? 100),
      hint: trigger !== undefined ? text("usage_auto_summary", { percent: format(trigger) }) : undefined,
      trigger: trigger !== undefined && pressure ? text("context_pressure_trigger", {
        percent: format(trigger), tokens: formatTokenCount(pressure.triggerTokens),
      }) : undefined,
      estimate: pressure ? text("context_pressure_estimate", {
        input: formatTokenCount(used), window: formatTokenCount(limit), usage: format(percent),
      }) : undefined,
    }
  })
  return <details ref={element => { host = element }} class="inspector-row" data-context-usage-details>
    <summary>
      <Gauge aria-hidden="true" />
      <span class="min-w-0 flex-1">{text("usage_window")}</span>
      <span class="text-right text-xs font-normal tabular-nums text-muted-foreground">{display()?.label ?? text("usage_no_window")}</span>
      <Show when={display()}>{(meter) =>
        <span class="context-meter" aria-hidden="true">
          <span class={meter().warning ? "usage-fill bg-amber-500" : "usage-fill bg-primary"} style={{ "--usage-fill": String(meter().fill) }} />
        </span>
      }</Show>
    </summary>
    <div class="space-y-2 pb-3">
      <p class="text-xs text-muted-foreground">{text("usage_window_hint")}</p>
      <Show when={display()?.hint}>{hint => <p class="text-xs">{hint()}</p>}</Show>
      <details class="usage-exact">
        <summary>{text("usage_breakdown_38f4c70c")}</summary>
        <Show when={display()?.estimate}>{(estimate) => <p class="text-xs">{estimate()}</p>}</Show>
        <Show when={display()?.trigger}>{(trigger) => <p class="text-xs">{trigger()}</p>}</Show>
        <div>
          <div class="mb-1 text-xs text-muted-foreground">{text("context_estimate_11f23d14")}</div>
          <InspectorRow label={text("estimated_total_58f48562")} value={tokenValue(props.usage.totalTokens)} />
          <InspectorRow label={text("system_prompt_0894b78b")} value={tokenValue(props.usage.systemTokens)} />
          <InspectorRow label={text("session_window_7b78e572")} value={tokenValue(props.usage.windowTokens)} />
          <Show when={props.usage.summaryTokens > 0}><InspectorRow label={text("summary_21c04b2e")} value={tokenValue(props.usage.summaryTokens)} /></Show>
          <Show when={(props.usage.thinkingTokens ?? 0) > 0}><InspectorRow label={text("reasoning_132411ba")} value={tokenValue(props.usage.thinkingTokens!)} /></Show>
          <Show when={props.usage.maxContextTokens}>{(limit) => <>
            <InspectorRow label={text("context_window_bb074b86")} value={tokenValue(limit())} />
          </>}</Show>
        </div>
      </details>
    </div>
  </details>
}
