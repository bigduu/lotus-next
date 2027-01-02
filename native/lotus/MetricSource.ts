import { sendRequest } from "./BambooSession"
import { recordStatus } from "../../src/services/metrics/metricsRecord"
import type { Snapshot } from "./RuntimeService"
import { metricSnapshot, safeEndpoint } from "./MetricRows"
import type {
  ModelMetrics,
  MetricsUsageBreakdownResponse,
  ForwardEndpointMetrics,
  ForwardRequestMetrics,
  MemoryTimelinePoint,
  SessionMetrics,
  SessionDetail,
  ThresholdSweep,
  MetricsSummary,
  UnifiedSummary,
  UnifiedTimelinePoint,
} from "../../src/services/metrics/types"

export type MetricData = {
  start: string
  end: string
  updated: number
  summary: UnifiedSummary | null
  chat: MetricsSummary | null
  models: ModelMetrics[] | null
  sessions: SessionMetrics[] | null
  trend: UnifiedTimelinePoint[] | null
  usage: MetricsUsageBreakdownResponse | null
  endpoints: ForwardEndpointMetrics[] | null
  memories: MemoryTimelinePoint[] | null
  requests: ForwardRequestMetrics[] | null
  stale: string[]
}

type Range = { start: string; end: string }
const dateQuery = (r: Range) => "?start_date=" + r.start + "&end_date=" + r.end
const validDate = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s

// Preserve the existing endpoint allowlist. Infer legacy failures before
// dropping raw error bodies, URLs with query parameters and unknown fields.
function forward(row: ForwardRequestMetrics): ForwardRequestMetrics {
  const { forward_id, model, started_at, is_stream, duration_ms, status_code, token_usage } = row
  const status = recordStatus({ ...row, forward_id })
  return {
    forward_id, model, started_at, duration_ms, is_stream, token_usage, status_code,
    endpoint: safeEndpoint(row.endpoint),
    status: status === "pending" || status === "success" || status === "error" ? status : null,
  }
}

const records = <T>(items: T[] | null) =>
  Array.isArray(items) && items.every(r => !!r && typeof r === "object" && !Array.isArray(r)) ? items : null

function readUsage(data: MetricsUsageBreakdownResponse | null) {
  if (!data || Array.isArray(data)) return null
  for (const key of ["top_core_tools", "top_skills", "top_mcp_servers", "top_mcp_tools"] as const) {
    const rows = data[key]
    if (rows != null && !records<unknown>(rows)) return null
  }
  return data
}

