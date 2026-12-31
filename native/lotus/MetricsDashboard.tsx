import { Button, Modal, SelectField, TextField } from "../lotus-kit"
import { Scroll, Text, View, cleanup, computed, effect, signal, token, untracked, windowSize } from "nsh"
import type { SessionDetail, SessionMetrics, ThresholdSweep } from "../../src/services/metrics/types"
import type { MetricData, runtimeService } from "./RuntimeService"
import { MetricOverview } from "./MetricOverview"
import { amount, endpoint, stamp as timestamp, status } from "./MetricRows"
import { runtimeKind } from "./locales/runtime"
import { text, localize as l } from "./preferences"
import { Bars, Panel, Trend, colors, exact, muted, percent } from "./MetricCharts"

type Metrics = ReturnType<typeof runtimeService>
const shortDate = (date: Date) => date.toISOString().slice(0, 10)
const day = 86400000
function inputDate(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return NaN
  const n = Date.parse(value)
  return Number.isFinite(n) && shortDate(new Date(n)) === value ? n : NaN
}
export function MetricRange(p: {
  days: number
  end?: string
  loadedEnd?: string
  busy: boolean
  apply: (v: { days: number; end: string }) => void
}) {
  const draft = signal<{ start: string; end: string } | null>(null)
  // A user changing the period discards edits. A timer moving the calendar
  // forward only updates dates that are still following the selected period.
  const period = computed(() => p.days + "|" + (p.end ?? ""))
  effect(() => {
    period()
    draft.set(null)
  })
  const last = computed(() => p.end ?? p.loadedEnd ?? shortDate(new Date()))
  const start = () => draft()?.start ?? shortDate(new Date(Date.parse(last()) - (p.days - 1) * day))
  const end = () => draft()?.end ?? last()
  const days = () => (inputDate(end()) - inputDate(start())) / day + 1
  const valid = () => days() >= 1
  return (
    <View class="gap-1.5">
      <View class="flex-row flex-wrap items-center gap-2">
        <TextField
          variant="compact"
          class="h-8 w-[118px] px-2 text-xs"
          testID="metric-start"
          accessibilityLabel={text("start_date_76050649")}
          placeholder="YYYY-MM-DD"
          value={start()}
          onChange={(e) => draft.set({ start: e.value, end: end() })}
        />
        <Text class={muted}>–</Text>
        <TextField
          variant="compact"
          class="h-8 w-[118px] px-2 text-xs"
          testID="metric-end"
          accessibilityLabel={text("end_date_895cd52f")}
          placeholder="YYYY-MM-DD"
          value={end()}
          onChange={(e) => draft.set({ start: start(), end: e.value })}
        />
        <Button
          compact
          id="metric-apply"
          label={text("metrics_apply")}
          disabled={!valid() || p.busy}
          onPress={() => {
            if (valid()) {
              p.apply({ days: days(), end: end() })
              draft.set(null)
            }
          }}
        />
      </View>
      <If when={!valid()}>
        <Text class="text-xs text-destructive">{Number.isFinite(days()) ? text("metrics_date_order") :
          l("请填写有效的起止日期。", "Choose valid start and end dates.", "請輸入有效的開始與結束日期。",
            "正しい開始日と終了日を指定してください。", "Choisissez des dates valides.", "मान्य आरंभ और समाप्ति तिथियाँ चुनें।")}</Text>
      </If>
    </View>
  )
}

