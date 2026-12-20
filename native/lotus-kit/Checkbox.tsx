import { Text, View, token } from "nsh"
import { focusRing } from "./tokens"
import { Icon } from "./Glyph"

export interface CheckboxProps {
  id: string
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}
export function Checkbox(props: CheckboxProps) {
  return (
    <View
      role="checkbox"
      accessible
      focusable
      testID={props.id}
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.checked }}
      disabled={props.disabled}
      focusVisibleStyle={focusRing()}
      onPress={() => {
        if (!props.disabled) props.onChange(!props.checked)
      }}
      class="h-8 flex-row items-center rounded-lg gap-1.5 px-1 hover:bg-accent disabled:opacity-50"
    >
      <View
        class="size-4 items-center justify-center rounded border border-input"
        style={{ backgroundColor: token(props.checked ? "primary" : "background") }}
      >
        <If when={props.checked}>
          <Icon name="check" size={13} color={token("primary-foreground")} />
        </If>
      </View>
      <Text class="text-sm text-foreground">{props.label}</Text>
    </View>
  )
}
