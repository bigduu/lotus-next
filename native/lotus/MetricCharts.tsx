import { Scroll, Text, View, cleanup, computed, effect, keymap, signal, token, type JSX, type ViewRef } from "nsh"
import { Button, focusRing, hint, TrendChart, typography, type TrendPoint } from "../lotus-kit"
import { text, localize as l } from "./preferences"
import { exact } from "./MetricRows"
export { exact } from "./MetricRows"

export const muted = typography.muted
export const colors = ["#2a78d6", "#1baf7a", "#8a5cd8"]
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
export function Trend(p: {
  id: string
  title: string
  columns: string[]
  points: TrendPoint[] | null
  empty: string
  memory?: boolean
  selected?: string
  selectDay?: (day: string) => void
  controls?: JSX.Element
}) {
  let chart: ViewRef | undefined
  const focused = signal(false), table = signal(false),
    hover = signal(0)
  const rows = () => p.points ?? []
  const series = computed(() =>
    colors.slice(0, p.memory ? 3 : 2).map((color, i) => ({
      color,
      fill: !p.memory || i === 0 ? color + "1a" : undefined,
    })),
  )
  const plottable = computed(() =>
    rows().every((r) => series().every((_, i) => Number.isFinite(r.values[i]) && r.values[i] >= 0)),
  )
  const values = (r?: TrendPoint) =>
    r ? p.columns.map((title, i) => title + " " + exact(r.values[i])).join("   ·   ") : ""
  const index = () => Math.min(hover(), rows().length - 1)
  const active = () => rows()[index()]
  const tip = () => active()?.label + "  " + values(active())
  effect(() => {
    if (!focused() || !p.selectDay || table() || !plottable() || !rows().length) return
    cleanup(keymap.bind({
      left: () => hover.set(Math.max(0, index() - 1)),
      right: () => hover.set(Math.min(rows().length - 1, index() + 1)),
    }, { when: "notEditing", forFocus: true }))
  })
  return (
    <Panel title={p.title} available={!!p.points} empty={!rows().length ? p.empty : undefined}>
      {p.controls}
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <View class="flex-row flex-wrap gap-3">
          <Each of={p.columns.slice(0, series().length)} key={(s) => s}>
            {(s, i) => (
              <View class="flex-row items-center gap-1.5">
                <View class="h-[3px] w-3 rounded-full" style={{ backgroundColor: series()[i()].color }} />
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
              {(r, i) => (
                <View class="flex-row flex-wrap gap-2 border-b border-border px-3 py-2">
                  <If when={!!p.selectDay} else={<Text class="text-xs font-medium text-foreground">{r().label}</Text>}>
                    <Button compact id={"metric-day-" + i()} label={r().label}
                      variant={p.selected === r().label ? "primary" : "outline"} onPress={() => p.selectDay?.(r().label)} />
                  </If>
                  <Text class={muted}>{values(r())}</Text>
                </View>
              )}
            </Each>
          </Scroll>
        }
      >
        <View
          testID={p.selectDay ? "metric-chart-day" : undefined}
          ref={ref => { chart = ref }}
          role={p.selectDay ? "button" : undefined}
          focusVisibleStyle={focusRing()}
          onFocus={() => focused.set(true)} onBlur={() => focused.set(false)}
          accessible={!!p.selectDay} focusable={!!p.selectDay}
          accessibilityLabel={p.selectDay ? p.title : undefined}
          accessibilityValue={p.selectDay ? { text: tip() } : undefined}
          onPress={p.selectDay ? () => {
            chart?.focus()
            if (active()) p.selectDay?.(active().label)
          } : undefined}
        >
          <TrendChart
            id={p.id + "-plot"}
            points={rows()}
            series={series()}
            accessibilityLabel={p.title}
            accessibilityValue={tip()}
            formatX={(label) => label.replace(/^\d{4}-/, "")}
            formatY={tick}
            onHoverChange={(index) => {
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
          />
        </View>
      </If>
      <If when={!!p.selectDay && !table() && plottable()}><Text class={muted}>{tip()}</Text></If>
    </Panel>
  )
}

export type Bar = { name: string; inspect?: () => void; value: number; detail?: string; success?: number; failure?: number }
export function Bars(p: { id: string; items: Bar[]; color?: string; max?: number }) {
  const all = signal(false)
  const sorted = computed(() => [...p.items].sort((a, b) => b.value - a.value))
  const items = computed<Bar[]>(() => {
    const limit = p.max ?? 8
    if (all() || sorted().length <= limit) return sorted()
    const rest = sorted().slice(limit)
    return [
      ...sorted().slice(0, limit),
      { name: l("其他", "Other", "其他", "その他", "Autres", "अन्य") + " (" + rest.length + ")", value: rest.reduce((n, v) => n + v.value, 0), detail: "" },
    ]
  })
  const max = computed(() => Math.max(1, ...items().map((v) => (Number.isFinite(v.value) ? v.value : 0))))
  const width = (amount?: number): `${number}%` =>
    `${typeof amount === "number" && Number.isFinite(amount) ? Math.min(100, (Math.max(0, amount) * 100) / max()) : 0}%`
  return (
    <View class="gap-2">
      <Each of={items()} key={(_, i) => i}>
        {(r, i) => (
          <View class="gap-1.5">
            <View class="flex-row items-center gap-2">
              <Text class="min-w-0 flex-1 truncate text-xs text-foreground" tooltip={hint(r().name)}>
                {r().name}
              </Text>
              <If when={!!r().detail}>
                <Text class={muted}>{r().detail}</Text>
              </If>
              <Text class="text-xs font-semibold text-foreground">{exact(r().value)}</Text>
              <If when={!!r().inspect}>
                <Button compact id={"metric-model-" + i()} label={text("metrics_model_detail")} onPress={() => r().inspect?.()} />
              </If>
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
          label={all() ? text("collapse_afd4b783") : l("显示全部", "Show all", "顯示全部", "すべて表示", "Tout afficher", "सभी दिखाएँ") + " (" + sorted().length + ")"}
          onPress={() => all.set(!all())}
        />
      </If>
    </View>
  )
}
