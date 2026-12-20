import { Text, View } from "nsh"
import { Switch } from "nsh/base"
import { focusRing } from "./tokens"

export interface ToggleProps {
  id: string
  label: string
  value: boolean
  disabled?: boolean
  compact?: boolean
  change: (value: boolean) => void
}

export function Toggle(props: ToggleProps) {
  return (
    <Switch
      testID={props.id}
      accessibilityLabel={props.label}
      class="shrink-0"
      checked={props.value}
      disabled={props.disabled}
      trackClass={
        props.compact
          ? "h-[18px] w-8 rounded-full bg-input p-[2px] checked:bg-primary disabled:opacity-50"
          : "h-5 w-9 justify-center rounded-full bg-input p-0.5 checked:bg-primary disabled:opacity-50"
      }
      thumbClass={
        props.compact
          ? "size-3.5 rounded-full bg-white checked:translate-x-3.5"
          : "size-4 rounded-full bg-background checked:translate-x-4"
      }
      focusStyle={focusRing()}
      onChange={({ checked }) => props.change(checked)}
    />
  )
}

export interface ToggleRowProps extends ToggleProps {
  leading?: boolean
}

export function ToggleRow(props: ToggleRowProps) {
  return (
    <View
      class={props.leading ? "items-center gap-2" : "items-center gap-3 py-1"}
      style={{ flexDirection: props.leading ? "row-reverse" : "row" }}
    >
      <Text class="min-w-0 flex-1 text-sm text-foreground">{props.label}</Text>
      <Toggle
        id={props.id}
        label={props.label}
        value={props.value}
        disabled={props.disabled}
        compact={props.compact}
        change={props.change}
      />
    </View>
  )
}