function Sweep(p: { data: MetricData; load: Metrics["sweep"] }) {
  const result = signal<ThresholdSweep | null | undefined>(undefined),
    selected = signal("")
  let seq = 0
  cleanup(() => {
    seq++
  })
  effect(() => {
    const { start, end, updated } = p.data
    if (!updated) return
    const guard = ++seq
    void p.load(start, end).then((report) => {
      if (guard === seq) result.set(report)
    })
  })
  const groups = computed(() => [...(result()?.groups ?? [])].sort((a, b) => b.rounds - a.rounds))
  const key = (v: ThresholdSweep["groups"][number]) => JSON.stringify([v.model, v.provider, v.windowTokens])
  const current = computed(() => groups().find((g) => key(g) === selected()) ?? groups()[0])
  const verdict = computed(() => {
    const rec = current()?.recommendation
    if (!rec || rec.kind !== "band") {
      const reason = () => {
        switch (rec?.reason) {
          case "observed truncation or budget overflow":
            return text("sweep_overflow")
          case "current trigger is below the measured reset prompt":
            return text("sweep_current_low")
          case "no candidate exceeds the measured reset prompt":
            return text("sweep_all_low")
          case "no candidate exceeds the configured target ratio":
            return text("sweep_target")
          case "requires ten rounds, three measured compactions and positive prompt growth":
            return text("sweep_minimum")
          default:
            return text("sweep_no_estimate")
        }
      }
      return text("sweep_insufficient") + " · " + reason()
    }
    return (
      l("当前 ", "Current ", "目前 ", "現在 ", "Actuel ", "वर्तमान ") +
      percent(current().currentTriggerRatio * 100) +
      l(" · 最低成本区间 ", " · Lowest cost range ", " · 最低成本區間 ", " · 最低コスト範囲 ", " · Plage de coût minimal ", " · न्यूनतम लागत सीमा ") +
      percent(rec.band.fromRatio * 100) +
      " – " +
      percent(rec.band.toRatio * 100) +
      l(" · 预计最多节省 ", " · Estimated savings up to ", " · 預計最多節省 ", " · 最大削減見込み ", " · Économie estimée jusqu’à ", " · अनुमानित अधिकतम बचत ") +
      percent(Math.max(0, rec.savingVsCurrentPercent))
    )
  })
  return (
    <Panel
      title={text("sweep_title") + " · " + text("sweep_read_only")}
      available={true}
      empty={result() === undefined ? text("loading_4927a53b") : !result() ? text("sweep_unavailable") : undefined}
    >
      <If when={!!current()} else={<Text class={muted}>{text("sweep_empty")}</Text>}>
        <SelectField
          id="metric-sweep"
          label={text("sweep_group")}
          compact
          options={groups().map((g) => ({
            value: key(g),
            label: g.provider + " · " + g.model + " · " + exact(g.windowTokens),
          }))}
          value={current() ? key(current()) : ""}
          onChange={selected.set}
        />
        <Text class={muted}>
          {amount("sweep_sample", current()?.rounds, current()?.epochs) + " · " + amount("sweep_peak", current()?.observedTriggerTokens)}
        </Text>
        <Text class="text-sm font-medium text-foreground">{verdict()}</Text>
        <If when={current()?.recommendation.kind === "band"}>
          <View class="gap-1 rounded-lg border border-border p-2">
            <Text class={muted}>{[text("sweep_ratio"), text("sweep_trigger"), text("sweep_compactions"), text("sweep_delta")].join(" · ")}</Text>
            <Each of={current()?.candidates ?? []} key={(_, i) => i}>
              {(r) => {
                const best = () => {
                  const rec = current()?.recommendation
                  return rec?.kind === "band" && rec.bestRatio === r().triggerRatio
                }
                return (
                  <Text class={best() ? "text-xs font-semibold text-foreground" : muted}>
                    {[
                      percent(r().triggerRatio * 100),
                      exact(r().triggerTokens),
                      exact(r().expectedCompactions),
                      percent(r().deltaVsCurrentPercent),
                      best()
                        ? text("sweep_best")
                        : r().triggerRatio === current()?.currentTriggerRatio
                          ? text("sweep_current")
                          : "",
                    ]
                      .filter(Boolean)
                      .join("   ·   ")}
                  </Text>
                )
              }}
            </Each>
          </View>
        </If>
        <Text class={muted}>
          {text("sweep_assumptions")
            .replace("{{v0}}", exact(result()?.assumptions.cacheReadMultiplier))
            .replace("{{v1}}", exact(result()?.assumptions.cacheWriteMultiplier))
            .replace("{{v2}}", exact(result()?.assumptions.outputMultiplier))}
        </Text>
      </If>
      <If when={!!(result()?.excluded.callsWithoutEpoch || result()?.excluded.rowsWithoutWindow)}>
        <Text class={muted}>
          {text("sweep_excluded")
            .replace("{{v0}}", exact(result()?.excluded.callsWithoutEpoch))
            .replace("{{v1}}", exact(result()?.excluded.rowsWithoutWindow))}
        </Text>
      </If>
      <If
        when={
          !!(
            result()?.excluded.rowsWithoutPrompt ||
            result()?.excluded.incompleteIdentity ||
            result()?.excluded.retrievalWindowCalls
          )
        }
      >
        <Text class={muted}>
          {text("sweep_other_exclusions")
            .replace("{{v0}}", exact(result()?.excluded.rowsWithoutPrompt))
            .replace("{{v1}}", exact(result()?.excluded.incompleteIdentity))
            .replace("{{v2}}", exact(result()?.excluded.retrievalWindowCalls))}
        </Text>
      </If>
      <If when={result()?.localUsageLoggingEnabled === false}>
        <Text class={muted}>{text("sweep_logging_off")}</Text>
      </If>
      <Text class={muted}>
        {(result()?.stale ? text("sweep_stale") + " · " : "") +
          text("sweep_scanned").replace("{{v0}}", timestamp(result()?.scannedAt)) +
          " · " +
          text("sweep_no_changes")}
      </Text>
    </Panel>
  )
}

