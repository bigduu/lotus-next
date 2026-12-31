import { computed, token } from "nsh"
import { Bar, Grid as ChartGrid, Line, Pie, Plot, PlotAxis } from "nsh/base/plot"

export interface ValueChartProps {
  id: string
  title: string
  kind: "line" | "bar" | "pie"
  /** Finite samples. Pie charts use nonnegative values. */
  points: readonly (readonly [string, number])[]
}

/** Keep signed series within plot coordinates while preserving their labels and values. */
export function ValueChart(p: ValueChartProps) {
  const series = computed(() => {
    const points = p.points
    const scale = Math.max(...points.map(point => Math.abs(point[1]))) || 1
    const data = points.map(([label, value]) => ({ label, value: value / scale }))
    const summary = points.map(point => point.join(" ")).join(" · ")
    const low = Math.min(0, ...data.map(point => point.value))
    const high = Math.max(0, ...data.map(point => point.value)) || (low ? 0 : 1)
    const ticks = low && high ? [low, 0, high] : [low, (low + high) / 2, high]
    return { data, scale, summary, low, high, ticks }
  })
  const color = "#498ED8"
  return (
    <If when={p.points.length > 0}>
      <Plot testID={p.id} data={series().data} y="value"
        style={{ height: 124, marginTop: 16, marginBottom: 24, marginLeft: p.kind === "pie" ? 10 : 46, marginRight: 12 }}
        xScale={p.kind === "bar" ? { type: "band", paddingInner: 0.18, paddingOuter: 0.08 } : undefined}
        yScale={{ type: "linear", domain: [series().low, series().high] }}
        colorScale={p.kind === "pie" ? { type: "ordinal", range: [
          "#3181CE", "#D77E2F", "#249F84", "#9061BE", "#B15659", "#85872F",
          "#AE4C83", "#39659D", "#B29245", "#23695A", "#74509F", "#AF3823",
        ] } : undefined}
        accessibilityLabel={p.title} accessibilityValue={{ text: series().summary }}>
        <If when={p.kind !== "pie"}>
          <ChartGrid y={series().ticks} style={{ stroke: token("border"), strokeWidth: 1 }} />
          <PlotAxis placement="left" tickValues={series().ticks} format={i => String(Number((i * series().scale).toPrecision(3)))}
            labelStyle={{ width: 46, fontSize: 10, color: token("muted-foreground"), paddingRight: 6, textAlign: "right" }} />
        </If>
        <If when={p.kind === "line"}>
          <Line curve="linear" dot={p.points.length <= 12} style={{ stroke: color, strokeWidth: 2 }}
            dotStyle={{ fill: color, stroke: token("background"), strokeWidth: 1, width: 6, height: 6 }} />
        </If>
        <If when={p.kind === "bar"}><Bar style={{ fill: color }} cornerRadii={3} /></If>
        <If when={p.kind === "pie"}><Pie color="label" label={(_, i) => String(i + 1)} /></If>
        <If when={p.kind !== "pie"}>
          <PlotAxis tickValues={p.points.length <= 6 ? p.points.map((_, i) => i) : [0, p.points.length - 1]}
            labelStyle={{ fontSize: 10, color: token("muted-foreground"), paddingTop: 5 }}
            format={i => series().data[i]?.label.length <= 5 ? series().data[i].label : String(i + 1)} />
        </If>
      </Plot>
    </If>
  )
}
