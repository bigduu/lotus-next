import { Text } from "nsh"
import { Tooltip } from "nsh/base"
import { overlay } from "./tokens"

export function hint(label: string, suppressed = false, placement: "top" | "bottom" = "top") {
  return (
    <Tooltip
      placement={placement}
      disabled={suppressed}
      delay={overlay.hintDelay}
      offset={overlay.hintOffset}
      class="rounded-[10px] border border-border bg-popover px-3 py-1.5 shadow-md"
    >
      <Text class="text-xs text-foreground">{label}</Text>
    </Tooltip>
  )
}
