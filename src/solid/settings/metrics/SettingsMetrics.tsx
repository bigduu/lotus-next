import { Info } from "@lucide/solid"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import type { JSX } from "@solidjs/web"
import { inclusiveDayCount } from "@/lib/settings/metricsFormat"
import { createUiText } from "../../shell/uiText"
import { Skeleton } from "../../ui/skeleton"
import { createMetricsDashboard, type MetricsSectionStatus } from "./createMetricsDashboard"
import { ForwardEndpointsList } from "./ForwardEndpointsList"
import { createMetricFormatters } from "./format"
import { MetricDialog } from "./MetricDialog"
import { MetricOverview } from "./MetricOverview"
import { MemoryTrend } from "./MetricTimeline"
import { lastDays, MetricToolbar, type Period } from "./MetricToolbar"
import { ModelDistribution } from "./ModelDistribution"
import { RecentRecords } from "./RecentRecords"
import { SuccessDetails } from "./SuccessDetails"
import { SyncMismatchBreakdown } from "./SyncMismatchBreakdown"
import { ThresholdSweepCard } from "./ThresholdSweepCard"
import { CallsByModel, ToolTotals, UsageBreakdown } from "./UsageBreakdown"
import { UsageTrend } from "./UsageTrend"
import "./metrics.css"

const sections = ["overview_a33db573", "metrics_tools", "metrics_forward_requests", "metrics_memory"] as const
type Section = typeof sections[number]
type Selection = { day: string | null; model: string | null; kind: "sessions" | "forward" }
const initialSelection: Selection = { day: null, model: null, kind: "sessions" }

function MetricPanel(props: {
  title: string
  status: MetricsSectionStatus
  children: JSX.Element
  heading?: boolean
  class?: string
}) {
  const t = createUiText()
  return (
    <section aria-label={props.title} class={props.class ?? "mx-card"}>
      <Show when={props.heading}><h3 class="mx-heading mb-3">{props.title}</h3></Show>
      <Show when={props.status === "stale"}>
        <p class="mb-2 text-xs text-muted-foreground" role="status">{t("metrics_showing_previous_data")}</p>
      </Show>
      <Switch fallback={props.children}>
        <Match when={props.status === "loading"}><Skeleton class="h-28 rounded-xl" /></Match>
        <Match when={props.status === "unavailable"}><p class="mx-caption">{t("metrics_data_unavailable")}</p></Match>
      </Switch>
    </section>
  )
}

