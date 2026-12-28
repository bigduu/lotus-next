import { ChartColumn, Table2 } from "@lucide/solid"
import { createMemo, createSignal, For, Show } from "solid-js"
import type { UnifiedTimelinePoint } from "@services/metrics"
import { shortDateLabel } from "@/lib/settings/metricsFormat"
import { createUiText } from "../../shell/uiText"
import { createMetricFormatters } from "./format"
import "./usageTrend.css"

type Metric = "tokens" | "requests"
type Day = { date: string; sessions: number; forward: number; total: number }

interface UsageTrendProps {
  points: UnifiedTimelinePoint[]
  metric: Metric
  onMetric: (metric: Metric) => void
  day: string | null
  onDay: (day: string) => void
}

function dailyUsage(point: UnifiedTimelinePoint, metric: Metric): Day {
  const sessions = metric === "tokens" ? point.chat_tokens : point.chat_sessions
  const forward = metric === "tokens" ? point.forward_tokens : point.forward_requests
  return { date: point.date, sessions, forward, total: sessions + forward }
}

function axisStep(max: number) {
  if (max <= 4) return 1
  const unit = 10 ** Math.floor(Math.log10(max / 4))
  const step = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * unit * 4 >= max)
  return Math.ceil((step ?? 10) * unit)
}

function labelIndices(length: number, limit: number) {
  const count = Math.min(length, Math.max(limit, Math.floor(length / 7)))
  return new Set(Array.from({ length: count }, (_, i) => Math.round(i * (length - 1) / Math.max(count - 1, 1))))
}

function DailyBars(props: Pick<UsageTrendProps, "day" | "onDay"> & { days: Day[]; unit: string }) {
  const text = createUiText()
  const { compact, exact } = createMetricFormatters()
  const peak = createMemo(() => props.days.reduce<Day | null>((best, day) =>
    day.total > (best?.total ?? 0) ? day : best, null))
  const step = createMemo(() => axisStep(peak()?.total ?? 0))
  const labels = createMemo(() => labelIndices(props.days.length, 7))
  const narrowLabels = createMemo(() => labelIndices(props.days.length, 4))
  const [inspected, setInspected] = createSignal<string | null>(null)
  const target = createMemo(() => props.days.find((day) => day.date === inspected()))
  const [focused, setFocused] = createSignal<string | null>(null)
  const tabStop = createMemo(() => {
    const date = focused() ?? props.day
    return props.days.some((day) => day.date === date) ? date : props.days[0]?.date
  })

  return (
    <div class="mx-plot" role="group" aria-label={text("metrics_daily")}>
      <div class="mx-axis" aria-hidden="true">
        <For each={[4, 3, 2, 1, 0]}>{(tick) => <span>{compact(tick * step())}</span>}</For>
      </div>
      <div class="mx-plot-scroll">
        <div class={["mx-bars", { "mx-dense": props.days.length > 8 }]} style={{ "min-width": `${props.days.length * 7}px` }}>
          <For each={[0, 25, 50, 75, 100]}>{(position) =>
            <span class="mx-gridline" style={{ bottom: `${position}%` }} aria-hidden="true" />
          }</For>
          <For each={props.days}>{(day, index) => {
            const label = shortDateLabel(day.date).replace("-", "/")
            const position = () => (index() + 0.5) / props.days.length
            return (
              <button
                type="button"
                class="mx-day"
                aria-label={`${day.date} · ${props.unit} ${exact(day.total)} · ${text("metrics_sessions")} ${exact(day.sessions)} · ${text("metrics_forward")} ${exact(day.forward)}`}
                aria-pressed={props.day === day.date ? "true" : "false"}
                tabindex={tabStop() === day.date ? 0 : -1}
                onClick={() => props.onDay(day.date)}
                onPointerEnter={() => setInspected(day.date)}
                onPointerLeave={() => setInspected(null)}
                onFocus={() => { setFocused(day.date); setInspected(day.date) }}
                onBlur={() => { setFocused(null); setInspected(null) }}
                onKeyDown={(event) => {
                  const button = event.currentTarget
                  if (event.key === "Escape") setInspected(null)
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
                  event.preventDefault()
                  const next = event.key === "ArrowLeft" ? button.previousElementSibling : button.nextElementSibling
                  if (next instanceof HTMLButtonElement) next.focus()
                }}
              >
                <span class="mx-column" style={{ height: `${day.total / (4 * step()) * 100}%` }}>
                  <Show when={peak() === day && props.days.length > 1}>
                    <span class={["mx-peak", { "mx-peak-start": position() < 0.25, "mx-peak-end": position() > 0.75 }]}>
                      {props.days.length > 8 ? `${label} · ` : ""}{compact(day.total)}
                    </span>
                  </Show>
                  <span class="mx-stack">
                    <Show when={day.forward > 0}>
                      <span style={{ height: `${day.forward / day.total * 100}%` }} />
                    </Show>
                  </span>
                </span>
                <Show when={labels().has(index()) || narrowLabels().has(index())}>
                  <span class={["mx-date", { "mx-wide-date": labels().has(index()), "mx-small-date": narrowLabels().has(index()) }]}>{label}</span>
                </Show>
              </button>
            )
          }}</For>
        </div>
      </div>
      <Show when={target()}>{(day) =>
        <div role="tooltip" class={["mx-plot-tip", { "mx-tip-end": props.days.indexOf(day()) < props.days.length / 2 }]}>
          <b>{day().date}</b>
          <span>{text("metrics_sessions")} <b>{exact(day().sessions)}</b></span>
          <span>{text("metrics_forward")} <b>{exact(day().forward)}</b></span>
          <span>{text("metrics_total")} <b>{exact(day().total)}</b></span>
        </div>
      }</Show>
    </div>
  )
}

