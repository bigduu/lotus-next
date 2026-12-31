import { computed, signal, Text, View, windowSize } from "nsh"
import { Button, Modal, SelectField } from "../lotus-kit"
import type { SessionMetrics } from "../../src/services/metrics/types"
import { dailyUsage, type Metric } from "../../src/services/metrics/metricsRecord"
import { text as t, localize as l } from "./preferences"
import { metricFilters, metricSelection, type MetricFilters } from "./MetricFilters"
import type { MetricData, MetricScope } from "./MetricSource"
import { amount, exact, limits } from "./MetricRows"
import { Bars, Panel, Trend, muted, percent } from "./MetricCharts"
import { RecentRecords, SuccessDetails } from "./MetricRecords"

function ModelUsage(p: { filters: MetricFilters }) {
  const f = p.filters
  const ranked = computed(() => [...(f.models().rows ?? [])].sort(
    (a, b) => (b.tokens?.total_tokens ?? 0) - (a.tokens?.total_tokens ?? 0)))
  const total = computed(() => ranked().reduce((n, row) => n + row.tokens?.total_tokens, 0))
  const { active, select, close } = metricSelection(ranked, (a, b) => a.model === b.model)
  const rows = computed(() => ranked().map(m => ({
    name: m.model || t("metrics_unknown_model"), value: m.tokens?.total_tokens, detail: t("metrics_sessions") + " " + exact(m.sessions),
    inspect: () => select(m),
  })))
  const details = computed(() => {
    const m = active()
    if (!m) return []
    return [
      [t("metrics_token_share"), total() > 0 ? percent(100 * m.tokens?.total_tokens / total()) : "—"],
      [t("metrics_sessions"), exact(m.sessions)], [t("round_4890584b"), exact(m.rounds)],
      [t("tool_calls_a8ca3c13"), exact(m.tool_calls)], [t("metrics_input"), exact(m.tokens?.prompt_tokens)],
      [t("metrics_output"), exact(m.tokens?.completion_tokens)], [t("session_tokens_17dc5fdb"), exact(m.tokens?.total_tokens)],
    ]
  })
  return (
    <Panel title={t("model_distribution_by_tokens_f7a6674f") + " · " + f.period()} available={f.models().rows !== null}
      empty={f.models().rows === undefined ? t("loading_4927a53b") : !rows().length ? t("no_model_usage_in_this_range_2b5f1863") : undefined}>
      <If when={f.models().stale}><Text class={muted}>{t("metrics_showing_previous_data")}</Text></If>
      <Text class={muted}>{t("metrics_session_only") + " · " + amount("metrics_model_total", total())}</Text>
      <Bars id="models" items={rows()} />
      <If when={!!active()}>
        <Modal title={t("metrics_model_detail")} action={t("done_c0b3fbff")} confirm={close} cancel={close} width={470}>
          <View class="gap-2">
            <Text class="text-sm font-semibold text-foreground">{active()?.model || t("metrics_unknown_model")}</Text>
            <Text class={muted}>{f.period() + " · " + t("metrics_session_only")}</Text>
            <If when={f.models().stale}><Text class={muted} testID="metric-detail-stale">{t("metrics_showing_previous_data")}</Text></If>
            <Each of={details()} key={(_, i) => i}>
              {(r) => <Text class="text-sm text-foreground">{r().join("  ·  ")}</Text>}
            </Each>
            <If when={!!active()?.model.trim()}>
              <Button compact id="metric-model-sessions" label={t("metrics_view_sessions")} variant="primary"
                onPress={() => {
                  const model = active()?.model
                  if (model) f.selectModel(model)
                  close()
                }} />
            </If>
          </View>
        </Modal>
      </If>
    </Panel>
  )
}

