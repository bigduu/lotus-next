import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { ChevronLeft, ChevronRight, ListFilter, X } from "@lucide/solid"
import type { ForwardRequestMetrics, ForwardStatus, SessionMetrics, SessionStatus } from "@services/metrics"
import { shortDateLabel } from "@/lib/settings/metricsFormat"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { DialogDescription } from "../../ui/dialog"
import { Skeleton } from "../../ui/skeleton"
import type { MetricsSectionStatus } from "./createMetricsDashboard"
import { createMetricFormatters, elapsed } from "./format"
import { MetricDialog } from "./MetricDialog"
import { ModelMark } from "./ModelMark"
import "./records.css"

type MetricRecord = SessionMetrics | ForwardRequestMetrics
type RecordKind = "sessions" | "forward"

interface RecentRecordsProps {
  sessions: SessionMetrics[]
  requests: ForwardRequestMetrics[]
  kind: RecordKind
  onKind: (kind: RecordKind) => void
  forwardOnly: boolean
  day: string | null
  model: string | null
  clearDay: () => void
  clearModel: () => void
  status: MetricsSectionStatus
  resetKey: string
}

const PAGE_SIZE = 5
const STATUS_LABEL = {
  running: "active_dc9591e5",
  awaiting_response: "awaiting_response_bf0b6179",
  completed: "completed_f28461bb",
  cancelled: "cancelled_a37778f1",
  pending: "org_pending",
  success: "successful_053461ce",
  error: "failed_28384d7a",
} as const satisfies Record<SessionStatus | ForwardStatus, Parameters<ReturnType<typeof createUiText>>[0]>

function recordStatus(record: MetricRecord) {
  if (record.status || !("forward_id" in record)) return record.status
  if (record.error || (record.status_code ?? 0) >= 400) return "error"
  return null
}

export function isIssue(record: MetricRecord): boolean {
  const status = recordStatus(record)
  return status === "error" || status === "cancelled"
}

function recordId(record: MetricRecord) {
  return "forward_id" in record ? record.forward_id : record.session_id
}

function tokenUsage(record: MetricRecord) {
  return "forward_id" in record ? record.token_usage : record.total_token_usage
}

function RecordStatus(props: { record: MetricRecord }) {
  const text = createUiText()
  const status = () => recordStatus(props.record)
  const code = () => "forward_id" in props.record ? props.record.status_code : null
  const label = () => {
    const value = status()
    return value ? text(STATUS_LABEL[value]) : code() == null ? "—" : null
  }
  return (
    <span class="mx-record-status" data-status={status()}>
      {label()}
      <Show when={code() != null}><span class="mx-record-http">{code()}</span></Show>
    </span>
  )
}