export function UsageTrend(props: UsageTrendProps) {
  const text = createUiText()
  const { compact, exact } = createMetricFormatters()
  const [table, setTable] = createSignal(false)
  const unit = (metric: Metric) => text(metric === "tokens" ? "metrics_tokens" : "metrics_requests")
  const toggleLabel = () => text(table() ? "chart_8cb443ab" : "table_22d9e7c5")
  const days = createMemo(() => props.points.map((point) => dailyUsage(point, props.metric)))
  const totals = createMemo(() => days().reduce((sum, day) => ({
    sessions: sum.sessions + day.sessions, forward: sum.forward + day.forward,
  }), { sessions: 0, forward: 0 }))
  const legendValue = (value: number) => props.metric === "tokens" ? compact(value) : exact(value)

  return (
    <div class="mx-trend">
      <div class="mx-trend-header">
        <div class="flex items-center gap-1.5">
          <h3 class="mx-heading">{text("metrics_daily")}</h3>
          <button type="button" class="mx-view-toggle" aria-label={toggleLabel()} title={toggleLabel()} onClick={() => setTable(!table())}>
            <Show when={table()} fallback={<Table2 size={15} />}><ChartColumn size={15} /></Show>
          </button>
        </div>
        <div class="mx-segment">
          <For each={["tokens", "requests"] as const}>{(metric) =>
            <button type="button" aria-pressed={props.metric === metric ? "true" : "false"} onClick={() => props.onMetric(metric)}>
              {unit(metric)}
            </button>
          }</For>
        </div>
      </div>
      <Show when={days().length} fallback={<p class="mt-3 text-xs text-muted-foreground">{text("no_data_yet_497c8569")}</p>}>
        <div class="mx-legend">
          <span>{text("metrics_sessions")} <b title={exact(totals().sessions)}>{legendValue(totals().sessions)}</b></span>
          <span>{text("metrics_forward")} <b title={exact(totals().forward)}>{legendValue(totals().forward)}</b></span>
        </div>
        <Show when={table()} fallback={
          <DailyBars days={days()} unit={unit(props.metric)} day={props.day} onDay={props.onDay} />
        }>
          <div class="mx-trend-table">
            <table aria-label={text("metrics_daily")}>
              <thead><tr>
                <th>{text("date_70d0c1b3")}</th>
                <th>{text("metrics_sessions")}</th>
                <th>{text("metrics_forward")}</th>
                <th>{text("metrics_total")}</th>
              </tr></thead>
              <tbody>
                <For each={days()}>{(day) =>
                  <tr>
                    <td><button type="button" aria-pressed={props.day === day.date ? "true" : "false"} onClick={() => props.onDay(day.date)}>{day.date}</button></td>
                    <td>{exact(day.sessions)}</td>
                    <td>{exact(day.forward)}</td>
                    <td>{exact(day.total)}</td>
                  </tr>
                }</For>
              </tbody>
            </table>
          </div>
        </Show>
      </Show>
    </div>
  )
}