export function SettingsMetrics() {
  const t = createUiText()
  const { compact, exact } = createMetricFormatters()
  const [range, setRange] = createSignal(lastDays(7))
  const [section, setSection] = createSignal<Section>("overview_a33db573")
  const [metric, setMetric] = createSignal<"tokens" | "requests">("tokens")
  const [selection, setSelection] = createSignal<Selection>(initialSelection)
  const [dialog, setDialog] = createSignal<"guide" | "issues" | null>(null)
  const days = createMemo(() => inclusiveDayCount(range().start, range().end))
  const filters = createMemo(() => ({ startDate: range().start, endDate: range().end, days: Math.min(days(), 365) }))
  const dashboard = createMetricsDashboard(filters, selection)
  const { data, sweep, errors, sectionStatus, sourceRange, scopedData, scopedStatus, refreshing, lastUpdated, refresh } = dashboard
  const period = (section: "summary" | "models") => {
    const { startDate, endDate } = sourceRange(section)
    return startDate === endDate ? startDate : startDate + " – " + endDate
  }
  const summaryDays = createMemo(() => {
    const { startDate, endDate } = sourceRange("summary")
    return inclusiveDayCount(startDate, endDate)
  })
  const forwards = () => section() === "metrics_forward_requests"
  const overview = () => section() === "overview_a33db573"
  const kind = () => forwards() ? "forward" : selection().kind
  const clearDay = () => setSelection((prev) => ({ ...prev, day: null }))
  const clearModel = () => setSelection((prev) => ({ ...prev, model: null }))
  const recentStatus = (key: "sessions" | "forwardRequests") =>
    sourceRange(key) === sourceRange("summary") ? sectionStatus(key) : "unavailable"
  const close = () => setDialog(null)
  let trend: HTMLDivElement | undefined
  let records: HTMLDivElement | undefined

  function selectPeriod(value: Period) {
    setSelection(initialSelection)
    setRange(value)
  }
  function selectSection(next: Section) {
    if (section() === next) return
    setSelection(initialSelection)
    setSection(next)
  }
  function selectDay(day: string) {
    if (day < range().start || day > range().end) return
    setSelection((prev) => ({ ...prev, day: prev.day === day ? null : day }))
    requestAnimationFrame(() => records?.scrollIntoView({ block: "nearest" }))
  }
  function selectModel(model: string) {
    setSelection((prev) => ({ ...prev, kind: "sessions", model }))
    requestAnimationFrame(() => records?.scrollIntoView({ block: "start" }))
  }

  return (
    <div class="lnx-metrics">
      <MetricToolbar period={range()} onPeriod={selectPeriod} refreshing={refreshing()} lastUpdated={lastUpdated()}
        onRefresh={() => void refresh()} />
      <div class="mx-content">
        <nav class="mx-tabs" aria-label={t("metrics_b87e67c7")}>
          <For each={sections}>{(key) => (
            <button type="button" aria-current={section() === key ? "page" : undefined}
              onClick={() => selectSection(key)}>{t(key)}</button>
          )}</For>
          <button type="button" class="mx-guide" aria-label={t("metrics_guide")} title={t("metrics_guide")}
            aria-haspopup="dialog" onClick={() => setDialog("guide")}><Info size={15} /><span>{t("metrics_guide")}</span></button>
        </nav>
        <Show when={errors().length}>
          <div role="alert" class="mb-4 space-y-1 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-xs text-destructive">
            <For each={errors()}>{(error) => (
              <div>{t("could_not_load_ca2335da")} {t(error.label)}: {error.message}</div>
            )}</For>
            <button type="button" class="underline underline-offset-2" onClick={() => void refresh()}>
              {t("retry_b8784c8d")}
            </button>
          </div>
        </Show>
        <div aria-busy={refreshing() ? "true" : "false"} class="mx-body">
          <Show when={overview()}>
            <MetricPanel title={t("overview_a33db573")} status={sectionStatus("summary")} class="mx-overview">
              <Show when={data().summary}>{(summary) => (
                <MetricOverview summary={summary()} days={summaryDays()} onIssues={() => setDialog("issues")}
                  onTools={() => selectSection("metrics_tools")}
                  onMetric={(next) => { setMetric(next); trend?.scrollIntoView({ block: "nearest" }) }} />
              )}</Show>
            </MetricPanel>
            <Show when={days() > 365}><p class="mx-caption">{t("metrics_timeline_limit")}</p></Show>
            <div class="mx-analytics" ref={(el) => { trend = el }}>
              <MetricPanel title={t("metrics_daily")} status={sectionStatus("timeline")}>
                <UsageTrend points={data().timeline} metric={metric()} onMetric={setMetric} day={selection().day} onDay={selectDay} />
              </MetricPanel>
              <MetricPanel title={t("model_distribution_by_tokens_f7a6674f")} class="mx-card mx-models" status={scopedStatus("models")}>
                <ModelDistribution models={scopedData().models} period={period("models")} day={selection().day} onSessions={selectModel} />
              </MetricPanel>
            </div>
          </Show>
          <Show when={section() === "metrics_tools"}>
            <section class="mx-body" aria-label={t("usage_breakdown_38f4c70c")}>
              <div class="mx-split">
                <MetricPanel title={t("tool_calls_a8ca3c13")} status={sectionStatus("usage")} heading>
                  <Show when={data().usage}>{(usage) => <ToolTotals usage={usage()} />}</Show>
                </MetricPanel>
                <MetricPanel title={t("metrics_calls_by_model")} status={sectionStatus("models")} heading>
                  <CallsByModel models={data().models} />
                </MetricPanel>
              </div>
              <MetricPanel title={t("metrics_tool_detail")} status={sectionStatus("usage")} heading>
                <Show when={data().usage}>{(usage) => <UsageBreakdown usage={usage()} />}</Show>
              </MetricPanel>
            </section>
          </Show>
          <Show when={forwards()}>
            <MetricPanel title={t("forward_endpoint_distribution_by_requests_afb001e2")} status={sectionStatus("forwardEndpoints")}>
              <ForwardEndpointsList entries={data().forwardEndpoints} />
            </MetricPanel>
          </Show>
          <Show when={section() === "metrics_memory"}>
            <MetricPanel title={t("metrics_memory")} status={sectionStatus("summary")}>
              <Show when={data().summary}>{(summary) => (
                <dl class="mx-counts">
                  <div><dt>{t("metrics_current_memories")}</dt><dd>{exact(summary().memory.total_memories)}</dd>
                    <small>{t("pending_cleanup_7af3da03", { v0: exact(summary().memory.stale_candidate_count) })}</small></div>
                  <div><dt>{t("tokens_saved_by_compression_78843369")}</dt><dd>{compact(summary().chat.total_tokens_saved)}</dd>
                    <small>{t("compression_events_400e2333", { v0: exact(summary().chat.total_compression_events) })}</small>
                    <Show when={summary().chat.total_compression_events}>{(count) => (
                      <small class="block">{t("metrics_avg_saved", {
                        v0: exact(Math.round((summary().chat.total_tokens_saved ?? 0) / count())),
                      })}</small>
                    )}</Show>
                  </div>
                </dl>
              )}</Show>
            </MetricPanel>
            <MetricPanel title={t("metrics_memory_trend")} status={sectionStatus("memoryTimeline")} heading>
              <Show when={days() > 365}><p class="mx-caption">{t("metrics_timeline_limit")}</p></Show>
              <MemoryTrend points={data().memoryTimeline} />
            </MetricPanel>
            <MetricPanel title={t("sync_mismatch_distribution_by_reason_4fc1c9b5")} status={sectionStatus("summary")} heading>
              <SyncMismatchBreakdown breakdown={data().summary?.chat.sync_mismatch_breakdown} />
            </MetricPanel>
            <div class="mx-card"><ThresholdSweepCard state={sweep()} /></div>
          </Show>
          <Show when={overview() || forwards()}>
            <div class="mx-record-area" ref={(el) => { records = el }}>
              <RecentRecords sessions={scopedData().sessions} requests={scopedData().forwardRequests}
                kind={kind()} forwardOnly={forwards()} day={selection().day} model={selection().model}
                status={scopedStatus(kind() === "forward" ? "forwardRequests" : "sessions")}
                onKind={(next) => setSelection((prev) => prev.kind === next ? prev : { ...prev, kind: next, model: null })}
                clearDay={clearDay} clearModel={clearModel}
                resetKey={JSON.stringify([range(), section(), selection()])} />
            </div>
          </Show>
        </div>
      </div>
      <Show when={dialog() === "guide"}>
        <MetricDialog title={t("metrics_guide")} onClose={close}>
          <For each={["metrics_scope_tokens", "metrics_scope_rate", "metrics_recent_scope", "refreshes_every_30_seconds_while_visible_e02cda1f"] as const}>
            {(key) => <p class="text-sm leading-relaxed text-muted-foreground">{t(key)}</p>}
          </For>
        </MetricDialog>
      </Show>
      <Show when={dialog() === "issues" && data().summary}>{(summary) => (
        <SuccessDetails period={period("summary")} summary={summary()} sessions={data().sessions} requests={data().forwardRequests}
          sessionStatus={recentStatus("sessions")} forwardStatus={recentStatus("forwardRequests")} close={close} />
      )}</Show>
    </div>
  )
}