const reason = (key: string) => {
  switch (key.replace(/_mismatch$/, "")) {
    case "message_count":
      return text("message_count_e78985bc")
    case "last_message_id":
      return text("last_message_208b7165")
    case "pending_question":
      return text("questions_awaiting_response_61c1d336")
    default:
      return key.replaceAll("_", " ")
  }
}
export function MetricsDashboard(p: {
  data: MetricData
  scope: Metrics["scope"]
  sweep: Metrics["sweep"]
  inspect: (row: SessionMetrics) => void
}) {
  const calls = signal(false)
  const callsByModel = computed(() => (p.data.models ?? []).map(m => ({
    name: m.model || text("metrics_unknown_model"), value: m.tool_calls,
    detail: amount("sessions_4e5cc041", m.sessions),
  })))
  const tools = computed(() => {
    const u = p.data.usage
    return [
      { name: runtimeKind("coreTool"), value: u?.core_tool_calls ?? NaN },
      { name: runtimeKind("skill"), value: u?.skill_load_calls ?? NaN },
      { name: "MCP", value: u?.mcp_calls ?? NaN },
    ]
  })
  const sections = computed(() => {
    const u = p.data.usage
    return [
      { title: runtimeKind("coreTool"), rows: u?.top_core_tools?.map((t) => ({ name: t.name, value: t.count })) ?? [] },
      { title: runtimeKind("skill"), rows: u?.top_skills?.map((t) => ({ name: t.skill_id, value: t.count })) ?? [] },
      { title: runtimeKind("mcpServer"), rows: u?.top_mcp_servers?.map((t) => ({ name: t.server_id, value: t.count })) ?? [] },
      {
        title: runtimeKind("mcpTool"),
        rows: u?.top_mcp_tools?.map((t) => ({ name: t.server_id + " · " + t.tool_name, value: t.count })) ?? [],
      },
    ].filter((v) => v.rows.length)
  })
  const endpoints = computed(() => (p.data.endpoints ?? []).map(row => ({
    name: endpoint(row.endpoint), value: row.requests, success: row.successful, failure: row.failed,
    detail: [text("successful_053461ce") + " " + exact(row.successful), text("failed_28384d7a") + " " + exact(row.failed),
      ...(row.avg_duration_ms != null ? [text("metrics_avg_duration") + " " + exact(row.avg_duration_ms) + " ms"] : []),
    ].join(" · "),
  })))
  const mismatches = computed(() =>
    Object.entries(p.data.chat?.sync_mismatch_breakdown ?? {}).map(([k, value]) => ({ name: reason(k), value })),
  )
  return (
    <View class="gap-4" testID="metric-dashboard">
      <Text class={muted}>{p.data.start + " – " + p.data.end + " (UTC) · " +
        text("metrics_updated").replace("{{v0}}", new Date(p.data.updated).toLocaleTimeString()) + " · " +
        text("refreshes_every_30_seconds_while_visible_e02cda1f")}</Text>
      <If when={Date.parse(p.data.end) - Date.parse(p.data.start) >= 365 * day}>
        <Text class={muted}>{text("metrics_timeline_limit")}</Text>
      </If>
      <MetricOverview data={p.data} scope={p.scope} inspect={p.inspect} />
      <If when={!!p.data.models?.length}>
        <Button id="metric-calls" label={text("metrics_calls_by_model")} onPress={() => calls.set(!calls())} />
        <If when={calls()}><Bars id="calls" items={callsByModel()} /></If>
      </If>
      <Panel title={text("usage_breakdown_38f4c70c")} available={!!p.data.usage}>
        <Bars id="usage" items={tools()} color={colors[1]} />
        <Text class={muted}>
          {text("metrics_sessions") + " · " + runtimeKind("skill") + " " +
            exact(p.data.usage?.sessions_with_skill_loads) +
            " · MCP " +
            exact(p.data.usage?.sessions_with_mcp_calls)}
        </Text>
        <If when={!sections().length}>
          <Text class={muted}>{text("no_tool_skill_or_mcp_usage_records_in_this_range_47e6bd78")}</Text>
        </If>
        <Each of={sections()} key={(s) => s.title}>
          {(s) => (
            <View class="gap-2 border-t border-border pt-2">
              <Text class="text-sm font-medium text-foreground">{s().title}</Text>
              <Bars id={s().title} max={5} items={s().rows} color={colors[2]} />
            </View>
          )}
        </Each>
      </Panel>
      <Sweep data={p.data} load={p.sweep} />
      <Panel
        title={text("forward_endpoint_distribution_by_requests_afb001e2")}
        available={!!p.data.endpoints}
        empty={!endpoints().length ? text("no_forward_requests_in_this_range_78b60c7c") : undefined}
      >
        <Bars id="endpoints" items={endpoints()} color={colors[1]} />
      </Panel>
      <Panel
        title={text("sync_mismatch_distribution_by_reason_4fc1c9b5")}
        available={!!p.data.chat}
        empty={!mismatches().length ? text("no_sync_mismatch_records_in_this_range_c3dd8efd") : undefined}
      >
        <Bars id="sync" items={mismatches()} color={token("destructive")} />
      </Panel>
      <Trend
        id="memory"
        memory
        title={text("metrics_memory_trend")}
        columns={[
          text("total_memories_cfd0f732"),
          text("created_memories_ec5500c1"),
          text("updated_memories_2f282ad5"),
        ]}
        points={
          p.data.memories?.map((r) => ({
            label: r.label,
            values: [r.total_memories, r.created_memories, r.updated_memories],
          })) ?? null
        }
        empty={text("no_memory_trend_available_bae93929")}
      />
    </View>
  )
}

