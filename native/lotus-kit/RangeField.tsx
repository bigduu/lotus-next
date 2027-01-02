import { Text, View } from "nsh"
import { Slider } from "nsh/base"
import { IconButton } from "./Button"
import { typography } from "./tokens"

export interface RangeFieldProps {
  id: string
  label: string
  value: number
  min: number
  max: number
  step: number
  unit?: string
  onChange: (value: number) => void
}

/** A controlled slider with explicit step buttons for keyboard and pointer input. */
export function RangeField(p: RangeFieldProps) {
  function move(delta: number) {
    const current = (p.value - p.min) / p.step
    const next = delta > 0 ? Math.floor(current + 1e-8) + 1 : Math.ceil(current - 1e-8) - 1
    const value = Number((p.min + next * p.step).toPrecision(15))
    p.onChange(Math.min(p.max, Math.max(p.min, value)))
  }
  return (
    <View class="min-w-0">
      <View class="flex-row items-center gap-1">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">{p.label + "   " + p.value + (p.unit ?? "")}</Text>
        <IconButton id={p.id + "-down"} icon="minus" label={p.label + " − " + p.step}
          disabled={p.value <= p.min} onPress={() => move(-1)} />
        <IconButton id={p.id + "-up"} icon="plus" label={p.label + " + " + p.step}
          disabled={p.value >= p.max} onPress={() => move(1)} />
      </View>
      <Slider testID={p.id} accessibilityLabel={p.label} min={p.min} max={p.max} step={p.step} value={p.value}
        trackClass="h-7 justify-center" indicatorClass="h-1.5 rounded-full bg-muted" rangeClass="rounded-full bg-primary"
        thumbClass="size-4 rounded-full border border-primary bg-background"
        onChange={e => {
          const value = e.value
          if (typeof value === "number" && Number.isFinite(value) && value >= p.min && value <= p.max)
            p.onChange(value)
        }} />
      <View class="flex-row justify-between">
        <Text class={typography.muted}>{p.min}</Text><Text class={typography.muted}>{p.max}</Text>
      </View>
    </View>
  )
}
