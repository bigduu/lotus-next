import { advancedSource, type Advanced, type AdvancedSource } from "./RuntimeAdvanced"
import { channelPath, readChannels } from "./RuntimeChannels"
import { readFabric, type Fabric } from "./RuntimeFabric"
import { sendRequest } from "./BambooSession"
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
export const preferences = {
  enabled: "允许通知",
  on_clarification: "需要澄清",
  on_tool_approval: "工具审批",
  on_context_pressure: "上下文空间不足",
  on_subagent_complete: "子代理完成",
  on_background_task_complete: "后台任务完成",
  on_run_complete: "运行完成",
  on_run_failed: "运行失败",
}
export const strategies = [
  { value: "summary", label: "完整摘要" },
  { value: "message_summary", label: "消息摘要" },
  { value: "retrieval_window", label: "检索窗口" },
  { value: "state_first", label: "状态优先" },
]
type Preferences = Record<keyof typeof preferences, boolean>
type Env = { name: string; secret: boolean; has_value: boolean; description?: string | null }
type Provider = { id: string; label: string; type: string }
type Channel = { enabled?: boolean; credential?: { configured: boolean } }
const subagentFields = { max_concurrent: "最大并发数", max_idle_secs: "空闲超时（秒）", max_total_secs: "总时限（秒）" }
const streamFields = {
  first_semantic_timeout_secs: "首次响应超时（秒）",
  semantic_idle_timeout_secs: "内容空闲超时（秒）",
  transport_idle_timeout_secs: "传输空闲超时（秒）",
}
type RetrievalPolicy = {
  history_tool_required?: boolean
  fallback_strategy?: "none" | "summary"
  adaptive_remaining_rounds?: number | null
  semantic_recovery?: boolean
}
type Context = { strategy?: string; retrieval_window?: RetrievalPolicy; trigger_usage_ratio?: number }
type System = AdvancedSource & {
  context_management?: Context
  effective_context_strategy?: string
  hooks?: { image_fallback?: { enabled?: boolean; mode?: string } }
  memory?: { auto_dream_enabled?: boolean; auto_dream_interval_secs?: number }
  stream_timeout?: Partial<Record<keyof typeof streamFields, number>>
  subagents?: Partial<Record<keyof typeof subagentFields, number>>
  http_proxy?: string
  https_proxy?: string
}

export type Line = {
  id: string
  name: string
  detail: string
  kind: string
  checked?: boolean
  pick?: boolean
  numeric?: number | null
}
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
  requestsAvailable: boolean
}
export interface Snapshot {
  metrics?: MetricData
  rows: Line[]
  revision?: number
  channels?: ReturnType<typeof readChannels>
  advanced?: Advanced
  fabric?: Fabric
  prefs?: Preferences
  context?: Context
  effectiveStrategy?: string
  memoryMissing?: boolean
  stats?: string
  warning?: string
}
const prefPath = "notifications/preferences",
  envPath = "bamboo/env-vars",
  sections = "bamboo/config/sections/",
  share = "bamboo/config/share/"
const flag = (v: unknown) => (v === true ? "已启用" : v === false ? "已关闭" : "默认")
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v.toLocaleString() : "—")
const status: Record<string, string> = {
  running: "运行中",
  not_deployed: "未部署",
  deploying: "部署中",
  failed: "失败",
  stopped: "已停止",
  unreachable: "不可达",
  completed: "已完成",
  error: "出错",
  cancelled: "已取消",
  awaiting_response: "等待回复",
}
const revision = (v: number) => {
  if (!Number.isSafeInteger(v) || v < 0) throw Error()
  return v
}

