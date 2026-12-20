import { Text, View, token } from "nsh"
import { Icon, type Glyph } from "./Glyph"
import { focusRing } from "./tokens"

export interface SegmentsProps {
  id: string
  value: string
  compact?: boolean
  disabled?: boolean
  options: readonly { value: string; label: string; icon?: Glyph }[]
  change: (value: string) => void
}

export function Segments(props: SegmentsProps) {
  return (
    <View
      role="radiogroup"
      class={
        props.compact
          ? "shrink-0 flex-row self-start rounded-xl bg-card p-1"
          : "shrink-0 flex-row rounded-xl bg-card p-1"
      }
    >
      <Each of={props.options} key={(o) => o.value}>
        {(o) => (
          <View
            role="radio"
            testID={props.id + "-" + o().value}
            accessible
            focusable
            accessibilityLabel={o().label}
            accessibilityState={{ checked: props.value === o().value }}
            class={
              props.value === o().value
                ? "min-h-8 flex-row items-center gap-1 rounded-[10px] bg-background px-2.5 shadow-sm"
                : "min-h-8 flex-row items-center gap-1 rounded-[10px] px-2.5 hover:bg-accent"
            }
            disabled={props.disabled}
            onPress={() => props.change(o().value)}
            focusVisibleStyle={focusRing()}
          >
            <If when={!!o().icon}>
              <Icon name={o().icon!} size={15} color={token("foreground")} />
            </If>
            <Text class="text-sm text-foreground">{o().label}</Text>
          </View>
        )}
      </Each>
    </View>
  )
}
