import { ChevronLeft, ChevronRight, Database, RefreshCw } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { getCacheDiagnostics, type CacheCall, type CacheDiagnostics, type CacheEvent, type CacheReset, type CacheSection } from "@services/metrics/cacheDiagnostics"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { InspectorRow } from "./UsageDetails"

const events = {
  first_observation: "cache_diag_first", scope_changed: "cache_diag_route", epoch_changed: "cache_diag_epoch",
  prefix_changed: "cache_diag_changed", policy_changed: "cache_diag_policy", unexplained_read_drop: "cache_diag_drop",
  unchanged: "cache_diag_stable", missing_evidence: "cache_diag_unknown",
} as const satisfies Record<CacheEvent, string>
const sections = {
  tools: "cache_diag_tools", base: "cache_diag_base", core_directives: "cache_diag_core",
  paced_loop: "cache_diag_loop", system: "cache_diag_system", stable_message: "cache_diag_guide",
} as const satisfies Record<CacheSection, string>
const resets = {
  compression: "cache_diag_compress", rollback: "cache_diag_rollback", hard_truncation: "cache_diag_truncate",
  cache_scope_changed: "cache_diag_scope", retention_limit: "cache_diag_limit",
  explicit_history_rewrite: "cache_diag_rewrite", provider_switch: "cache_diag_route",
} as const satisfies Record<CacheReset, string>

export function CacheDiagnosticsPanel(props: { sessionId: string; running: boolean }) {
  const text = createUiText()
  const [expanded, setExpanded] = createSignal(false)
  return <details data-cache-diagnostics="" class="inspector-row" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary class="select-none text-muted-foreground"><Database aria-hidden="true" />{text("cache_diag_title")}</summary>
    <Show when={expanded() && props.sessionId} keyed>
      {id => <CacheBody sessionId={id} running={props.running} />}
    </Show>
  </details>
}