export function MetricOverview(p: { data: MetricData; scope: MetricScope; inspect: (row: SessionMetrics) => void }) {
  const f = metricFilters(() => p.data, p.scope)
  const metric = signal<Metric>("tokens"), issues = signal(false), guide = signal(false)
  const stats = computed(() => {
    const { summary, chat, start, end } = p.data
    const total = summary?.combined, forward = summary?.forward, memory = summary?.memory
    const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
    const average = chat?.total_sessions ? +(chat.total_tool_calls / chat.total_sessions).toFixed(1) : NaN
    const saved = chat?.total_compression_events ? Math.round((chat.total_tokens_saved ?? NaN) / chat.total_compression_events) : NaN
    return [
      [t("metrics_total_tokens"), exact(total?.total_tokens), amount("metrics_daily_average", Math.round((total?.total_tokens ?? NaN) / days))],
      [t("total_requests_ddde16f8"), exact(total?.total_requests), amount("sessions_forward_292dc01e", chat?.total_sessions, forward?.total_requests)],
      [t("success_rate_47d2ca13"), percent(total?.success_rate), amount("failed_canceled_e9608c9f", total?.total_errors)],
      [t("tool_calls_a8ca3c13"), exact(chat?.total_tool_calls), amount("metrics_per_session", average)],
      [t("active_sessions_1bd6d27c"), exact(chat?.active_sessions), t("completed_f28461bb") + " " + exact(chat?.completed_sessions)],
      [t("tokens_saved_by_compression_78843369"), exact(chat?.total_tokens_saved), amount("compression_events_400e2333", chat?.total_compression_events)
        + (Number.isFinite(saved) ? " · " + amount("metrics_avg_saved", saved) : "")],
      [t("forward_requests_549199b5"), exact(forward?.total_requests), t("failed_28384d7a") + " " + exact(forward?.failed_requests)],
      [t("memory_entries_1c21bf72"), exact(memory?.total_memories), amount("pending_cleanup_7af3da03", memory?.stale_candidate_count)],
    ]
  })
  const tokens = () => metric() === "tokens"
  const points = computed(() => p.data.trend?.map(row => {
    const d = dailyUsage(row, metric())
    return { label: d.date, values: [d.sessions, d.forward, d.total, ...(tokens() ? [row.chat_sessions, row.forward_requests] : [])] }
  }) ?? null)
  const choices = computed(() => (points() ?? []).map(d => ({ value: d.label, label: d.label })))
  return (
    <View class="gap-3">
      <Panel title={t("overview_a33db573")} available={!!p.data.summary || !!p.data.chat}>
        <View class="flex-row flex-wrap gap-2">
          <Each of={stats()} key={(_, i) => i}>
            {(s) => (
              <View class="min-w-0 grow gap-1 rounded-lg border border-border p-2.5"
                style={{ flexBasis: windowSize().width >= 1080 ? "23%" : "45%" }}>
                <Text class={muted}>{s()[0]}</Text>
                <Text class="text-lg font-semibold text-foreground">{s()[1]}</Text>
                <Text class="text-[11px] text-muted-foreground">{s()[2]}</Text>
              </View>
            )}
          </Each>
        </View>
        <Each of={[t("metrics_input"), t("metrics_output")]} key={(_, i) => i}>
          {(label, i) => {
            const field = i() === 0 ? "prompt_tokens" : "completion_tokens"
            return (
              <Text class={muted}>{label() + " · " + t("metrics_sessions") + " " + exact(p.data.chat?.total_tokens?.[field])
                + " · " + t("metrics_forward") + " " + exact(p.data.summary?.forward?.total_tokens?.[field])}</Text>
            )
          }}
        </Each>
        <View class="flex-row flex-wrap gap-2">
          <Button compact id="metric-success" label={t("metrics_recent_issues")} onPress={() => issues.set(true)} />
          <Button compact id="metric-guide" label={t("metrics_guide")} onPress={() => guide.set(!guide())} />
        </View>
        <If when={guide()}>
          <Text class={muted}>{t("metrics_scope_tokens")}</Text>
          <Text class={muted}>{t("metrics_scope_rate")}</Text>
          <Text class={muted}>{limits()}</Text>
          <Text class={muted}>{l("缓存输出", "Cached tool outputs", "快取輸出", "キャッシュ済み出力", "Sorties en cache", "कैश किए गए आउटपुट")
            + " · " + exact(p.data.chat?.prompt_cached_tool_outputs)}</Text>
        </If>
      </Panel>
      <If when={issues()}><SuccessDetails data={p.data} inspect={p.inspect} close={() => issues.set(false)} /></If>
      <Trend id="token" title={t("metrics_daily")} selected={f.day()} selectDay={f.selectDay}
        columns={[t("metrics_sessions"), t("metrics_forward"), t("metrics_total"),
          ...(tokens() ? [t("sessions_578c55a3"), t("forward_requests_8afb028b")] : [])]}
        points={points()} empty={t("no_data_yet_497c8569")}
        controls={
          <View class="flex-row flex-wrap items-center gap-2">
            <Button compact id="metric-tokens" label={t("metrics_tokens")} variant={tokens() ? "primary" : "outline"}
              onPress={() => metric.set("tokens")} />
            <Button compact id="metric-requests" label={t("metrics_requests")} variant={tokens() ? "outline" : "primary"}
              onPress={() => metric.set("requests")} />
            <SelectField compact width={160} id="metric-date" label={t("date_70d0c1b3")} searchable
              placeholder={t("date_70d0c1b3")} options={choices()} value={f.day()} onChange={f.selectDay} />
            <If when={!!f.day()}>
              <Button compact id="metric-reset-date" label={t("metrics_clear_day")} onPress={() => f.selectDay("")} />
            </If>
          </View>
        } />
      <ModelUsage filters={f} />
      <RecentRecords filters={f} inspect={p.inspect} />
    </View>
  )
}
