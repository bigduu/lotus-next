import { ChevronRight } from "@lucide/solid"
import { createMemo, createSignal, For, Show } from "solid-js"
import type { ForwardRequestMetrics, SessionMetrics, UnifiedSummary } from "@services/metrics"
import { createUiText } from "../../shell/uiText"
import { createMetricFormatters } from "./format"
import { MetricDialog } from "./MetricDialog"
import { isIssue, RecordDetail } from "./RecentRecords"
import type { MetricsSectionStatus } from "./createMetricsDashboard"

export function SuccessDetails(props: {
  period: string
  summary: UnifiedSummary
  sessions: SessionMetrics[]
  requests: ForwardRequestMetrics[]
  sessionStatus: MetricsSectionStatus
  forwardStatus: MetricsSectionStatus
  close: () => void
}) {
  const t = createUiText()
  const { exact, percent, dateTime } = createMetricFormatters()
  const [active, setActive] = createSignal<SessionMetrics | ForwardRequestMetrics>()
  const recent = createMemo(() => [
    ...(props.sessionStatus === "available" ? props.sessions : []),
    ...(props.forwardStatus === "available" ? props.requests : []),
  ].filter(isIssue).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at)))
  const complete = () => props.sessionStatus === "available" && props.forwardStatus === "available"
  const items = createMemo(() => {
    const { combined, chat, forward } = props.summary
    return [
      [t("total_requests_ddde16f8"), exact(combined.total_requests)],
      [t("successful_053461ce"), exact(combined.total_success)],
      [t("metrics_completed_sessions"), chat.completed_sessions == null ? "—" : exact(chat.completed_sessions)],
      [t("active_sessions_1bd6d27c"), exact(chat.active_sessions)],
      [t("awaiting_response_bf0b6179"), chat.awaiting_response_sessions == null ? "—" : exact(chat.awaiting_response_sessions)],
      [t("metrics_failed_sessions"), chat.error_sessions == null ? "—" : exact(chat.error_sessions)],
      [t("metrics_cancelled_sessions"), chat.cancelled_sessions == null ? "—" : exact(chat.cancelled_sessions)],
      [t("metrics_failed_forward"), exact(forward.failed_requests)],
    ]
  })
  return (
    <Show when={active()} fallback={
      <MetricDialog title={t("success_rate_47d2ca13") + " · " + percent(props.summary.combined.success_rate)} onClose={props.close}>
        <div class="text-sm text-muted-foreground">{props.period}</div>
        <dl class="divide-y text-sm">
          <For each={items()}>{([label, value]) => (
            <div class="flex justify-between gap-2 py-2"><dt>{label}</dt><dd class="font-medium tabular-nums">{value}</dd></div>
          )}</For>
        </dl>
        <div>
          <h3 class="mx-heading">{t("metrics_recent_issues")}</h3>
          <p class="mt-1 text-xs text-muted-foreground">{t("metrics_recent_scope")}</p>
          <Show when={!complete()}><p class="mt-2 text-xs text-destructive">{t("metrics_incomplete")}</p></Show>
          <Show when={complete() && !recent().length}><p class="mt-3 text-sm">{t("metrics_no_issues")}</p></Show>
          <For each={recent()}>{(item) => (
            <button type="button" class="mx-issue-row" onClick={() => setActive(item)}>
              <span>{dateTime(item.started_at)}</span>
              <span class="truncate">{"forward_id" in item ? item.endpoint : item.model}</span>
              <span class="text-destructive">{item.status === "cancelled" ? t("cancelled_a37778f1") : t("failed_28384d7a")}</span>
              <ChevronRight size={14} />
            </button>
          )}</For>
        </div>
      </MetricDialog>
    }>{(row) => <RecordDetail record={row()} onClose={props.close} />}</Show>
  )
}
