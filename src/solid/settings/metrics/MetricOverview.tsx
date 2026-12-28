import { ArrowLeftRight, ChevronRight, CircleCheck, Layers, Wrench } from "@lucide/solid"
import type { UnifiedSummary } from "@services/metrics"
import { createUiText } from "../../shell/uiText"
import { ProviderLandscape } from "../ProviderArt"
import { createMetricFormatters } from "./format"

export function MetricOverview(props: {
  summary: UnifiedSummary
  days: number
  onMetric: (metric: "tokens" | "requests") => void
  onIssues: () => void
  onTools: () => void
}) {
  const t = createUiText()
  const { compact, exact, percent } = createMetricFormatters()
  const total = () => props.summary.combined
  const chat = () => props.summary.chat
  const average = () => chat().total_sessions ? compact(chat().total_tool_calls / chat().total_sessions) : "—"
  return (
    <div class="mx-hero">
      <div class="mx-scene"><ProviderLandscape /></div>
      <button type="button" onClick={() => props.onMetric("tokens")}>
        <span><Layers />{t("metrics_total_tokens")}</span>
        <strong title={exact(total().total_tokens)}>{compact(total().total_tokens)}</strong>
        <small>{t("metrics_daily_average", { v0: compact(Math.round(total().total_tokens / props.days)) })}</small>
      </button>
      <button type="button" onClick={() => props.onMetric("requests")}>
        <span><ArrowLeftRight />{t("total_requests_ddde16f8")}</span>
        <strong>{exact(total().total_requests)}</strong>
        <small>{t("sessions_forward_292dc01e", { v0: exact(chat().total_sessions), v1: exact(props.summary.forward.total_requests) })}</small>
      </button>
      <button type="button" aria-haspopup="dialog" onClick={props.onIssues}>
        <span><CircleCheck />{t("success_rate_47d2ca13")}</span>
        <strong>{percent(total().success_rate)}</strong>
        <small>{t("failed_canceled_e9608c9f", { v0: exact(total().total_errors) })}<ChevronRight size={13} /></small>
      </button>
      <button type="button" onClick={props.onTools}>
        <span><Wrench />{t("tool_calls_a8ca3c13")}</span>
        <strong>{exact(chat().total_tool_calls)}</strong>
        <small>{t("metrics_per_session", { v0: average() })}</small>
      </button>
    </div>
  )
}
