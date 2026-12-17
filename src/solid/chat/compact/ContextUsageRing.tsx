import { createMemo, Show } from "solid-js"
import { getPrefixCachePercentage, getPrefixCacheTotalInputTokens, getUsagePercentage, type TokenUsage } from "@shared/types/tokenBudget"
import { uiText } from "@shared/i18n/text"
import { cn } from "@/lib/utils"
import { createUiLocale } from "../../shell/uiText"

const circumference = 2 * Math.PI * 7

/** Current-session context usage and the latest completed provider cache rate. */
export function ContextUsageRing(props: { compact?: boolean; usage?: TokenUsage | null; onClick: () => void }) {
  const locale = createUiLocale()
  const text: typeof uiText = (key, values) => uiText(key, { ...values, lng: locale() })
  const display = createMemo(() => {
    const usage = props.usage
    if (!usage) return undefined
    const pressure = usage.contextPressure
    const windowTokens = pressure?.windowTokens ?? usage.maxContextTokens
    if (!windowTokens) return undefined
    const usagePercent = getUsagePercentage(usage)
    const pct = Math.round(pressure ? usagePercent : Math.min(100, usagePercent))
    const triggerPercent = pressure && pressure.triggerTokens > 0
      ? (pressure.triggerTokens / windowTokens) * 100 : undefined
    const prefixCache = usage.prefixCache
    const exactCache = prefixCache ? getPrefixCachePercentage(prefixCache) : undefined
    const cachePct = typeof exactCache === "number" ? Math.round(exactCache) : undefined
    const cacheRead = prefixCache?.cacheReadInputTokens ?? usage.cacheReadInputTokens
    const retained = prefixCache?.retainedFromPreviousRound || usage.cacheReadInputTokensRetained
    const cacheLabel = cachePct !== undefined ? `${cachePct}%` : typeof cacheRead === "number" ? "--" : null
    const format = (count: number) => count.toLocaleString(locale())
    const formatPercent = (value: number) => value.toLocaleString(locale(), { maximumFractionDigits: 1 })
    const contextTitle = pressure
      ? text("context_pressure_estimate", {
        input: format(pressure.estimatedInputTokens), window: format(windowTokens), usage: formatPercent(usagePercent),
      })
      : text("context_tokens_34cb163e", { v0: format(usage.totalTokens), v1: format(windowTokens), v2: pct })
    const triggerTitle = pressure && triggerPercent !== undefined
      ? text("context_pressure_trigger", { percent: formatPercent(triggerPercent), tokens: format(pressure.triggerTokens) })
      : null
    const cacheStatus = text(retained ? "previous_completed_round_836ba413" : "latest_completed_round_fe872c8f")
    const cacheTitle = cachePct !== undefined && prefixCache
      ? text("prefix_cache_detail", {
        pct: cachePct, read: format(prefixCache.cacheReadInputTokens),
        input: format(getPrefixCacheTotalInputTokens(prefixCache)), status: cacheStatus,
      })
      : typeof cacheRead === "number" && cacheRead > 0
        ? text("prefix_cache_read_tokens_the_backend_does_not_provide_a_6d8df76f", { v0: format(cacheRead), v1: cacheStatus })
        : null
    return {
      pct,
      fill: Math.min(100, Math.max(0, usagePercent)),
      aboveTrigger: triggerPercent === undefined ? pct > 85 : usagePercent >= triggerPercent,
      cacheLabel,
      cacheFill: typeof exactCache === "number" ? exactCache / 100 : undefined,
      title: [contextTitle, triggerTitle, cacheTitle].filter(Boolean).join(" · "),
      label: cacheLabel === null ? text("context_usage_06d7b2e3") : text("context_usage_cache_0cd3733a", { v0: cacheLabel }),
    }
  })

  return <Show when={display()}>{(entry) =>
    <button type="button" onClick={() => props.onClick()}
      class="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-muted-foreground hover:bg-accent hover:text-foreground"
      title={entry().title} aria-label={entry().label}>
      <svg width="16" height="16" viewBox="0 0 18 18" class="-rotate-90" aria-hidden="true">
        <circle cx="9" cy="9" r="7" fill="none" stroke-width="2.5" class="stroke-muted" />
        <circle cx="9" cy="9" r="7" fill="none" stroke-width="2.5" stroke-linecap="round"
          stroke-dasharray={String(circumference)} stroke-dashoffset={String(circumference * (1 - entry().fill / 100))}
          class={cn("stroke-current context-ring", entry().aboveTrigger ? "text-destructive" : entry().pct > 65 ? "text-amber-500" : "text-primary")} />
      </svg>
      <span style={{ display: props.compact ? "none" : undefined }} class="hidden text-sm tabular-nums sm:inline">{entry().pct}%</span>
      <Show when={entry().cacheLabel}>
        <span data-prefix-cache="" style={{ display: props.compact ? "none" : undefined }} class="relative hidden text-xs tabular-nums text-muted-foreground sm:inline-flex">
          Cache {entry().cacheLabel}
          <Show when={entry().cacheFill !== undefined}>
            <span aria-hidden="true" class="usage-fill absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary/50"
              style={{ "--usage-fill": String(entry().cacheFill) }} />
          </Show>
        </span>
      </Show>
    </button>
  }</Show>
}