export function RecordDetail(props: { record: MetricRecord; onClose: () => void }) {
  const text = createUiText()
  const locale = createUiLocale()
  const { exact } = createMetricFormatters()
  const request = () => "forward_id" in props.record ? props.record : null
  const usage = () => tokenUsage(props.record)
  const tools = createMemo(() => "session_id" in props.record
    ? Object.entries(props.record.tool_breakdown).sort(([, a], [, b]) => b - a)
    : [])
  const pairs = createMemo(() => {
    const record = props.record
    const rows = [
      [text("started_6a9906c7"), new Date(record.started_at).toLocaleString(locale())],
      [text("model_c98e118e"), record.model || "—"],
      [text("duration_e77e3d58"), elapsed(record.duration_ms)],
    ]
    if ("forward_id" in record) {
      rows.push(
        [text("endpoint_52fff168"), record.endpoint],
        [text("type_ba40014f"), text(record.is_stream ? "stream_62ebdef8" : "sync_dcfe516d")],
      )
    } else {
      rows.push(
        [text("inspector_runtime_rounds"), exact(record.total_rounds)],
        [text("messages_4da199fa"), exact(record.message_count)],
        [text("tool_calls_a8ca3c13"), exact(record.tool_call_count)],
      )
    }
    const tokens = usage()
    rows.push([text("total_tokens_660bf040"), tokens ? exact(tokens.total_tokens) : "—"])
    return rows
  })

  return (
    <MetricDialog title={text(request() ? "metrics_forward_detail" : "metrics_session_detail")} onClose={props.onClose}>
      <div class="mx-record-detail text-[13px] tabular-nums [overflow-wrap:anywhere]">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <DialogDescription class="select-text font-mono text-xs">{recordId(props.record)}</DialogDescription>
          <RecordStatus record={props.record} />
        </div>
        <Show when={request()?.error}>{(error) => (
          <p class="mb-2 rounded-lg bg-destructive/10 p-3 whitespace-pre-wrap text-destructive">{error()}</p>
        )}</Show>
        <dl>
          <For each={pairs()}>{([name, value]) => <div><dt>{name}</dt><dd>{value}</dd></div>}</For>
        </dl>
        <Show when={usage()}>{(tokens) => (
          <div class="mt-2">
            <div class="flex flex-wrap justify-between gap-2 text-xs">
              <span>{text("metrics_input")} {exact(tokens().prompt_tokens)}</span>
              <span>{text("metrics_output")} {exact(tokens().completion_tokens)}</span>
            </div>
            <Show when={tokens().prompt_tokens + tokens().completion_tokens > 0}>
              <div class="mt-2 flex h-1.5 overflow-hidden rounded-full" aria-hidden="true">
                <span class="bg-[var(--mx-chat)]" style={{ flex: tokens().prompt_tokens }} />
                <span class="bg-[var(--mx-fwd)]" style={{ flex: tokens().completion_tokens }} />
              </div>
            </Show>
          </div>
        )}</Show>
        <Show when={tools().length}>
          <h4 class="mt-5 font-semibold">{text("tool_calls_a8ca3c13")}</h4>
          <dl><For each={tools()}>{([name, count]) => <div><dt>{name}</dt><dd>{exact(count)}</dd></div>}</For></dl>
        </Show>
      </div>
    </MetricDialog>
  )
}

