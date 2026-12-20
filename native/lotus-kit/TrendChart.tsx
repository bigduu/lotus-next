import { computed, token, type JSX } from "nsh"
import { Area, Grid, Line, Plot, PlotAxis } from "nsh/base/plot"

export interface TrendPoint {
  label: string
  /** Nonnegative values in series order. Extra columns are ignored by the plot. */
  values: readonly number[]
}

export interface TrendSeries {
  color: string
  /** Optional area color below the line. */
  fill?: string
}

export interface TrendChartProps {
  id: string
  points: TrendPoint[]
  series: TrendSeries[]
  height?: number
  accessibilityLabel: string
  accessibilityValue?: string
  formatX?: (label: string, index: number) => string
  formatY?: (value: number) => string
  onHoverChange?: (index: number | null) => void
  tooltipContent?: JSX.Element
}

function upperBound(points: TrendPoint[], count: number) {
  const max = points.reduce((high, point) => Math.max(high, ...point.values.slice(0, count)), 0)
  if (!max || !Number.isFinite(max)) return 1
  const power = 10 ** Math.floor(Math.log10(max))
  for (const step of [1, 2, 5, 10]) {
    const bound = step * power
    if (bound >= max && Number.isFinite(bound)) return bound
  }
  return max
}

const dot = (color: string) => ({ fill: color, stroke: token("background"), strokeWidth: 1.5, width: 7, height: 7 })

export function TrendChart(props: TrendChartProps) {
  const top = computed(() => upperBound(props.points, props.series.length))
  const ticks = () => [0, top() / 2, top()]
  const positions = () => {
    const last = props.points.length - 1
    return last < 2 ? props.points.map((_, i) => i) : [0, Math.floor(last / 2), last]
  }
  return (
    <If when={props.points.length > 0 && props.series.length > 0}>
      <Plot
        testID={props.id}
        data={props.points}
        y={(point: TrendPoint) => point.values[0]}
        yScale={{ type: "linear", domain: [0, top()] }}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityValue={props.accessibilityValue === undefined ? undefined : { text: props.accessibilityValue }}
        style={{ height: props.height ?? 140, marginTop: 8, marginLeft: 47, marginRight: 12, marginBottom: 20 }}
        interactive
        crossLineStyle={{ stroke: token("border"), strokeWidth: 1 }}
        tooltipPlacement="pointer"
        tooltipOffset={10}
        onHoverChange={({ index }) => props.onHoverChange?.(index)}
        tooltipContent={props.tooltipContent}
      >
        <Grid y={ticks()} style={{ stroke: token("border"), strokeWidth: 1 }} />
        <Each of={props.series} key={(_, i) => i}>
          {(series, i) => (
            <If when={!!series().fill}>
              <Area
                curve="linear"
                y1={(point: TrendPoint) => point.values[i()]}
                style={{ fill: series().fill }}
                hoverDotClass="hidden"
              />
            </If>
          )}
        </Each>
        <Each of={props.series} key={(_, i) => i}>
          {(series, i) => (
            <Line
              curve="linear"
              y={(point: TrendPoint) => point.values[i()]}
              style={{ stroke: series().color, strokeWidth: 2 }}
              dot={props.points.length <= 7}
              dotStyle={dot(series().color)}
              hoverDotStyle={dot(series().color)}
            />
          )}
        </Each>
        <PlotAxis
          placement="left"
          tickValues={ticks()}
          format={props.formatY}
          labelStyle={{
            width: 48,
            fontSize: 10,
            color: token("muted-foreground"),
            paddingRight: 6,
            textAlign: "right",
          }}
        />
        <PlotAxis
          tickValues={positions()}
          format={(index) => {
            const label = props.points[index]?.label ?? ""
            return props.formatX?.(label, index) ?? label
          }}
          labelStyle={{ fontSize: 10, color: token("muted-foreground"), paddingTop: 5 }}
        />
      </Plot>
    </If>
  )
}
