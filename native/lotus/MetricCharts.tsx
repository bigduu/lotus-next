import { Scroll, Text, View, computed, signal, token, type JSX } from "nsh"
import { Plot, Area, Line, Grid, PlotAxis } from "nsh/base/plot"
import { text } from "./preferences"
import { Button, hint } from "./ui"

export const muted = "text-xs text-muted-foreground"
export const colors = ["#2a78d6", "#1baf7a", "#8a5cd8"]
export const exact = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v.toLocaleString() : "—")
export const percent = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(1) + "%" : "—")
const tick = (v: number) =>
  v >= 1e6 ? +(v / 1e6).toFixed(1) + "M" : v >= 1000 ? +(v / 1000).toFixed(1) + "k" : String(v)
export function Panel(p: { title: string; available: boolean; empty?: string; children?: JSX.Element }) {
  return (
    <View class="min-w-0 gap-3 rounded-xl border border-border bg-background p-3">
      <Text class="text-xs font-medium text-muted-foreground">{p.title}</Text>
      <If
        when={p.available && !p.empty}
        else={<Text class={muted}>{p.available ? p.empty : text("metrics_data_unavailable")}</Text>}
      >
        {p.children}
      </If>
    </View>
  )
}
type Point = { label: string; values: number[] }
export function Trend(p: {
  id: string
  title: string
  columns: string[]
  points: Point[] | null
  empty: string
  memory?: boolean
}) {
  const table = signal(false),
    hover = signal(0)
  const rows = () => p.points ?? []
  const series = () => (p.memory ? 3 : 2)
  const plottable = computed(() =>
    rows().every((r) => r.values.slice(0, series()).every((v) => Number.isFinite(v) && v >= 0)),
  )
  const top = computed(() => {
    const max = rows().reduce((sum, r) => Math.max(sum, ...r.values.slice(0, series())), 0)
    if (!max || !Number.isFinite(max)) return 1
    const power = 10 ** Math.floor(Math.log10(max))
    return power * ([1, 2, 5, 10].find((n) => n * power >= max) ?? 10)
  })
  const ticks = () => [0, top() / 2, top()]
  const values = (r?: Point) => (r ? p.columns.map((title, i) => title + " " + exact(r.values[i])).join("   ·   ") : "")
  const active = () => rows()[Math.min(hover(), rows().length - 1)]
  const tip = () => active()?.label + "  " + values(active())
  const dot = (color: string) => ({ fill: color, stroke: token("background"), strokeWidth: 1.5, width: 7, height: 7 })
  const days = () =>
    rows().length < 3 ? rows().map((_, i) => i) : [0, Math.floor((rows().length - 1) / 2), rows().length - 1]
  return (
    <Panel title={p.title} available={!!p.points} empty={!rows().length ? p.empty : undefined}>
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <View class="flex-row flex-wrap gap-3">
          <Each of={p.columns.slice(0, series())} key={(s) => s}>
            {(s, i) => (
              <View class="flex-row items-center gap-1.5">
                <View class="h-[3px] w-3 rounded-full" style={{ backgroundColor: colors[i()] }} />
                <Text class={muted}>{s()}</Text>
              </View>
            )}
          </Each>
        </View>
        <View class="flex-row gap-1">
          <Button
            id={p.id + "-chart"}
            compact
            disabled={!plottable()}
            label={text("chart_8cb443ab")}
            variant={!table() && plottable() ? "primary" : "outline"}
            onPress={() => table.set(false)}
          />
          <Button
            id={p.id + "-table"}
            compact
            label={text("table_22d9e7c5")}
            variant={table() || !plottable() ? "primary" : "outline"}
            onPress={() => table.set(true)}
          />
        </View>
      </View>
      <If
        when={!table() && plottable()}
        else={
          <Scroll class="max-h-56 rounded-lg border border-border" testID={p.id + "-rows"}>
            <Each of={rows()} key={(_, i) => i}>
              {(r) => (
                <View class="flex-row flex-wrap gap-2 border-b border-border px-3 py-2">
                  <Text class="text-xs font-medium text-foreground">{r().label}</Text>
                  <Text class={muted}>{values(r())}</Text>
                </View>
              )}
            </Each>
          </Scroll>
        }
      >
        <Plot
          testID={p.id + "-plot"}
          data={rows()}
          y={(r: Point) => r.values[0]}
          yScale={{ type: "linear", domain: [0, top()] }}
          accessibilityLabel={p.title}
          accessibilityValue={{ text: tip() }}
          style={{ height: 140, marginTop: 8, marginLeft: 47, marginRight: 12, marginBottom: 20 }}
          interactive
          crossLineStyle={{ stroke: token("border"), strokeWidth: 1 }}
          tooltipPlacement="pointer"
          tooltipOffset={10}
          onHoverChange={({ index }) => {
            if (index !== null) hover.set(index)
          }}
          tooltipContent={
            <View class="gap-1 rounded-lg border border-border bg-popover p-2 shadow-sm">
              <Text class="text-xs font-semibold text-foreground">{active()?.label}</Text>
              <Each of={p.columns} key={(s) => s}>
                {(s, i) => <Text class="text-xs text-foreground">{s() + "  " + exact(active()?.values[i()])}</Text>}
              </Each>
            </View>
          }
        >
          <Grid y={ticks()} style={{ stroke: token("border"), strokeWidth: 1 }} />
          <Area curve="linear" y1={(r: Point) => r.values[0]} style={{ fill: "#2a78d61a" }} hoverDotClass="hidden" />
          <If when={!p.memory}>
            <Area curve="linear" y1={(r: Point) => r.values[1]} style={{ fill: "#1baf7a1a" }} hoverDotClass="hidden" />
          </If>
          <Each of={colors.slice(0, series())} key={(c) => c}>
            {(color, i) => (
              <Line
                curve="linear"
                y={(r: Point) => r.values[i()]}
                style={{ stroke: color(), strokeWidth: 2 }}
                dot={rows().length <= 7}
                dotStyle={dot(color())}
                hoverDotStyle={dot(color())}
              />
            )}
          </Each>
          <PlotAxis
            placement="left"
            tickValues={ticks()}
            format={tick}
            labelStyle={{
              width: 48,
              fontSize: 10,
              color: token("muted-foreground"),
              paddingRight: 6,
              textAlign: "right",
            }}
          />
          <PlotAxis
            tickValues={days()}
            format={(v) => rows()[v]?.label?.replace(/^\d{4}-/, "") ?? ""}
            labelStyle={{ fontSize: 10, color: token("muted-foreground"), paddingTop: 5 }}
          />
        </Plot>
      </If>
    </Panel>
  )
}