export function RecentRecords(props: RecentRecordsProps) {
  const text = createUiText()
  const locale = createUiLocale()
  const { compact, exact, dateTime } = createMetricFormatters()
  const forward = () => props.forwardOnly || props.kind === "forward"
  const label = () => text(forward() ? "recent_forward_requests_up_to_50_f23834e1" : "recent_sessions_up_to_20_77b385e9")
  const [issuesOnly, setIssuesOnly] = createSignal<boolean>(() => {
    void props.resetKey
    return false
  })
  const records = createMemo<MetricRecord[]>(() => forward() ? props.requests : props.sessions)
  const rows = createMemo(() => issuesOnly() ? records().filter(isIssue) : records())
  const pages = () => Math.ceil(rows().length / PAGE_SIZE)
  const [requestedPage, setPage] = createSignal<number>(() => {
    void props.resetKey
    issuesOnly()
    return 1
  })
  const page = () => Math.max(1, Math.min(requestedPage(), pages()))
  const visible = createMemo(() => rows().slice((page() - 1) * PAGE_SIZE, page() * PAGE_SIZE))
  const [selection, setSelection] = createSignal<MetricRecord | null>(null)
  const selected = createMemo(() => {
    const record = selection()
    return record && (records().find((row) => recordId(row) === recordId(record)) ?? record)
  })

  return (
    <section class="mx-records min-w-0" aria-label={label()} aria-busy={props.status === "loading" ? "true" : "false"}>
      <header class="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex min-w-0 flex-wrap items-center gap-3">
          <h3 class="mx-heading">{text(props.forwardOnly ? "metrics_recent_forward" : "metrics_recent")}</h3>
          <Show when={!props.forwardOnly}>
            <div class="mx-record-kinds mx-segment">
              <button type="button" aria-pressed={forward() ? "false" : "true"} onClick={() => props.onKind("sessions")}>{text("metrics_sessions")}</button>
              <button type="button" aria-pressed={forward() ? "true" : "false"} onClick={() => props.onKind("forward")}>{text("metrics_forward")}</button>
            </div>
          </Show>
        </div>
        <div class="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <Show when={props.day}>{(day) => (
            <button type="button" class="mx-record-chip" aria-label={text("metrics_clear_day")} onClick={props.clearDay}>
              {shortDateLabel(day())}<X size={13} aria-hidden="true" />
            </button>
          )}</Show>
          <Show when={props.model}>{(model) => (
            <button type="button" class="mx-record-chip" aria-label={text("metrics_clear_model")} onClick={props.clearModel}>
              <span class="truncate">{model()}</span><X size={13} class="shrink-0" aria-hidden="true" />
            </button>
          )}</Show>
          <button type="button" class="mx-issues" aria-pressed={issuesOnly() ? "true" : "false"} onClick={() => setIssuesOnly((current) => !current)}>
            <ListFilter size={15} aria-hidden="true" />{text("metrics_issues_only")}
          </button>
        </div>
      </header>
      <Show when={props.status === "stale"}>
        <p class="mb-2 text-xs text-muted-foreground" role="status">{text("metrics_showing_previous_data")}</p>
      </Show>
      <Switch>
        <Match when={props.status === "loading"}><Skeleton class="h-48" /></Match>
        <Match when={props.status === "unavailable"}>
          <p class="text-xs text-muted-foreground">{text("metrics_data_unavailable")}</p>
        </Match>
        <Match when={!rows().length}>
          <p class="py-9 text-center text-sm text-muted-foreground" role="status">
            {text(issuesOnly() ? "metrics_no_issues" : forward() ? "no_forward_request_records_in_this_range_0ddae944" : "no_session_records_yet_8fae1d55")}
          </p>
        </Match>
        <Match when={rows().length}>
          <table class="mx-record-table" aria-label={label()}>
            <thead>
              <tr>
                <th class="mx-start">{text("started_6a9906c7")}</th>
                <Show when={forward()}><th class="mx-endpoint">{text("endpoint_52fff168")}</th></Show>
                <th>{text("model_c98e118e")}</th>
                <th class="mx-status-col">{text("status_6320b4a8")}</th>
                <Show when={!forward()}><th class="mx-count mx-rounds">{text("round_4890584b")}</th></Show>
                <th class="mx-tokens">Tokens</th>
                <Show when={!forward()}><th class="mx-count">{text("tool_calls_a8ca3c13")}</th></Show>
                <th class="mx-duration">{text("duration_e77e3d58")}</th>
                <th class="mx-arrow" aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              <For each={visible()}>{(row) => {
                const date = new Date(row.started_at)
                const usage = tokenUsage(row)
                return (
                  <tr>
                    <td class="mx-start">
                      <button type="button" aria-haspopup="dialog" onClick={() => setSelection(row)}
                        aria-label={`${text("metrics_view_detail")} ${dateTime(row.started_at)} ${row.model} ${recordId(row)}`}>
                        <span>{date.toLocaleDateString(locale(), { month: "2-digit", day: "2-digit" })}</span>
                        {date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false })}
                      </button>
                    </td>
                    {"forward_id" in row && <td class="mx-endpoint" title={row.endpoint}>{row.endpoint}</td>}
                    <td title={row.model}>
                      <span class="mx-record-model flex items-center gap-1.5 font-medium">
                        <ModelMark model={row.model} size={16} /><span class="truncate">{row.model || "—"}</span>
                      </span>
                    </td>
                    <td class="mx-status-col"><RecordStatus record={row} /></td>
                    {"session_id" in row && <td class="mx-count mx-rounds">{exact(row.total_rounds)}</td>}
                    <td class="mx-tokens" title={usage ? exact(usage.total_tokens) : undefined}>{usage ? compact(usage.total_tokens) : "—"}</td>
                    {"session_id" in row && <td class="mx-count">{exact(row.tool_call_count)}</td>}
                    <td class="mx-duration">{elapsed(row.duration_ms)}</td>
                    <td class="mx-arrow" aria-hidden="true"><ChevronRight size={15} /></td>
                  </tr>
                )
              }}</For>
            </tbody>
          </table>
          <footer class="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{label()}</span>
            <Show when={pages() > 1}>
              <div class="mx-record-pages flex items-center gap-2 tabular-nums">
                <button type="button" disabled={page() === 1} aria-label={text("metrics_previous")} onClick={() => setPage(page() - 1)}>
                  <ChevronLeft size={15} aria-hidden="true" />
                </button>
                <span aria-live="polite">{text("metrics_page", { v0: page(), v1: pages() })}</span>
                <button type="button" disabled={page() === pages()} aria-label={text("metrics_next")} onClick={() => setPage(page() + 1)}>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            </Show>
          </footer>
        </Match>
      </Switch>
      <Show when={selected()}>{(record) => <RecordDetail record={record()} onClose={() => setSelection(null)} />}</Show>
    </section>
  )
}
