import { Scroll, Text, View, cleanup, computed, effect, signal, token, untracked, windowSize } from "nsh"
import { Input } from "nsh/base"
import type { SessionDetail, ThresholdSweep } from "../../src/services/metrics/types"
import type { MetricData, Line, runtimeService } from "./RuntimeService"
import { text } from "./preferences"
import { SelectField } from "./SelectField"
import { Button, Modal } from "./ui"
import { Bars, Panel, Trend, colors, exact, muted, percent } from "./MetricCharts"

type Metrics = ReturnType<typeof runtimeService>
const timestamp = (v?: string | null) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString() : "—")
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
  busy: boolean
  apply: (v: { days: number; end: string }) => void
}) {
  const start = signal(""),
    end = signal("")
  effect(() => {
    const last = p.end || shortDate(new Date())
    start.set(shortDate(new Date(Date.parse(last) - (p.days - 1) * day)))
    end.set(last)
  })
  const days = () => (inputDate(end()) - inputDate(start())) / day + 1
  const valid = () => days() >= 1 && days() <= 365
  const field = "h-8 w-[118px] rounded-lg border border-input bg-background px-2 text-xs text-foreground"
  return (
    <View class="gap-1.5">
      <View class="flex-row flex-wrap items-center gap-2">
        <Input
          class={field}
          testID="metric-start"
          accessibilityLabel={text("start_date_76050649")}
          placeholder="YYYY-MM-DD"
          value={start()}
          onChange={(e) => start.set(e.value)}
        />
        <Text class={muted}>至</Text>
        <Input
          class={field}
          testID="metric-end"
          accessibilityLabel={text("end_date_895cd52f")}
          placeholder="YYYY-MM-DD"
          value={end()}
          onChange={(e) => end.set(e.value)}
        />
        <Button
          compact
          id="metric-apply"
          label="应用日期"
          disabled={!valid() || p.busy}
          onPress={() => {
            if (valid()) p.apply({ days: days(), end: end() })
          }}
        />
      </View>
      <If when={!valid()}>
        <Text class="text-xs text-destructive">请填写有效的起止日期，范围为 1 至 365 天。</Text>
      </If>
    </View>
  )
}

