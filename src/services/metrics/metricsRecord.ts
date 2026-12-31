import type { SessionMetrics, ForwardRequestMetrics, UnifiedTimelinePoint } from "./types"

export type MetricRecord = SessionMetrics | ForwardRequestMetrics
export type Metric = "tokens" | "requests"

export function dailyUsage(point: UnifiedTimelinePoint, metric: Metric) {
  const sessions = metric === "tokens" ? point.chat_tokens : point.chat_sessions
  const forward = metric === "tokens" ? point.forward_tokens : point.forward_requests
  return { date: point.date, sessions, forward, total: sessions + forward }
}
export type Day = ReturnType<typeof dailyUsage>

// Older Hosts omit the explicit forward status. Never count a pending
// request as failed just because intermediate transport data is present.
export function recordStatus(record: MetricRecord) {
  if (record.status || !("forward_id" in record)) return record.status
  if (record.error || (record.status_code ?? 0) >= 400) return "error"
  return null
}

export function isIssue(record: MetricRecord): boolean {
  const status = recordStatus(record)
  return status === "error" || status === "cancelled"
}
