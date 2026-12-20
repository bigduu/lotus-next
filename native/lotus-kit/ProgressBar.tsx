import { View } from "nsh"

export interface ProgressBarProps {
  id: string
  label: string
  fraction: number
}

/** Determinate progress, normalized to the [0, 1] interval. */
export function ProgressBar(props: ProgressBarProps) {
  const percent = () =>
    Number.isFinite(props.fraction) ? Math.round(Math.min(1, Math.max(0, props.fraction)) * 100) : 0
  return (
    <View
      role="progressbar"
      testID={props.id}
      accessible
      accessibilityLabel={props.label}
      accessibilityValue={{ min: 0, max: 100, now: percent(), text: percent() + "%" }}
      class="h-1.5 overflow-hidden rounded-full bg-muted"
    >
      <View class="h-full rounded-full bg-primary" style={{ width: `${percent()}%` }} />
    </View>
  )
}