function Overview(p: { data: MetricData }) {
  const stats = computed(() => {
    const { summary, chat } = p.data
    const total = summary?.combined,
      forward = summary?.forward,
      memory = summary?.memory
    return [
      [
        text("total_requests_ddde16f8"),
        exact(total?.total_requests),
        "会话 " + exact(chat?.total_sessions) + " · 转发 " + exact(forward?.total_requests),
      ],
      [text("total_tokens_660bf040"), exact(total?.total_tokens), "聊天 " + exact(chat?.total_tokens?.total_tokens)],
      [text("success_rate_47d2ca13"), percent(total?.success_rate), "失败或取消 " + exact(total?.total_errors)],
      [text("active_sessions_1bd6d27c"), exact(chat?.active_sessions), "已完成 " + exact(chat?.completed_sessions)],
      [
        text("tool_calls_a8ca3c13"),
        exact(chat?.total_tool_calls),
        "缓存输出 " + exact(chat?.prompt_cached_tool_outputs),
      ],
      [
        text("tokens_saved_by_compression_78843369"),
        exact(chat?.total_tokens_saved),
        "压缩 " + exact(chat?.total_compression_events) + " 次",
      ],
      [text("forward_requests_549199b5"), exact(forward?.total_requests), "失败 " + exact(forward?.failed_requests)],
      [
        text("memory_entries_1c21bf72"),
        exact(memory?.total_memories),
        "待清理 " + exact(memory?.stale_candidate_count),
      ],
    ]
  })
  return (
    <Panel title={text("overview_a33db573")} available={!!p.data.summary || !!p.data.chat}>
      <View class="flex-row flex-wrap gap-2">
        <Each of={stats()} key={(s) => s[0]}>
          {(s) => (
            <View
              class="min-w-0 grow gap-1 rounded-lg border border-border p-2.5"
              style={{ flexBasis: windowSize().width >= 1080 ? "23%" : "45%" }}
            >
              <Text class="text-lg font-semibold text-foreground">{s()[1]}</Text>
              <Text class={muted}>{s()[0]}</Text>
              <Text class="text-[11px] text-muted-foreground">{s()[2]}</Text>
            </View>
          )}
        </Each>
      </View>
      <Text class={muted}>
        {"聊天输入 " +
          exact(p.data.chat?.total_tokens?.prompt_tokens) +
          " · 输出 " +
          exact(p.data.chat?.total_tokens?.completion_tokens) +
          "   /   转发输入 " +
          exact(p.data.summary?.forward?.total_tokens?.prompt_tokens) +
          " · 输出 " +
          exact(p.data.summary?.forward?.total_tokens?.completion_tokens)}
      </Text>
    </Panel>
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
      "当前 " +
      percent(current().currentTriggerRatio * 100) +
      " · 最低成本区间 " +
      percent(rec.band.fromRatio * 100) +
      " – " +
      percent(rec.band.toRatio * 100) +
      " · 预计最多节省 " +
      percent(Math.max(0, rec.savingVsCurrentPercent))
    )
  })
  return (
    <Panel
      title={text("sweep_title") + " · " + text("sweep_read_only")}
      available={true}
      empty={result() === undefined ? "正在分析…" : !result() ? text("sweep_unavailable") : undefined}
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
          {"样本 " +
            exact(current()?.rounds) +
            " 轮 · " +
            exact(current()?.epochs) +
            " 个上下文周期 · 峰值中位数 " +
            exact(current()?.observedTriggerTokens) +
            " token"}
        </Text>
        <Text class="text-sm font-medium text-foreground">{verdict()}</Text>
        <If when={current()?.recommendation.kind === "band"}>
          <View class="gap-1 rounded-lg border border-border p-2">
            <Text class={muted}>阈值 · 触发点 (token) · 预计压缩次数 · 成本相对当前值</Text>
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
          "扫描于 " +
          timestamp(result()?.scannedAt) +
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
  rows: Line[]
  sweep: Metrics["sweep"]
  inspect: (id: string) => void
}) {
  const models = computed(() =>
    (p.data.models ?? []).map((m) => ({
      name: m.model,
      value: m.tokens?.total_tokens,
      detail: exact(m.sessions) + " 会话",
    })),
  )
  const tools = computed(() => {
    const u = p.data.usage
    return [
      { name: "内置工具", value: u?.core_tool_calls ?? NaN },
      { name: "技能调用", value: u?.skill_load_calls ?? NaN },
      { name: "MCP", value: u?.mcp_calls ?? NaN },
    ]
  })
  const sections = computed(() => {
    const u = p.data.usage
    return [
      { title: "内置工具", rows: u?.top_core_tools?.map((t) => ({ name: t.name, value: t.count })) ?? [] },
      { title: "技能", rows: u?.top_skills?.map((t) => ({ name: t.skill_id, value: t.count })) ?? [] },
      { title: "MCP 服务", rows: u?.top_mcp_servers?.map((t) => ({ name: t.server_id, value: t.count })) ?? [] },
      {
        title: "MCP 工具",
        rows: u?.top_mcp_tools?.map((t) => ({ name: t.server_id + " · " + t.tool_name, value: t.count })) ?? [],
      },
    ].filter((v) => v.rows.length)
  })
  const endpoints = computed(() =>
    p.rows
      .filter((r) => r.kind === "转发端点")
      .map((r, i) => ({
        name: r.name,
        value: p.data.endpoints?.[i]?.requests ?? NaN,
        success: p.data.endpoints?.[i]?.successful,
        failure: p.data.endpoints?.[i]?.failed,
        detail:
          "成功 " +
          exact(p.data.endpoints?.[i]?.successful) +
          " · 失败 " +
          exact(p.data.endpoints?.[i]?.failed) +
          (p.data.endpoints?.[i]?.avg_duration_ms != null
            ? " · " + exact(p.data.endpoints?.[i]?.avg_duration_ms) + " ms"
            : ""),
      })),
  )
  const mismatches = computed(() =>
    Object.entries(p.data.chat?.sync_mismatch_breakdown ?? {}).map(([k, value]) => ({ name: reason(k), value })),
  )
  const requests = computed(() => p.rows.filter((r) => r.kind === "转发请求"))
  const sessions = computed(() => p.rows.filter((r) => r.kind === "会话"))
  const more = signal(false)
  return (
    <View class="gap-4" testID="metric-dashboard">
      <Text class={muted}>
        {p.data.start +
          " 至 " +
          p.data.end +
          " (UTC) · 每 30 秒刷新 · 更新于 " +
          new Date(p.data.updated).toLocaleTimeString()}
      </Text>
      <Overview data={p.data} />
      <Trend
        id="token"
        title="Token 趋势"
        columns={[text("session_tokens_17dc5fdb"), "Forward Tokens", "会话", "转发请求"]}
        points={
          p.data.trend?.map((r) => ({
            label: r.date,
            values: [r.chat_tokens, r.forward_tokens, r.chat_sessions, r.forward_requests],
          })) ?? null
        }
        empty={text("no_data_yet_497c8569")}
      />
      <Panel
        title={text("model_distribution_by_tokens_f7a6674f")}
        available={!!p.data.models}
        empty={!models().length ? text("no_model_usage_in_this_range_2b5f1863") : undefined}
      >
        <Bars id="models" items={models()} />
      </Panel>
      <Panel title={text("usage_breakdown_38f4c70c")} available={!!p.data.usage}>
        <Bars id="usage" items={tools()} color={colors[1]} />
        <Text class={muted}>
          {"使用技能的会话 " +
            exact(p.data.usage?.sessions_with_skill_loads) +
            " · 使用 MCP 的会话 " +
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
        title="记忆趋势"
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
      <Panel
        title="最近会话"
        available={!!p.data.sessions}
        empty={!sessions().length ? text("no_session_records_yet_8fae1d55") : undefined}
      >
        <Scroll class="max-h-72">
          <Each of={sessions().slice(0, more() ? 100 : 20)} key={(s) => s.id}>
            {(r, i) => (
              <View class="flex-row items-center gap-2 border-b border-border py-2">
                <View class="min-w-0 flex-1 gap-1">
                  <Text class="text-sm font-medium text-foreground">{r().name}</Text>
                  <Text class={muted}>{r().detail}</Text>
                  <Text class={muted}>
                    {timestamp(p.data.sessions?.[i()]?.started_at) +
                      " · " +
                      exact(p.data.sessions?.[i()]?.tool_call_count) +
                      " 个工具调用 · " +
                      exact(p.data.sessions?.[i()]?.duration_ms) +
                      " ms"}
                  </Text>
                </View>
                <Button compact id={"metric-session-" + i()} label="详情" onPress={() => p.inspect(r().id.slice(2))} />
              </View>
            )}
          </Each>
        </Scroll>
        <If when={sessions().length > 20}>
          <Button
            id="metrics-sessions"
            compact
            label={more() ? "收起" : "显示全部"}
            onPress={() => more.set(!more())}
          />
        </If>
      </Panel>
      <Panel
        title={text("recent_forward_requests_up_to_50_f23834e1")}
        available={p.data.requestsAvailable}
        empty={!requests().length ? text("no_forward_request_records_in_this_range_0ddae944") : undefined}
      >
        <Scroll class="max-h-72">
          <Each of={requests()} key={(r) => r.id}>
            {(r) => (
              <View class="gap-1 border-b border-border py-2">
                <Text class="text-sm text-foreground">{r().name}</Text>
                <Text class={muted}>{r().detail}</Text>
              </View>
            )}
          </Each>
        </Scroll>
      </Panel>
    </View>
  )
}

export function MetricSession(p: { id: string; read: Metrics["sessionDetail"]; close: () => void }) {
  const detail = signal<SessionDetail | null | undefined>(undefined),
    limit = signal(25)
  let live = true
  cleanup(() => {
    live = false
  })
  untracked(
    () =>
      void p.read(p.id).then((value) => {
        if (live) detail.set(value)
      }),
  )
  const s = () => detail()?.session
  return (
    <Modal title="会话指标" width={620} action="完成" cancel={p.close} confirm={p.close}>
      <Scroll class="shrink" style={{ maxHeight: Math.max(120, windowSize().height - 210) }}>
        <View class="gap-3">
          <Text class="text-sm font-medium text-foreground">{p.id}</Text>
          <If
            when={!!detail()}
            else={<Text class={muted}>{detail() === null ? text("metrics_data_unavailable") : "正在读取…"}</Text>}
          >
            <Text class={muted}>
              {s()?.model + " · " + timestamp(s()?.started_at) + " · " + exact(s()?.duration_ms) + " ms"}
            </Text>
            <Text class={muted}>
              {"输入 " +
                exact(s()?.total_token_usage?.prompt_tokens) +
                " · 输出 " +
                exact(s()?.total_token_usage?.completion_tokens) +
                " · 压缩节省 " +
                exact(s()?.total_tokens_saved) +
                " tokens"}
            </Text>
            <If when={!!detail()?.prefix_cache_usage}>
              <Text class={muted}>
                {"缓存读取 " +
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
                    {"第 " + (i() + 1) + " 轮 · " + r().model + " · " + r().status}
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
                          (t().success === true ? "成功" : t().success === false ? "失败" : "—") +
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
              <Button id="metric-more-rounds" label="更多轮次" onPress={() => limit.set(limit() + 25)} />
            </If>
          </If>
        </View>
      </Scroll>
    </Modal>
  )
}
