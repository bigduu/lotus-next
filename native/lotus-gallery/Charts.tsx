import { colorScheme, computed, signal, Text, View, windowSize } from "nsh"
import { Segments, TrendChart, typography } from "../lotus-kit"
import { Example } from "./Example"

const days = [
  { label: "周一", current: [18, 12], previous: [14, 10] },
  { label: "周二", current: [32, 18], previous: [22, 15] },
  { label: "周三", current: [24, 28], previous: [31, 19] },
  { label: "周四", current: [29, 24], previous: [23, 27] },
  { label: "周五", current: [43, 36], previous: [36, 34] },
  { label: "周六", current: [25, 32], previous: [18, 25] },
  { label: "周日", current: [14, 22], previous: [12, 16] },
]

export function Charts() {
  const week = signal("current")
  const day = signal(0)
  const points = computed(() =>
    days.map(({ label, current, previous }) => ({ label, values: week() === "current" ? current : previous })),
  )
  const series = computed(() => {
    const dark = colorScheme() === "dark"
    const blue = dark ? "#73b3ff" : "#2a78d6"
    return [
      { label: "新增", color: blue, fill: blue + "1a" },
      { label: "完成", color: dark ? "#4ace9e" : "#148462" },
    ]
  })
  const point = () => points()[day()]
  const amount = (i: number) => series()[i].label + " " + point().values[i] + " 项"
  const reading = () => [point().label, amount(0), amount(1)].join(" · ")

  return (
    <Example title="每周任务" components="TrendChart">
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <View class="flex-row gap-3">
          <Each of={series()} key={(item) => item.label}>
            {(item) => (
              <View class="flex-row items-center gap-1.5">
                <View class="h-[3px] w-3 rounded-full" style={{ backgroundColor: item().color }} />
                <Text class={typography.body}>{item().label}</Text>
              </View>
            )}
          </Each>
        </View>
        <Segments
          id="week"
          compact
          value={week()}
          change={week.set}
          options={[
            { value: "current", label: "本周" },
            { value: "previous", label: "上周" },
          ]}
        />
      </View>
      <TrendChart
        id="weekly-chart"
        points={points()}
        series={series()}
        height={windowSize().width < 460 ? 160 : 216}
        accessibilityLabel={week() === "current" ? "本周任务趋势" : "上周任务趋势"}
        accessibilityValue={reading()}
        onHoverChange={(index) => {
          if (index !== null) day.set(index)
        }}
        tooltipContent={
          <View class="gap-1 rounded-lg border border-border bg-popover p-2 shadow-sm">
            <Text class={typography.subtitle}>{point().label}</Text>
            <Text class={typography.body}>{amount(0)}</Text>
            <Text class={typography.body}>{amount(1)}</Text>
          </View>
        }
      />
      <View class="flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <Text testID="weekly-value" class={typography.body}>
          {reading()}
        </Text>
        <Text class={typography.muted}>移动指针或按左右方向键查看每日数据。</Text>
      </View>
    </Example>
  )
}