export type Bar = { name: string; value: number; detail?: string; success?: number; failure?: number }
export function Bars(p: { id: string; items: Bar[]; color?: string; max?: number }) {
  const all = signal(false)
  const sorted = computed(() => [...p.items].sort((a, b) => b.value - a.value))
  const items = computed<Bar[]>(() => {
    const limit = p.max ?? 8
    if (all() || sorted().length <= limit) return sorted()
    const rest = sorted().slice(limit)
    return [
      ...sorted().slice(0, limit),
      { name: "其他 (" + rest.length + ")", value: rest.reduce((n, v) => n + v.value, 0), detail: "" },
    ]
  })
  const max = computed(() => Math.max(1, ...items().map((v) => (Number.isFinite(v.value) ? v.value : 0))))
  const width = (amount?: number): `${number}%` =>
    `${typeof amount === "number" && Number.isFinite(amount) ? Math.min(100, (Math.max(0, amount) * 100) / max()) : 0}%`
  return (
    <View class="gap-2">
      <Each of={items()} key={(_, i) => i}>
        {(r) => (
          <View class="gap-1.5">
            <View class="flex-row items-center gap-2">
              <Text class="min-w-0 flex-1 truncate text-xs text-foreground" tooltip={hint(r().name)}>
                {r().name}
              </Text>
              <If when={!!r().detail}>
                <Text class={muted}>{r().detail}</Text>
              </If>
              <Text class="text-xs font-semibold text-foreground">{exact(r().value)}</Text>
            </View>
            <View class="h-1.5 flex-row overflow-hidden rounded-full bg-muted">
              <If
                when={Number.isFinite(r().success) && Number.isFinite(r().failure)}
                else={
                  <View
                    class="h-1.5 rounded-full"
                    style={{ width: width(r().value), backgroundColor: p.color ?? colors[0] }}
                  />
                }
              >
                <View class="h-1.5" style={{ width: width(r().success), backgroundColor: "#059669" }} />
                <View class="h-1.5" style={{ width: width(r().failure), backgroundColor: token("destructive") }} />
              </If>
            </View>
          </View>
        )}
      </Each>
      <If when={sorted().length > (p.max ?? 8)}>
        <Button
          id={"metrics-expand-" + p.id}
          compact
          label={all() ? "收起" : "显示全部 (" + sorted().length + ")"}
          onPress={() => all.set(!all())}
        />
      </If>
    </View>
  )
}
