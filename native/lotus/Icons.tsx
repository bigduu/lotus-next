import { View, token } from "nsh"
import { hint } from "./ui"
import { Icon, type Glyph } from "./Glyph"
export { Icon, type Glyph }

export function IconButton(props: {
  id: string
  label: string
  icon: Glyph
  onPress: () => void
  primary?: boolean
  disabled?: boolean
}) {
  return (
    <View
      testID={props.id}
      role="button"
      accessible
      focusable
      accessibilityLabel={props.label}
      tooltip={hint(props.label, props.disabled, props.primary || props.id === "tasks" ? "top" : "bottom")}
      disabled={props.disabled}
      onPress={props.onPress}
      class={
        props.primary
          ? "size-8 items-center justify-center rounded-full bg-primary disabled:opacity-50"
          : "size-8 items-center justify-center rounded-lg hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
      }
    >
      <Icon name={props.icon} color={token(props.primary ? "primary-foreground" : "foreground")} />
    </View>
  )
}
