import { computed, effect, Scroll, signal, Text, View, windowSize } from "nsh"
import { Button, Modal } from "../lotus-kit"
import type { SessionMetrics, ForwardRequestMetrics } from "../../src/services/metrics/types"
import { isIssue, type MetricRecord } from "../../src/services/metrics/metricsRecord"
import { text as t } from "./preferences"
import type { MetricData } from "./MetricSource"
import { metricSelection, type MetricFilters } from "./MetricFilters"
import { amount, endpoint, exact, limits, stamp, status } from "./MetricRows"
import { Panel, muted, percent } from "./MetricCharts"

const cap = () => Math.max(100, windowSize().height - 235)

function forwardSelection(rows: () => ForwardRequestMetrics[] | null | undefined) {
  return metricSelection(rows, (a, b) => !!a.forward_id && a.forward_id === b.forward_id &&
    Number.isFinite(Date.parse(a.started_at)) && a.started_at === b.started_at)
}

function ForwardDetail(p: { row: ForwardRequestMetrics; stale?: boolean; close: () => void }) {
  const pairs = computed(() => {
    const row = p.row
    return [
      [t("started_6a9906c7"), stamp(row.started_at)], [t("status_6320b4a8"), status(row)],
      [t("model_c98e118e"), row.model || "—"], [t("endpoint_52fff168"), endpoint(row.endpoint)],
      [t("type_ba40014f"), row.is_stream === true ? t("stream_62ebdef8") : row.is_stream === false ? t("sync_dcfe516d") : "—"],
      [t("duration_e77e3d58"), exact(row.duration_ms) + " ms"],
      [t("metrics_input"), exact(row.token_usage?.prompt_tokens)], [t("metrics_output"), exact(row.token_usage?.completion_tokens)],
      [t("metrics_total_tokens"), exact(row.token_usage?.total_tokens)],
    ]
  })
  return (
    <Modal width={530} title={t("metrics_forward_detail")} action={t("done_c0b3fbff")} confirm={p.close} cancel={p.close}>
      <Scroll class="shrink" style={{ maxHeight: cap() }}>
        <Text class={muted}>{p.row.forward_id || "—"}</Text>
        <If when={p.stale}><Text class={muted} testID="metric-detail-stale">{t("metrics_showing_previous_data")}</Text></If>
        <Each of={pairs()} key={(_, i) => i}>
          {(r) => <Text class="py-1.5 text-sm text-foreground">{r().join("  ·  ")}</Text>}
        </Each>
      </Scroll>
    </Modal>
  )
}

type Inspect = (session: SessionMetrics) => void
function rowTitle(item: MetricRecord) {
  return [item.model || t("metrics_unknown_model"), status(item),
    "forward_id" in item ? endpoint(item.endpoint) : item.session_id].join(" · ")
}

