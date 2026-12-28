import { createMemo, For, Show } from "solid-js"
import type { MetricsUsageBreakdownResponse, ModelMetrics } from "@services/metrics"
import { createUiText } from "../../shell/uiText"
import { createMetricFormatters } from "./format"
import { ModelMark } from "./ModelMark"

interface UsageRow {
  category: string
  label: string
  detail?: string
  count: number
}

function CallTotals(props: { entries: { label: string; count: number; model?: string }[]; total: number }) {
  const { exact } = createMetricFormatters()
  return (
    <ul class="mx-calls">
      <For each={props.entries}>{(row) => (
        <li>
          <span title={row.label}>
            <Show when={row.model}>{(model) => <ModelMark model={model()} size={16} />}</Show>
            <span class="truncate">{row.label}</span>
          </span>
          <span class="mx-track">
            <span style={{ width: props.total ? Math.min(100, 100 * row.count / props.total) + "%" : "0%" }} />
          </span>
          <b>{exact(row.count)}</b>
        </li>
      )}</For>
    </ul>
  )
}

export function ToolTotals(props: { usage: MetricsUsageBreakdownResponse }) {
  const t = createUiText()
  const { exact, compact } = createMetricFormatters()
  const entries = createMemo(() => [
    { label: t("core_tools_a833e5af"), count: props.usage.core_tool_calls },
    { label: t("skill_loads_a0e4cc4e"), count: props.usage.skill_load_calls },
    { label: t("mcp_calls_c237aee5"), count: props.usage.mcp_calls },
  ])
  return (
    <>
      <div class="mb-2 flex flex-wrap items-baseline gap-x-3">
        <strong class="text-2xl font-semibold">{exact(props.usage.total_tool_calls)}</strong>
        <Show when={props.usage.total_sessions > 0}>
          <span class="text-xs text-muted-foreground">{t("metrics_per_session", {
            v0: compact(props.usage.total_tool_calls / props.usage.total_sessions),
          })}</span>
        </Show>
      </div>
      <CallTotals entries={entries()} total={props.usage.total_tool_calls} />
    </>
  )
}

export function CallsByModel(props: { models: ModelMetrics[] }) {
  const t = createUiText()
  const entries = createMemo(() => props.models.map((item) => ({
    label: item.model || t("metrics_unknown_model"), model: item.model, count: item.tool_calls,
  })).sort((a, b) => b.count - a.count))
  const total = createMemo(() => entries().reduce((sum, item) => sum + item.count, 0))
  return (
    <Show when={entries().length} fallback={<p class="mx-caption">{t("no_model_usage_in_this_range_2b5f1863")}</p>}>
      <CallTotals entries={entries()} total={total()} />
    </Show>
  )
}

export function UsageBreakdown(props: { usage: MetricsUsageBreakdownResponse }) {
  const t = createUiText()
  const { exact, share } = createMetricFormatters()
  const rows = createMemo<UsageRow[]>(() => [
    ...props.usage.top_core_tools.map((item) => ({
      category: t("core_tools_a833e5af"), label: item.name, count: item.count,
    })),
    ...props.usage.top_skills.map((item) => ({
      category: t("skills_99aea2f9"), label: item.skill_id, count: item.count,
    })),
    ...props.usage.top_mcp_tools.map((item) => ({
      category: "MCP", label: item.tool_name, detail: item.server_id, count: item.count,
    })),
  ])

  return (
    <Show when={rows().length} fallback={
      <p class="mx-caption">{t("no_tool_skill_or_mcp_usage_records_in_this_range_47e6bd78")}</p>
    }>
      <table class="mx-data mx-tool-table">
        <thead>
          <tr>
            <th>{t("name_d44e9b3d")}</th>
            <th>{t("category_0d12cbd6")}</th>
            <th>{t("count_05c518eb")}</th>
            <th>{t("share_cc87b27b")}</th>
          </tr>
        </thead>
        <tbody>
          <For each={rows()}>{(row) => (
            <tr>
              <td>{row.label}<Show when={row.detail}>{(detail) => <span class="ml-1 text-muted-foreground">({detail()})</span>}</Show></td>
              <td>{row.category}</td>
              <td>{exact(row.count)}</td>
              <td>{share(row.count, props.usage.total_tool_calls)}</td>
            </tr>
          )}</For>
        </tbody>
      </table>
    </Show>
  )
}