// The GET display default is not a persisted value and cannot acknowledge a write.
function projectContext(context?: Context): Context | undefined {
  if (!context) return
  const window = context.retrieval_window
  return {
    strategy: context.strategy,
    retrieval_window: window
      ? {
          history_tool_required: window.history_tool_required,
          fallback_strategy: window.fallback_strategy,
          adaptive_remaining_rounds: window.adaptive_remaining_rounds,
          semantic_recovery: window.semantic_recovery,
        }
      : undefined,
  }
}
function retrievalChanges(context: Context | undefined, strategy: string): RetrievalPolicy | undefined {
  if (strategy !== "retrieval_window" && strategy !== "state_first") return
  const policy = context?.retrieval_window
  if (!policy) return { history_tool_required: true, fallback_strategy: "none" }
  const changes: RetrievalPolicy = {}
  if (policy.history_tool_required === false) changes.history_tool_required = true
  if (strategy === "retrieval_window" && policy.semantic_recovery === true) {
    changes.semantic_recovery = true
    changes.adaptive_remaining_rounds = policy.adaptive_remaining_rounds ?? null
  }
  return Object.keys(changes).length ? changes : undefined
}
function contextEdit(context: Context | undefined, strategy: string) {
  const changes = retrievalChanges(context, strategy)
  const old = context?.retrieval_window
  // Match the sparse section editor: guard only the fields in this edit.
  const policyBase =
    changes && old
      ? Object.fromEntries(Object.keys(changes).map((key) => [key, old[key as keyof RetrievalPolicy] ?? null]))
      : null
  return {
    base: {
      context_management: context
        ? { strategy: context.strategy ?? null, ...(changes ? { retrieval_window: policyBase } : {}) }
        : null,
    },
    changes: { context_management: { strategy, ...(changes ? { retrieval_window: changes } : {}) } },
  }
}
export function contextConfirmed(source: Snapshot, current: Snapshot, strategy: string) {
  if ((current.effectiveStrategy ?? current.context?.strategy) !== strategy) return false
  const saved = current.context?.retrieval_window
  if ((strategy === "retrieval_window" || strategy === "state_first") && saved?.history_tool_required === false)
    return false
  const policy = retrievalChanges(source.context, strategy)
  return !policy || Object.entries(policy).every(([key, value]) => saved?.[key as keyof RetrievalPolicy] === value)
}
export function runtimeService(base: string, alive: () => boolean, supportsStateFirst = false) {
  async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    if (!alive()) throw Error()
    const response = await sendRequest(
      base + "/api/v1/" + path,
      {
        method,
        headers: { "Cache-Control": "no-store", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      12000,
    )
    if (!alive()) throw Error()
    if (response.status === 409 || response.status === 412) throw Error("conflict")
    if (!response.ok) throw Error()
    return response.status === 204 ? (undefined as T) : ((await response.json()) as T)
  }
  const optional = <T>(path: string) => call<T>(path).catch(() => null)
  async function preferenceData() {
    const raw = await call<Preferences>(prefPath)
    const keys = Object.keys(preferences) as (keyof Preferences)[]
    if (keys.some((k) => typeof raw[k] !== "boolean") || Object.keys(raw).length !== keys.length) throw Error()
    return raw
  }
  async function notifications(): Promise<Snapshot> {
    const [prefs, channels] = await Promise.all([
      preferenceData(),
      optional<{ data: Record<string, Channel> }>(channelPath),
    ])
    const rows: Line[] = (Object.keys(preferences) as (keyof Preferences)[]).map((id) => ({
      kind: "通知事件",
      name: preferences[id],
      id,
      checked: prefs[id],
      detail: id === "enabled" ? "由 Bamboo 统一管理通知策略" : "",
    }))
    for (const [id, name] of [
      ["desktop", "桌面"],
      ["bark", "Bark"],
      ["ntfy", "ntfy"],
    ]) {
      const channel = channels?.data?.[id]
      if (channel)
        rows.push({
          kind: "通知渠道",
          id,
          name,
          detail:
            flag(channel.enabled) +
            (channel.credential ? (channel.credential.configured ? " · 已配置凭据" : " · 未配置凭据") : ""),
        })
    }
    const authority = readChannels(channels)
    return { rows, prefs, channels: authority, warning: authority ? "" : "通知渠道配置无法核对，仅可查看状态。" }
  }
  // Bamboo replaces the whole entry. Retain metadata privately without projecting it into rows.
  const descriptions = new Map<string, string>()
  async function env(): Promise<Snapshot> {
    const v = await call<{ revision: number; entries: Env[] }>(envPath)
    // Missing sensitivity metadata must never turn a credential into a plain variable.
    if (
      v.entries.some(
        (entry) =>
          typeof entry.name !== "string" ||
          !entry.name ||
          typeof entry.secret !== "boolean" ||
          typeof entry.has_value !== "boolean" ||
          (entry.description != null && typeof entry.description !== "string"),
      )
    )
      throw Error()
    descriptions.clear()
    for (const entry of v.entries) if (entry.description != null) descriptions.set(entry.name, entry.description)
    return {
      revision: revision(v.revision),
      rows: v.entries.map(({ name, secret, has_value }) => ({
        id: name,
        name,
        kind: secret ? "密钥" : "普通变量",
        detail: has_value ? "已设置" : "未设置",
      })),
    }
  }
  async function clusters(): Promise<Snapshot> {
    const { revision: rev, data: raw } = await call<{
      revision: number
      data: Fabric
    }>(sections + "cluster-fabric")
    const data = readFabric(raw)
    const rows = data.nodes.map(({ id, label, enabled, state, placement, trust_level, deploy }) => ({
      id,
      name: label || id,
      kind: placement.type === "local" ? "本机节点" : "SSH 节点",
      detail: [
        id,
        flag(enabled),
        status[state?.status || "not_deployed"] || "未知",
        trust_level === "trusted" ? "可信" : "未信任",
        deploy?.auto_recover ? "自动恢复" : "",
      ]
        .filter(Boolean)
        .join(" · "),
    }))
    return {
      revision: revision(rev),
      fabric: data,
      rows: [
        ...(data.clusters || []).map(({ name, node_ids, description }) => ({
          id: "cluster:" + name,
          name,
          kind: "集群",
          detail: [
            description,
            node_ids?.map((id) => rows.find((row) => row.id === id)?.name ?? id).join("、") || "暂无节点",
          ]
            .filter(Boolean)
            .join(" · "),
        })),
        ...rows,
      ],
    }
  }
  async function system(): Promise<Snapshot> {
    const [c, tools] = await Promise.all([
      call<System>(supportsStateFirst ? "bamboo/config?effective_context_strategy=true" : "bamboo/config"),
      optional<{ tools: string[] }>("bamboo/tools"),
    ])
    // Empty config responses can omit the entire section. Only the typed core
    // document can supply an observed base for its sparse PATCH in that case.
    const core =
      c.context_management?.strategy == null
        ? await optional<{ data?: Pick<System, "context_management"> }>(sections + "core")
        : null
    const context = core?.data?.context_management ?? c.context_management,
      fallback = c.hooks?.image_fallback,
      memory = c.memory
    const rows: Line[] = [
      {
        id: "context",
        name: "上下文管理策略",
        kind: "上下文",
        detail:
          context?.trigger_usage_ratio != null ? "触发比例 " + Math.round(context.trigger_usage_ratio * 100) + "%" : "",
      },
      { id: "summary", name: "异步消息摘要", kind: "上下文", detail: flag(c.features?.async_message_summary) },
      {
        id: "image",
        name: "图片回退",
        kind: "工具",
        checked: fallback?.enabled,
        detail: fallback?.mode === "placeholder" ? "使用占位符" : flag(fallback?.enabled),
      },
      {
        id: "dream",
        name: "定期整理记忆",
        kind: "记忆",
        checked: memory?.auto_dream_enabled ?? true,
        detail: "后台自动整理会话记忆",
      },
      {
        id: "auto_dream_interval_secs",
        name: "整理间隔（秒）",
        kind: "记忆",
        numeric: memory?.auto_dream_interval_secs ?? null,
        detail: memory?.auto_dream_interval_secs ? count(memory.auto_dream_interval_secs) : "默认 1,800",
      },
      ...Object.entries(subagentFields).map(([id, name]) => {
        const numeric = c.subagents?.[id as keyof typeof subagentFields] ?? null
        return { id, name, numeric, kind: "子代理", detail: numeric === null ? "默认" : count(numeric) }
      }),
      ...Object.entries(streamFields).flatMap(([id, name]) => {
        const numeric = c.stream_timeout?.[id as keyof typeof streamFields]
        return typeof numeric === "number" ? [{ id, name, numeric, kind: "流式响应", detail: count(numeric) }] : []
      }),
      { id: "http", name: "HTTP 代理", kind: "网络", detail: c.http_proxy ? "已配置" : "未配置" },
      { id: "https", name: "HTTPS 代理", kind: "网络", detail: c.https_proxy ? "已配置" : "未配置" },
    ]
    return {
      rows,
      advanced: advancedSource(c, tools),
      context: projectContext(context),
      effectiveStrategy: c.effective_context_strategy,
      memoryMissing: c.memory == null,
    }
  }
  async function inventory(): Promise<Snapshot> {
    const [providers, vars] = await Promise.all([
      call<{ instances: Provider[] }>("bamboo/settings/provider-instances"),
      env(),
    ])
    return {
      rows: [
        ...providers.instances.map(({ id, label, type }) => ({
          id: "provider:" + id,
          name: label || id,
          kind: "提供商",
          detail: id + " · " + type,
          pick: true,
        })),
        ...vars.rows.map((v) => ({
          id: "env:" + v.name,
          name: v.name,
          kind: "环境变量",
          detail: "仅名称 · " + v.kind,
          pick: true,
        })),
      ],
    }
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
  async function sessionDetail(id: string) {
    if (!id || id === "." || id === ".." || /[\\/]/.test(id)) return null
    const result = await optional<SessionDetail>("metrics/sessions/" + encodeURIComponent(id))
    return result?.session?.session_id === id &&
      Array.isArray(result.rounds) &&
      result.rounds.every((r) => r?.session_id === id && Array.isArray(r.tool_calls))
      ? result
      : null
  }
  async function metrics(days: number, end = new Date().toISOString().slice(0, 10)): Promise<Snapshot> {
    if (!Number.isInteger(days) || days < 1 || days > 365 || !/^\d{4}-\d\d-\d\d$/.test(end)) throw Error()
    const first = new Date(end)
    first.setUTCDate(first.getUTCDate() - days + 1)
    const start = first.toISOString().slice(0, 10)
    const date = "?start_date=" + start + "&end_date=" + end
    const [summary, models, sessions, trend, usage, endpoints, requests, memories] = await Promise.all([
      optional<UnifiedSummary>("metrics/v2/summary" + date),
      optional<ModelMetrics[]>("metrics/by-model" + date),
      optional<SessionMetrics[]>("metrics/sessions" + date + "&limit=100"),
      optional<UnifiedTimelinePoint[]>("metrics/v2/timeline?days=" + days + "&end_date=" + end),
      optional<MetricsUsageBreakdownResponse>("metrics/usage-breakdown" + date),
      optional<ForwardEndpointMetrics[]>("metrics/forward/by-endpoint" + date),
      optional<ForwardRequestMetrics[]>("metrics/forward/requests" + date + "&limit=50"),
      optional<MemoryTimelinePoint[]>("metrics/memory/timeline?days=" + days + "&end_date=" + end),
    ])
    const chat = summary?.chat || (await optional<MetricsSummary>("metrics/summary" + date))
    if (!chat && !models && !sessions && !trend && !usage && !endpoints && !requests && !memories) throw Error()
    const combined = summary?.combined
    const stats = combined
      ? "总计 " +
        count(combined.total_tokens) +
        " tokens   ·   " +
        count(combined.total_requests) +
        " 次请求   ·   " +
        count(combined.total_errors) +
        " 次错误"
      : chat
        ? "聊天 " +
          count(chat.total_tokens?.total_tokens) +
          " tokens   ·   " +
          count(chat.total_sessions) +
          " 个会话   ·   " +
          count(chat.total_tool_calls) +
          " 次工具调用"
        : ""
    const rows: Line[] = []
    if (chat)
      rows.push({
        id: "chat",
        kind: "概览",
        name: "聊天",
        detail:
          "输入 " +
          count(chat.total_tokens?.prompt_tokens) +
          " · 输出 " +
          count(chat.total_tokens?.completion_tokens) +
          " · 压缩节省 " +
          count(chat.total_tokens_saved) +
          " tokens",
      })
    for (const m of models || [])
      rows.push({
        id: "model:" + m.model,
        name: m.model,
        kind: "模型",
        detail:
          count(m.tokens?.total_tokens) +
          " tokens · " +
          count(m.sessions) +
          " 个会话 · " +
          count(m.rounds) +
          " 轮 · " +
          count(m.tool_calls) +
          " 次工具调用",
      })
    for (const m of trend || [])
      rows.push({
        id: "day:" + m.date,
        name: m.date,
        kind: "每日趋势",
        detail: count(m.total_tokens) + " tokens · 聊天 " + count(m.chat_tokens) + " · 转发 " + count(m.forward_tokens),
      })
    if (usage) {
      rows.push({
        id: "usage",
        name: "工具调用",
        kind: "概览",
        detail:
          "内置 " +
          count(usage.core_tool_calls) +
          " · 技能 " +
          count(usage.skill_load_calls) +
          " · MCP " +
          count(usage.mcp_calls),
      })
      const rank = (kind: string, name: string, amount: number) =>
        rows.push({ id: kind + ":" + rows.length, name, kind, detail: count(amount) + " 次" })
      for (const item of usage.top_core_tools ?? []) rank("内置工具", item.name, item.count)
      for (const item of usage.top_skills ?? []) rank("技能调用", item.skill_id, item.count)
      for (const item of usage.top_mcp_servers ?? []) rank("MCP 服务", item.server_id, item.count)
      for (const item of usage.top_mcp_tools ?? [])
        rank("MCP 工具", item.server_id + " · " + item.tool_name, item.count)
    }
    const endpoint = (name: string) => (/^\/[a-zA-Z0-9_./-]+$/.test(name) ? name : "其他转发端点")
    for (const record of endpoints ?? [])
      rows.push({
        id: "endpoint:" + rows.length,
        kind: "转发端点",
        name: endpoint(record.endpoint),
        detail:
          count(record.requests) +
          " 次请求 · 失败 " +
          count(record.failed) +
          " · " +
          count(record.tokens?.total_tokens) +
          " tokens",
      })
    for (const record of requests ?? [])
      rows.push({
        id: "forward:" + rows.length,
        kind: "转发请求",
        name: record.model + " · " + endpoint(record.endpoint),
        detail:
          record.started_at +
          " · HTTP " +
          count(record.status_code) +
          " · " +
          count(record.token_usage?.total_tokens) +
          " tokens · " +
          count(record.duration_ms) +
          " ms",
      })
    for (const record of memories ?? [])
      rows.push({
        id: "memory:" + rows.length,
        kind: "记忆趋势",
        name: record.label,
        detail:
          "新增 " +
          count(record.created_memories) +
          " · 更新 " +
          count(record.updated_memories) +
          " · 共 " +
          count(record.total_memories) +
          " 条",
      })
    for (const s of sessions || [])
      rows.push({
        id: "s:" + s.session_id,
        name: s.model + " · " + (status[s.status] || "未知"),
        kind: "会话",
        detail:
          s.session_id +
          " · " +
          count(s.total_token_usage?.total_tokens) +
          " tokens · " +
          count(s.total_rounds) +
          " 轮",
      })
    return {
      rows,
      metrics: {
        start,
        end,
        updated: Date.now(),
        summary,
        chat,
        models,
        sessions,
        trend,
        usage,
        endpoints,
        memories,
        requestsAvailable: Array.isArray(requests),
      },
      stats,
      warning:
        !combined || !models || !sessions || !trend || !usage || !endpoints || !requests || !memories
          ? "部分指标不可用，仅显示已返回的数据。"
          : "",
    }
  }
  async function load(tab: string, days: number, end?: string) {
    switch (tab) {
      case "env":
        return env()
      case "clusters":
        return clusters()
      case "config-share":
        return inventory()
      case "notifications":
        return notifications()
      case "metrics":
        return metrics(days, end)
      case "system":
        return system()
      default:
        throw Error()
    }
  }
  async function setting(view: Snapshot, id: string, next: string | boolean) {
    if (view.prefs) {
      const fresh = await preferenceData()
      if (
        !Object.hasOwn(preferences, id) ||
        Object.keys(preferences).some((k) => fresh[k as keyof Preferences] !== view.prefs?.[k as keyof Preferences])
      )
        throw Error("conflict")
      await call(prefPath, "PUT", { ...fresh, [id]: next })
      return
    }
    const prev = view.rows.find((r) => r.id === id)?.checked
    if (id === "context") {
      if (
        typeof next !== "string" ||
        !strategies.some((choice) => choice.value === next) ||
        (next === "state_first" && !supportsStateFirst)
      )
        throw Error()
      await call(sections + "core", "PATCH", contextEdit(view.context, next))
    } else if (prev !== undefined && (id === "image" || id === "dream")) {
      const shape = (enabled: boolean) =>
        id === "image" ? { image_fallback: { enabled } } : { auto_dream_enabled: enabled }
      await call(sections + (id === "image" ? "hooks" : "memory"), "PATCH", {
        base: id === "dream" && view.memoryMissing ? null : shape(prev),
        changes: shape(Boolean(next)),
      })
    } else throw Error()
  }
  async function limit(view: Snapshot, id: string, value: number | null) {
    const previous = view.rows.find((r) => r.id === id)?.numeric
    if (previous === undefined || value === previous) throw Error()
    if (Object.hasOwn(subagentFields, id)) {
      await call(sections + "subagents", "PATCH", { base: { [id]: previous }, changes: { [id]: value } })
    } else if (Object.hasOwn(streamFields, id) && value !== null) {
      await call(sections + "core", "PATCH", {
        base: { stream_timeout: { [id]: previous } },
        changes: { stream_timeout: { [id]: value } },
      })
    } else if (id === "auto_dream_interval_secs" && value !== null && value >= 60) {
      await call(sections + "memory", "PATCH", {
        base: view.memoryMissing ? null : { [id]: previous },
        changes: { [id]: value },
      })
    } else throw Error()
  }
  async function variable(rev: number, name: string, value: string, secret: boolean) {
    await call(envPath, "POST", {
      expected_revision: rev,
      name,
      secret,
      description: descriptions.get(name),
      ...(secret ? { credential_change: { action: "replace", value } } : { value }),
    })
  }
  async function remove(rev: number, name: string) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw Error()
    await call(envPath + "/" + encodeURIComponent(name) + "?expected_revision=" + rev, "DELETE")
  }
  // Only project counts into the preview. Never display server origins or credential material.
  async function preview(share_string: string, expected?: string[]) {
    if (!share_string.startsWith("BAMBOO-SHARE:1:") || new TextEncoder().encode(share_string).length > 1048576)
      throw Error()
    type Entry = { conflict: boolean }
    type Preview = {
      contains_secrets: boolean
      providers: (Entry & { id: string; has_api_key: boolean; has_base_url: boolean })[]
      env: (Entry & { name: string; has_value: boolean })[]
      scenarios: Entry[]
      subagent_models: Entry[]
    }
    const { preview: p } = await call<{ preview: Preview }>(share + "preview", "POST", { share_string })
    const groups = [p.providers, p.env, p.scenarios, p.subagent_models]
    if (
      groups.some(
        (group) =>
          !Array.isArray(group) || group.length > 256 || group.some((item) => typeof item.conflict !== "boolean"),
      ) ||
      typeof p.contains_secrets !== "boolean"
    )
      throw Error()
    if (expected) {
      const keys = new Set([
        ...p.providers.map((item) => "provider:" + item.id),
        ...p.env.map((item) => "env:" + item.name),
      ])
      if (
        p.contains_secrets ||
        p.providers.some((item) => item.has_api_key !== false || item.has_base_url !== false) ||
        p.env.some((item) => item.has_value !== false) ||
        p.scenarios.length ||
        p.subagent_models.length ||
        keys.size !== expected.length ||
        expected.some((key) => !keys.has(key))
      )
        throw Error()
    }
  }
  async function exportShare(ids: string[]) {
    const providers = ids.filter((id) => id.startsWith("provider:")).map((id) => id.slice(9))
    const env = Object.fromEntries(ids.filter((id) => id.startsWith("env:")).map((id) => [id.slice(4), false]))
    const { share_string } = await call<{ share_string: string }>(share + "export", "POST", {
      selection: { providers, env, provider_base_urls: [], provider_api_keys: [], scenarios: [], subagent_models: [] },
      include_secrets: false,
    })
    await preview(share_string, ids)
    return share_string
  }
  return { load, sweep, sessionDetail, limit, setting, variable, remove, exportShare }
}
