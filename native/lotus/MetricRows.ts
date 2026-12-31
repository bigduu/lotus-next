import { localize as l, text as t, type LabelKey } from "./preferences"
import { runtimeKind, type RuntimeKind } from "./locales/runtime"
import type { MetricData } from "./MetricSource"
import type { Snapshot, Line } from "./RuntimeService"
import { recordStatus, type MetricRecord } from "../../src/services/metrics/metricsRecord"

export const exact = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v.toLocaleString() : "—"
export const stamp = (v?: string | null) => v && Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString() : "—"
export const amount = (key: LabelKey, v: unknown, w?: unknown) =>
  t(key).replace("{{v0}}", exact(v)).replace("{{v1}}", exact(w))
export const limits = () => l(
  "最近记录与异常最多包含 100 条会话和 50 条转发请求。", "Recent records and issues cover up to 100 sessions and 50 forward requests.",
  "最近記錄與異常最多包含 100 筆會話和 50 筆轉送請求。", "直近の記録と問題の対象はセッション 100 件と転送リクエスト 50 件までです。",
  "Les enregistrements récents et les incidents couvrent au plus 100 sessions et 50 requêtes transférées.",
  "हाल के रिकॉर्ड और समस्याओं में अधिकतम 100 सत्र और 50 फ़ॉरवर्ड अनुरोध शामिल हैं।",
)
export const daysLabel = (n: string) => l("最近 " + n + " 天", "Last " + n + " days", "最近 " + n + " 天",
  "過去 " + n + " 日間", n + " derniers jours", "पिछले " + n + " दिन")
const statuses = {
  running: "active_dc9591e5", awaiting_response: "awaiting_response_bf0b6179", completed: "completed_f28461bb",
  cancelled: "cancelled_a37778f1", pending: "org_pending", success: "successful_053461ce", error: "failed_28384d7a",
} as const
export function status(row: MetricRecord) {
  const code = recordStatus(row)
  const name = code && Object.prototype.hasOwnProperty.call(statuses, code) ? t(statuses[code]) : "—"
  const http = "forward_id" in row ? row.status_code : undefined
  return Number.isInteger(http) ? name + " · HTTP " + http : name
}
export const safeEndpoint = (name: string) => typeof name === "string" && /^\/[a-zA-Z0-9_./-]+$/.test(name) ? name : ""
export const endpoint = (name: string) => safeEndpoint(name) ||
  l("其他转发端点", "Other endpoint", "其他轉送端點", "その他の転送先", "Autre point de terminaison", "अन्य एंडपॉइंट")

export function metricSnapshot(metrics: MetricData): Snapshot {
  const { summary, chat, models, sessions, trend, usage, endpoints, memories, requests, stale } = metrics
  const total = summary?.combined
  const rows: Line[] = []
  const add = (kind: RuntimeKind, id: string, name: () => string, detail: () => string) =>
    rows.push({ kind, id, get name() { return name() }, get detail() { return detail() } })
  const chatName = () => l("聊天", "Chat", "聊天", "チャット", "Discussion", "चैट")
  const tokens = (n?: number) => exact(n) + " tokens"
  if (chat) add("overview", "chat", chatName, () =>
    [t("metrics_input") + " " + exact(chat.total_tokens?.prompt_tokens),
     t("metrics_output") + " " + exact(chat.total_tokens?.completion_tokens),
     t("tokens_saved_by_compression_78843369") + " " + exact(chat.total_tokens_saved)].join(" · "))
  for (const m of models ?? []) add("model", "model:" + m.model, () => m.model || t("metrics_unknown_model"), () =>
    [tokens(m.tokens?.total_tokens), amount("sessions_4e5cc041", m.sessions), amount("metrics_rounds", m.rounds),
     t("tool_calls_a8ca3c13") + " " + exact(m.tool_calls)].join(" · "))
  for (const m of trend ?? []) add("day", "day:" + m.date, () => m.date, () =>
    [tokens(m.total_tokens ?? m.chat_tokens + m.forward_tokens), chatName() + " " + exact(m.chat_tokens),
     t("metrics_forward") + " " + exact(m.forward_tokens)].join(" · "))
  if (usage) {
    add("overview", "usage", () => t("tool_calls_a8ca3c13"), () => [
      runtimeKind("coreTool") + " " + exact(usage.core_tool_calls),
      runtimeKind("skill") + " " + exact(usage.skill_load_calls), "MCP " + exact(usage.mcp_calls),
    ].join(" · "))
    const rank = (kind: RuntimeKind, name: string, n: number) => add(kind, kind + ":" + rows.length, () => name, () => exact(n))
    for (const r of usage.top_core_tools ?? []) rank("coreTool", r.name, r.count)
    for (const r of usage.top_skills ?? []) rank("skill", r.skill_id, r.count)
    for (const r of usage.top_mcp_servers ?? []) rank("mcpServer", r.server_id, r.count)
    for (const r of usage.top_mcp_tools ?? []) rank("mcpTool", r.server_id + " · " + r.tool_name, r.count)
  }
  for (const r of endpoints ?? []) add("endpoint", "endpoint:" + rows.length, () => endpoint(r.endpoint), () =>
    [t("requests_393e1241") + " " + exact(r.requests), t("failed_28384d7a") + " " + exact(r.failed), tokens(r.tokens?.total_tokens)].join(" · "))
  for (const r of requests ?? []) add("request", "forward:" + rows.length, () => r.model + " · " + endpoint(r.endpoint), () =>
    [r.started_at, status(r), tokens(r.token_usage?.total_tokens), exact(r.duration_ms) + " ms"].join(" · "))
  for (const m of memories ?? []) add("memoryTrend", "memory:" + rows.length, () => m.label, () =>
    [t("created_memories_ec5500c1") + " " + exact(m.created_memories), t("updated_memories_2f282ad5") + " " + exact(m.updated_memories),
     t("metrics_total") + " " + exact(m.total_memories)].join(" · "))
  for (const s of sessions ?? []) add("session", "s:" + s.session_id, () => s.model + " · " + status(s), () =>
    [s.session_id, tokens(s.total_token_usage?.total_tokens), amount("metrics_rounds", s.total_rounds)].join(" · "))
  return {
    rows, metrics,
    get stats() {
      return total ? [t("metrics_total") + " " + tokens(total.total_tokens),
        t("metrics_requests") + " " + exact(total.total_requests), amount("failed_canceled_e9608c9f", total.total_errors)].join(" · ")
        : chat ? [chatName() + " " + tokens(chat.total_tokens?.total_tokens), amount("sessions_4e5cc041", chat.total_sessions),
          t("tool_calls_a8ca3c13") + " " + exact(chat.total_tool_calls)].join(" · ") : ""
    },
    get warning() {
      if (stale.length) return t("metrics_showing_previous_data")
      return !total || !models || !sessions || !trend || !usage || !endpoints || !requests || !memories
        ? l("部分指标不可用，仅显示已返回的数据。", "Some metrics are unavailable. Only returned data is shown.",
            "部分指標無法使用，僅顯示已回傳的資料。", "一部の指標を取得できませんでした。取得した値のみ表示します。",
            "Certaines mesures sont indisponibles. Seules les données reçues sont affichées.",
            "कुछ आँकड़े उपलब्ध नहीं हैं। केवल मिले हुए आँकड़े दिखाए गए हैं।")
        : ""
    },
  }
}