export function SuccessDetails(p: { data: MetricData; close: () => void; inspect: Inspect }) {
  const detail = forwardSelection(() => p.data.requests)
  const recent = computed(() => {
    const d = p.data
    const current = [
      ...(d.stale.includes("sessions") ? [] : d.sessions ?? []),
      ...(d.stale.includes("requests") ? [] : d.requests ?? []),
    ]
    return current.filter(isIssue).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
  })
  const complete = () => p.data.sessions && p.data.requests && !p.data.stale.some(k => k === "sessions" || k === "requests")
  const summary = computed(() => {
    const { summary, chat } = p.data
    return [
      [t("total_requests_ddde16f8"), exact(summary?.combined?.total_requests)],
      [t("successful_053461ce"), exact(summary?.combined?.total_success)],
      [t("metrics_completed_sessions"), exact(chat?.completed_sessions)],
      [t("active_sessions_1bd6d27c"), exact(chat?.active_sessions)],
      [t("awaiting_response_bf0b6179"), exact(chat?.awaiting_response_sessions)],
      [t("metrics_failed_sessions"), exact(chat?.error_sessions)],
      [t("metrics_cancelled_sessions"), exact(chat?.cancelled_sessions)],
      [t("metrics_failed_forward"), exact(summary?.forward?.failed_requests)],
    ]
  })
  return (
    <If when={!detail.active()} else={
      <ForwardDetail row={detail.active()!} stale={p.data.stale.includes("requests")} close={p.close} />
    }>
      <Modal title={t("success_rate_47d2ca13") + " · " + percent(p.data.summary?.combined?.success_rate)}
        width={560} action={t("done_c0b3fbff")} confirm={p.close} cancel={p.close}>
        <Scroll class="shrink" style={{ maxHeight: cap() }}>
          <View class="gap-2">
            <Text class={muted}>{p.data.start + " – " + p.data.end + " UTC"}</Text>
            <Text class={muted}>{t("metrics_scope_rate")}</Text>
            <If when={p.data.stale.includes("summary")}><Text class={muted}>{t("metrics_showing_previous_data")}</Text></If>
            <Each of={summary()} key={(_, i) => i}>
              {(r) => <Text class="text-sm text-foreground">{r().join("  ·  ")}</Text>}
            </Each>
            <Text class="text-sm font-semibold text-foreground">{t("metrics_recent_issues")}</Text>
            <Text class={muted}>{limits()}</Text>
            <If when={!complete()}><Text class="text-xs text-destructive">{t("metrics_incomplete")}</Text></If>
            <If when={complete() && !recent().length}><Text class={muted}>{t("metrics_no_issues")}</Text></If>
            <Each of={recent()} key={(_, i) => i}>
              {(r, i) => (
                <View class="gap-1 border-t border-border py-1">
                  <Text class={muted}>{stamp(r().started_at)}</Text>
                  <Text class="text-sm text-foreground">{rowTitle(r())}</Text>
                  <Button compact id={"metric-issue-" + i()} label={t("metrics_view_detail")} onPress={() => {
                    const value = r()
                    if ("forward_id" in value) detail.select(value)
                    else { p.close(); p.inspect(value) }
                  }} />
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </Modal>
    </If>
  )
}

export function RecentRecords(p: { filters: MetricFilters; inspect: Inspect }) {
  const f = p.filters
  const issues = signal(false), page = signal(1)
  const detail = forwardSelection(() => f.requests().rows)
  const section = () => f.forward() ? f.requests() : f.sessions()
  const matching = computed<MetricRecord[]>(() => {
    const rows: MetricRecord[] = section().rows ?? []
    return issues() ? rows.filter(isIssue) : rows
  })
  const pages = () => Math.max(1, Math.ceil(matching().length / 5))
  const current = () => Math.min(pages(), page())
  const rows = () => matching().slice((current() - 1) * 5, current() * 5)
  effect(() => {
    f.model(); f.day(); f.forward()
    issues.set(false)
    detail.close()
    page.set(1)
  })
  return (
    <Panel title={t("metrics_recent") + " · " + f.period()} available>
      <View class="flex-row flex-wrap items-center gap-2">
        <Button compact id="metric-sessions" label={t("metrics_sessions")} variant={!f.forward() ? "primary" : "outline"}
          onPress={() => f.selectKind(false)} />
        <Button compact id="metric-forward" label={t("metrics_forward_requests")} variant={f.forward() ? "primary" : "outline"}
          onPress={() => f.selectKind(true)} />
        <Button compact id="metric-issues" label={t("metrics_issues_only")} variant={issues() ? "primary" : "outline"}
          onPress={() => { issues.set(!issues()); page.set(1) }} />
        <If when={!!f.day()}>
          <Button compact id="metric-clear-day" label={t("metrics_clear_day")} onPress={() => f.selectDay("")} />
        </If>
        <If when={!!f.model()}>
          <Button compact id="metric-clear-model" label={t("metrics_clear_model")} onPress={() => f.selectModel("")} />
        </If>
      </View>
      <If when={!!f.model()}><Text class={muted}>{t("model_c98e118e") + " · " + f.model()}</Text></If>
      <If when={section().stale}><Text class={muted}>{t("metrics_showing_previous_data")}</Text></If>
      <If when={!rows().length}>
        <Text class={muted}>{section().rows === undefined ? t("loading_4927a53b") : section().rows === null ? t("metrics_data_unavailable")
          : issues() ? t("metrics_no_issues") : f.forward() ? t("no_forward_request_records_in_this_range_0ddae944")
          : t("no_session_records_yet_8fae1d55")}</Text>
      </If>
      <Each of={rows()} key={(_, i) => i}>
        {(r, i) => (
          <View class="flex-row items-center gap-2 border-t border-border pt-2">
            <View class="min-w-0 flex-1 gap-1">
              <Text class="text-sm font-medium text-foreground">{rowTitle(r())}</Text>
              <Text class={muted}>{stamp(r().started_at) + " · " + exact(r().duration_ms) + " ms"}</Text>
              <Text class={muted}>{recordUsage(r())}</Text>
            </View>
            <Button compact id={(f.forward() ? "metric-request-" : "metric-session-") + i()} label={t("metrics_view_detail")}
              onPress={() => {
                const row = r()
                if ("forward_id" in row) detail.select(row)
                else p.inspect(row)
              }} />
          </View>
        )}
      </Each>
      <If when={pages() > 1}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Button compact id="metric-previous" label={t("metrics_previous")} disabled={current() <= 1}
            onPress={() => page.set(current() - 1)} />
          <Text class={muted}>{amount("metrics_page", current(), pages())}</Text>
          <Button compact id="metric-next" label={t("metrics_next")} disabled={current() >= pages()}
            onPress={() => page.set(current() + 1)} />
        </View>
      </If>
      <If when={!!detail.active()}>
        <ForwardDetail row={detail.active()!} stale={f.requests().stale} close={detail.close} />
      </If>
    </Panel>
  )
}
function recordUsage(r: MetricRecord) {
  if ("forward_id" in r) return exact(r.token_usage?.total_tokens) + " tokens"
  return [exact(r.total_token_usage?.total_tokens) + " tokens", amount("metrics_rounds", r.total_rounds),
    t("tool_calls_a8ca3c13") + " " + exact(r.tool_call_count)].join(" · ")
}