export function MetricSession(p: { id: string; row?: SessionMetrics; read: Metrics["sessionDetail"]; close: () => void }) {
  const detail = signal<SessionDetail | null | undefined>(undefined),
    limit = signal(25)
  let live = true
  cleanup(() => {
    live = false
  })
  untracked(
    () =>
      void p.read(p.id, p.row?.started_at).then((value) => {
        if (live) detail.set(value)
      }),
  )
  const s = () => detail()?.session ?? p.row
  return (
    <Modal title={text("metrics_session_detail")} width={620} action={text("done_c0b3fbff")} cancel={p.close} confirm={p.close}>
      <Scroll class="shrink" style={{ maxHeight: Math.max(120, windowSize().height - 210) }}>
        <View class="gap-3">
          <Text class="text-sm font-medium text-foreground">{p.id}</Text>
          <If when={!!s()}>
            <Text class={muted}>{status(s()!) + " · " + text("message_count_e78985bc") + " " + exact(s()?.message_count) + " · " + amount("metrics_rounds", s()?.total_rounds)}</Text>
            <Text class={muted}>{text("metrics_total_tokens") + " " + exact(s()?.total_token_usage?.total_tokens) + " · " + text("tool_calls_a8ca3c13") + " " + exact(s()?.tool_call_count)}</Text>
            <Each of={Object.entries(s()?.tool_breakdown ?? {}).sort((a,b) => b[1] - a[1])} key={r => r[0]}>
              {r => <Text class={muted}>{r()[0] + " · " + exact(r()[1])}</Text>}
            </Each>
          </If>
          <If
            when={!!detail()}
            else={<Text class={muted}>{detail() === null ? text("metrics_data_unavailable") : text("loading_4927a53b")}</Text>}
          >
            <Text class={muted}>
              {s()?.model + " · " + timestamp(s()?.started_at) + " · " + exact(s()?.duration_ms) + " ms"}
            </Text>
            <Text class={muted}>
              {text("metrics_input") + " " +
                exact(s()?.total_token_usage?.prompt_tokens) +
                " · " + text("metrics_output") + " " +
                exact(s()?.total_token_usage?.completion_tokens) +
                " · " + text("tokens_saved_by_compression_78843369") + " " +
                exact(s()?.total_tokens_saved) +
                " tokens"}
            </Text>
            <If when={!!detail()?.prefix_cache_usage}>
              <Text class={muted}>
                {l("缓存读取 ", "Cache reads ", "快取讀取 ", "キャッシュ読み取り ", "Lecture du cache ", "कैश रीड ") +
                  exact(detail()?.prefix_cache_usage?.cache_read_input_tokens) +
                  " / " +
                  exact(detail()?.prefix_cache_usage?.input_tokens) +
                  " tokens"}
              </Text>
            </If>
            <Each of={detail()?.rounds.slice(0, limit()) ?? []} key={(_, i) => i}>
              {(r, i) => (
                <View class="gap-1 border-t border-border py-2">
                  <Text class="text-sm font-medium text-foreground">
                    {text("round_4890584b") + " " + (i() + 1) + " · " + r().model + " · " + r().status}
                  </Text>
                  <Text class={muted}>
                    {timestamp(r().started_at) +
                      " · " +
                      exact(r().duration_ms) +
                      " ms · " +
                      exact(r().token_usage?.total_tokens) +
                      " tokens"}
                  </Text>
                  <Each of={r().tool_calls} key={(_, i) => i}>
                    {(t) => (
                      <Text class={muted}>
                        {t().tool_name +
                          " · " +
                          (t().success === true ? text("successful_053461ce") : t().success === false ? text("failed_28384d7a") : "—") +
                          " · " +
                          exact(t().duration_ms) +
                          " ms"}
                      </Text>
                    )}
                  </Each>
                </View>
              )}
            </Each>
            <If when={(detail()?.rounds.length ?? 0) > limit()}>
              <Button id="metric-more-rounds" label={l("更多轮次", "More rounds", "更多輪次", "さらに表示", "Plus de tours", "और चक्र")} onPress={() => limit.set(limit() + 25)} />
            </If>
          </If>
        </View>
      </Scroll>
    </Modal>
  )
}