function CacheBody(props: { sessionId: string; running: boolean }) {
  const text = createUiText()
  const [data, setData] = createSignal<CacheDiagnostics | null>()
  const [failed, setFailed] = createSignal(false)
  const [revision, setRevision] = createSignal(0)
  const refresh = () => setRevision(n => n + 1)
  createEffect(() => props.running, (running, previous) => {
    if (!running && previous) refresh()
  })
  createEffect(revision, () => {
    const controller = new AbortController()
    setFailed(false)
    setData(undefined)
    void getCacheDiagnostics(props.sessionId, controller.signal).then(page => {
      if (!controller.signal.aborted) setData(page)
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  })
  const status = () => {
    const page = data()
    if (failed()) return text("cache_diag_failed")
    if (page === undefined) return text("loading_4927a53b")
    if (page === null) return text("cache_diag_unavailable")
    if (!page.enabled) return text("cache_diag_disabled")
    if (!page.calls.length) return text("cache_diag_empty")
    return ""
  }
  return <div class="cache-body text-xs">
    <div class="flex items-center justify-between gap-2">
      <p role="status" class="text-muted-foreground">{status() || text("cache_diag_recent", { total: data()?.calls.length })}</p>
      <Button size="sm" variant="ghost" disabled={!failed() && data() === undefined} onClick={refresh}
        aria-label={text(failed() ? "retry_b8784c8d" : "refresh_aee88743")}><RefreshCw class="size-3.5" aria-hidden="true" /></Button>
    </div>
    <Show when={!status() && data()} keyed>{page => <RecentCalls page={page} />}</Show>
  </div>
}

function RecentCalls(props: { page: CacheDiagnostics }) {
  const text = createUiText()
  const locale = createUiLocale()
  const format = createMemo(() => new Intl.NumberFormat(locale()))
  const percent = createMemo(() => new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 1 }))
  const clock = createMemo(() => new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }))
  // The API returns calls in completion order, oldest on the left.
  const calls = props.page.calls
  const last = calls.length - 1
  const [selected, select] = createSignal(last)
  const show = (n: number | null) => n === null ? "—" : format().format(n)
  const fraction = (c: CacheCall) => c.input && c.read !== null ? c.read / c.input : null
  const ratio = (share: number | null) => {
    if (share === null) return "—"
    if (share > 0 && share < 0.001) return "<" + percent().format(0.001)
    // Avoid rounding a nonzero read to zero or into the next color band.
    for (const boundary of [0.5, 0.8, 1]) {
      if (share < boundary && percent().format(share) === percent().format(boundary)) return "<" + percent().format(boundary)
    }
    return percent().format(share)
  }
  const band = (share: number | null) => {
    if (share === null) return "unknown"
    if (share === 0) return "zero"
    if (share < 0.5) return "low"
    return share < 0.8 ? "medium" : "high"
  }
  const reason = (c: CacheCall) => {
    if (c.status !== "success") return text(c.status === "error" ? "failed_28384d7a" : "workflow_run_status_cancelled")
    if (c.reset && Object.hasOwn(resets, c.reset)) return text(resets[c.reset])
    if (c.transition === "policy_changed" && c.effort_changed) return text("cache_diag_effort")
    return text(Object.hasOwn(events, c.transition) ? events[c.transition] : "cache_diag_unknown")
  }
  return <>
    <div class="flex items-center gap-1">
      <Button size="icon" variant="ghost" class="size-8" disabled={selected() === 0}
        aria-label={text("cache_diag_previous")} onClick={() => select(selected() - 1)}><ChevronLeft aria-hidden="true" /></Button>
      <div class="cache-calls" role="group" aria-label={text("cache_diag_share")}>
        <For each={calls}>{(item, index) => {
          const share = fraction(item)
          const label = () => `#${index() + 1} · ${clock().format(Date.parse(item.ended_at))} · ${reason(item)} · ${ratio(share)}`
          return <button type="button" class="cache-call" data-band={band(share)} title={label()} aria-label={label()}
            aria-pressed={selected() === index() ? "true" : "false"} tabindex={selected() === index() ? 0 : -1}
            onClick={() => select(index())} onKeyDown={event => {
              const target = event.key === "ArrowLeft" ? index() - 1 : event.key === "ArrowRight" ? index() + 1
                : event.key === "Home" ? 0 : event.key === "End" ? last : null
              if (target === null) return
              event.preventDefault()
              if (target < 0 || target > last) return
              select(target)
              event.currentTarget.parentElement?.querySelectorAll("button")[target]?.focus()
            }} />
        }}</For>
      </div>
      <Button size="icon" variant="ghost" class="size-8" disabled={selected() === last}
        aria-label={text("cache_diag_next")} onClick={() => select(selected() + 1)}><ChevronRight aria-hidden="true" /></Button>
    </div>
    <div class="cache-legend text-muted-foreground">
      <span data-band="zero">{ratio(0)}</span>
      <span data-band="low">&gt;{ratio(0)}</span>
      <span data-band="medium">≥{ratio(0.5)}</span>
      <span data-band="high">≥{ratio(0.8)}</span>
      <span data-band="unknown">{text("cache_diag_unknown")}</span>
    </div>
    <Show when={calls[selected()]}>{call => (
      <div class="cache-details">
        <p class="mb-1.5 flex items-baseline gap-2 font-medium tabular-nums" aria-live="polite">
          <span class="text-muted-foreground">#{selected() + 1}</span>
          <time datetime={call().ended_at}>{clock().format(Date.parse(call().ended_at))}</time>
          <span>{reason(call())}</span>
          <b class="ms-auto">{ratio(fraction(call()))}</b>
        </p>
        <Show when={call().first_changed_section}>{section => (
          <InspectorRow label={text("cache_diag_section")} value={text(Object.hasOwn(sections, section()) ? sections[section()] : "cache_diag_unknown")} />
        )}</Show>
        <Show when={call().policy_changed && call().transition !== "policy_changed"}>
          <p>{text(call().effort_changed ? "cache_diag_effort" : "cache_diag_policy")}</p>
        </Show>
        <InspectorRow label={text("cache_diag_input")} value={show(call().input)} />
        <InspectorRow label={text("cache_diag_read")} value={show(call().read)} />
        <InspectorRow label={text("cache_diag_created")} value={show(call().creation)} />
        <InspectorRow label={text("cache_diag_write")} value={show(call().write)} />
        <InspectorRow label={text("cache_diag_decrease")} value={show(call().read_drop)} />
      </div>
    )}</Show>
    <p class="leading-relaxed text-muted-foreground">{props.page.partial ? text("cache_diag_partial") + " " : ""}{text("cache_diag_note")}</p>
  </>
}
