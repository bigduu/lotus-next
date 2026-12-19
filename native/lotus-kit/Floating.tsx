import { signal, windowSize, type JSX } from "nsh"
import { Popover, type PopoverProps } from "nsh/base"
import { fitWidth, overlay } from "./tokens"

export type FloatingProps = {
  open: boolean
  onOpenChange: (next: boolean) => void
  width: number
  padding?: number
  align?: "start" | "end" | "center"
  placement?: "top" | "bottom"
  trigger: JSX.Element
  children?: JSX.Element
  onRoom?: (height: number) => void
  onOpen?: () => void
}

// AppKit popup panels can extend beyond the content view. Use the edge
// nearest the anchor, which stays put when the contents change height.
export function Floating(props: FloatingProps) {
  const room = signal<number | undefined>(undefined)
  const margin = overlay.margin
  const side = signal<"top" | "bottom" | undefined>(undefined)
  const position: NonNullable<PopoverProps["onPosition"]> = ({ bounds, placement, available }) => {
    const edge = placement === "top" ? bounds.origin.y + bounds.size.height : windowSize().height - bounds.origin.y
    const height = Math.max(0, Math.floor(Math.min(edge - margin, available.height)))
    // Anchors can move while scrolling. Prefer the opposite side
    // if the current side would leave almost no usable list.
    if (edge < Math.min(220, windowSize().height / 2 - 20)) {
      side.set(placement === "bottom" ? "top" : "bottom")
    }
    room.set(height)
    props.onRoom?.(height)
  }
  return (
    <Popover
      open={props.open}
      onOpenChange={(e) => {
        if (!e.open) side.set(undefined)
        props.onOpenChange(e.open)
      }}
      onOpen={props.onOpen}
      onPosition={position}
      placement={side() ?? props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={overlay.offset}
      margin={margin}
      popupClass="gap-2 rounded-2xl border border-border bg-popover shadow-lg"
      popupStyle={{
        width: fitWidth(props.width),
        maxHeight: room(),
        padding: props.padding ?? 4,
      }}
      trigger={props.trigger}
    >
      {props.children}
    </Popover>
  )
}
