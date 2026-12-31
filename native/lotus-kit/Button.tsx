import { View, Text, token, type ViewRef } from "nsh"
import { focusRing } from "./tokens"
import { Icon, type Glyph } from "./Glyph"
import { hint } from "./Hint"

export interface ButtonProps {
  id: string
  label: string
  onPress: () => void
  disabled?: boolean
  variant?: "outline" | "primary" | "danger"
  compact?: boolean
  focusRef?: (ref: ViewRef) => void
}

export function Button(props: ButtonProps) {
  const filled = () => props.variant === "primary" || props.variant === "danger"
  return (
    <View
      testID={props.id}
      ref={props.focusRef}
      role="button"
      accessible
      focusable
      accessibilityLabel={props.label}
      onPress={props.onPress}
      disabled={props.disabled}
      class={
        props.compact
          ? "h-8 items-center justify-center rounded-[10px] px-3 hover:opacity-80 disabled:opacity-50"
          : "h-9 items-center justify-center rounded-[10px] px-4 hover:opacity-80 disabled:opacity-50"
      }
      focusStyle={focusRing()}
      style={{
        backgroundColor: token(
          props.variant === "danger" ? "destructive" : filled() ? "primary" : props.compact ? "accent" : "background",
        ),
        borderWidth: filled() || props.compact ? 0 : 1,
        borderColor: token("border"),
      }}
    >
      <Text
        class={
          props.variant === "danger"
            ? "text-sm font-medium text-white"
            : filled()
              ? "text-sm font-medium text-primary-foreground"
              : "text-sm font-medium text-foreground"
        }
      >
        {props.label}
      </Text>
    </View>
  )
}

export type IconButtonProps = {
  id: string
  label: string
  icon: Glyph
  focusRef?: (ref: ViewRef) => void
  primary?: boolean
  placement?: "top" | "bottom"
  disabled?: boolean
} & (
  | { onPress: () => void; menuOpen?: never }
  // Menu and Floating own the press. Hide the hint while the popup is visible.
  | { menuOpen: boolean; onPress?: never }
)

export function IconButton(props: IconButtonProps) {
  return (
    <View
      testID={props.id}
      ref={props.focusRef}
      role="button"
      accessible
      focusable
      accessibilityLabel={props.label}
      tooltip={hint(
        props.label,
        props.disabled || props.menuOpen,
        props.placement ?? (props.primary ? "top" : "bottom"),
      )}
      focusVisibleStyle={focusRing()}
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