export function metricSource(base: string, current: () => boolean, denied: () => void) {
  let epoch = 0
  let previous: MetricData | undefined
  async function optional<T>(path: string, signal?: AbortSignal): Promise<T | null> {
    if (!current() || signal?.aborted) return null
    const request = epoch
    const live = () => current() && !signal?.aborted && request === epoch
    try {
      const response = await sendRequest(base + "/api/v1/" + path, {
        headers: { "Cache-Control": "no-store" },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : undefined,
      }, 12000)
      if (!live()) return null
      if (response.status === 401 || response.status === 403) {
        epoch++
        previous = undefined
        denied()
      }
      if (!response.ok) return null
      const result = await response.json()
      return live() && result && typeof result === "object" ? result as T : null
    } catch {
      return null
    }
  }
  async function models(range: Range, signal?: AbortSignal) {
    const data = records(await optional<ModelMetrics[]>("metrics/by-model" + dateQuery(range), signal))
    return data?.every(row => typeof row.model === "string") ? data : null
  }
  async function sessions(range: Range, signal?: AbortSignal, model?: string) {
    const filter = model ? "&model=" + encodeURIComponent(model) : ""
    const data = records(await optional<SessionMetrics[]>("metrics/sessions" + dateQuery(range) + filter + "&limit=100", signal))
    if (!data || !data.every(row => typeof row.session_id === "string" && row.session_id && typeof row.model === "string")) return null
    if (new Set(data.map(r => r.session_id)).size !== data.length) return null
    if (data.some(row => (model && row.model !== model) || !inRange(row.started_at, range, !signal))) return null
    return data.slice(0, 100)
  }
  async function requests(range: Range, signal?: AbortSignal) {
    const data = records(await optional<ForwardRequestMetrics[]>("metrics/forward/requests" + dateQuery(range) + "&limit=50", signal))
    if (data?.some(row => !inRange(row.started_at, range, !signal))) return null
    return data?.slice(0, 50).map(forward) ?? null
  }
  function inRange(value: string, range: Range, allowUndated: boolean) {
    // Legacy rows can still provide an aggregate, never a scoped match
    // or the identity needed to retrieve a transcript's metrics.
    if (value == null) return allowUndated
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false
    const date = new Date(value).toISOString().slice(0, 10)
    return date >= range.start && date <= range.end
  }

  async function sweep(start: string, end: string) {
    const report = await optional<ThresholdSweep>(
      "agent/metrics/compression-threshold-sweep?startDate=" + start + "&endDate=" + end,
    )
    return report &&
      report.range?.startDate === start &&
      report.range.endDate === end &&
      report.excluded &&
      report.assumptions &&
      Array.isArray(report.groups) &&
      report.groups.every(
        (g) =>
          g &&
          Array.isArray(g.candidates) &&
          g.recommendation &&
          (g.recommendation.kind === "insufficient_sample" || g.recommendation.band),
      )
      ? report
      : null
  }
  async function sessionDetail(id: string, started?: string) {
    if (!started || !id || id === "." || id === ".." || /[\\/]/.test(id)) return null
    const result = await optional<SessionDetail>("metrics/sessions/" + encodeURIComponent(id))
    return result?.session?.session_id === id &&
      result.session.started_at === started &&
      Array.isArray(result.rounds) &&
      result.rounds.every((r) => r?.session_id === id && !!records(r.tool_calls))
      ? result
      : null
  }
  async function metrics(days: number, end = new Date().toISOString().slice(0, 10)): Promise<Snapshot> {
    if (!Number.isInteger(days) || days < 1 || !validDate(end)) throw Error()
    const start = new Date(Date.parse(end) - (days - 1) * 86400000).toISOString().slice(0, 10)
    if (!validDate(start)) throw Error()
    const range = { start, end }, date = dateQuery(range), revision = epoch
    const timelineQuery = "?days=" + Math.min(days, 365) + "&end_date=" + end
    if (previous?.start !== start || previous.end !== end) previous = undefined
    const [summary, groups, recent, trend, usage, endpoints, forwarded, memories] = await Promise.all([
      optional<UnifiedSummary>("metrics/v2/summary" + date),
      models(range), sessions(range),
      optional<UnifiedTimelinePoint[]>("metrics/v2/timeline" + timelineQuery),
      optional<MetricsUsageBreakdownResponse>("metrics/usage-breakdown" + date),
      optional<ForwardEndpointMetrics[]>("metrics/forward/by-endpoint" + date),
      requests(range),
      optional<MemoryTimelinePoint[]>("metrics/memory/timeline" + timelineQuery),
    ])
    if (!current() || revision !== epoch) throw Error()
    const chat = summary?.chat || (await optional<MetricsSummary>("metrics/summary" + date))
    if (!current() || revision !== epoch) throw Error()
    const timeline = records(trend)?.filter(row => validDate(row.date) && row.date >= start && row.date <= end)
    const next: MetricData = {
      ...range, updated: Date.now(), stale: [], summary, chat, models: groups, sessions: recent, requests: forwarded,
      trend: timeline && timeline.length === trend?.length && new Set(timeline.map(r => r.date)).size === timeline.length
        ? timeline : null,
      usage: readUsage(usage), memories: records(memories),
      endpoints: records(endpoints)?.map(r => ({ ...r, endpoint: safeEndpoint(r.endpoint) })) ?? null,
    }
    // Never mix old dates into a new period. On a transient outage keep only
    // same-range data, with an explicit stale indicator on affected sections.
    const sources = ["summary", "chat", "models", "sessions", "requests", "trend", "usage", "endpoints", "memories"] as const
    if (sources.every(key => !next[key])) {
      if (!previous) throw Error()
      next.updated = previous.updated
    }
    if (previous) {
      for (const key of sources) {
        if (next[key] || !previous[key] || (key === "summary" && chat)) continue
        Object.assign(next, { [key]: previous[key] })
        next.stale.push(key)
      }
    }
    const result = metricSnapshot(next)
    previous = next
    return result
  }
  return { metrics, sweep, sessionDetail, scope: { models, sessions, requests } }
}
export type MetricScope = ReturnType<typeof metricSource>["scope"]
