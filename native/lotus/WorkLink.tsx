import { Text, View, type ViewRef } from "nsh"
import { focusRing } from "../lotus-kit"
import { freshPress } from "./ProjectReportFocus"

// Ticket titles and localized action names can wrap on a narrow inspector.
// Keep the full target in the accessible name. Never transfer held Enter to
// the next action when the previous link is replaced.
export function WorkLink(props: {
  id: string
  label: string
  accessibilityLabel?: string
  expanded?: boolean
  disabled?: boolean
  onPress: () => void
  focusRef?: (ref: ViewRef) => void
}) {
  const press = () => { if (!props.disabled) props.onPress() }
  return (
    <View
      testID={props.id} ref={props.focusRef} role="button" accessible focusable focusStyle={focusRing()}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{ expanded: props.expanded }} disabled={props.disabled}
      captureKeys={["enter", "space"]} onKeyDown={e => { if (freshPress(e)) press() }}
      onPress={press}
      class="min-h-8 justify-center rounded-lg bg-muted px-3 py-1 hover:bg-accent disabled:opacity-50"
    >
      <Text class="text-sm font-medium text-foreground">{props.label}</Text>
    </View>
  )
}
