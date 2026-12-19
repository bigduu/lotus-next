import { focusRing } from "./theme"
import { Scroll, Text, View, signal, token, windowSize, type JSX, type ViewRef } from "nsh"
import { Icon } from "./Glyph"
import { Dialog, Popover, Tooltip, type PopoverProps } from "nsh/base"

export function hint(label: string, suppressed = false, placement: "top" | "bottom" = "top") {
  return (
    <Tooltip
      placement={placement}
      disabled={suppressed}
      delay={350}
      offset={5}
      class="rounded-[10px] border border-border bg-popover px-3 py-1.5 shadow-md"
    >
      <Text class="text-xs text-foreground">{label}</Text>
    </Tooltip>
  )
}

type FloatingProps = {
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
  const margin = 8
  const side = signal<"top" | "bottom" | undefined>(undefined)
  const position: NonNullable<PopoverProps["onPosition"]> = ({ bounds, placement, available }) => {
    const edge = placement === "top" ? bounds.origin.y + bounds.size.height : windowSize().height - bounds.origin.y
    const height = Math.max(0, Math.floor(Math.min(edge - margin, available.height)))
    // Session rows move as the sidebar scrolls. Prefer the opposite side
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
      offset={4}
      margin={margin}
      popupClass="gap-2 rounded-2xl border border-border bg-popover shadow-lg"
      popupStyle={{
        width: Math.min(props.width, Math.max(1, windowSize().width - margin * 2)),
        maxHeight: room(),
        padding: props.padding ?? 4,
      }}
      trigger={props.trigger}
    >
      {props.children}
    </Popover>
  )
}

export type Choice = {
  id: string
  label: string
  description?: string
  glyph?: JSX.Element
  disabled?: boolean
  danger?: boolean
}

export function Menu(props: {
  id: string
  open: boolean
  setOpen: (open: boolean) => void
  trigger: JSX.Element
  options: readonly Choice[]
  selected?: string
  label?: string
  width?: number
  placement?: "top" | "bottom"
  align?: "start" | "end" | "center"
  choose: (id: string) => void
}) {
  const refs = new Map<string, ViewRef>()
  function focus(id: string | undefined, delta: number) {
    const ids = props.options.filter((item) => !item.disabled).map((item) => item.id)
    if (!ids.length) return
    const index = id ? ids.indexOf(id) : 0
    const target = refs.get(ids[(Math.max(index, 0) + delta + ids.length) % ids.length])
    target?.focus()
    target?.reveal({ vertical: "nearest", animated: false })
  }
  return (
    <Floating
      open={props.open}
      onOpenChange={props.setOpen}
      trigger={props.trigger}
      placement={props.placement}
      align={props.align}
      width={props.width ?? 196}
      onOpen={() => focus(props.selected, 0)}
    >
      <Scroll testID={props.id} class="min-h-0 shrink">
        <If when={Boolean(props.label)}>
          <Text class="mb-1 border-b border-border px-2 py-1.5 text-xs text-muted-foreground">{props.label}</Text>
        </If>
        <Each of={props.options} key={(entry) => entry.id}>
          {(item) => (
            <View
              role="button"
              testID={props.id + "-" + item().id}
              accessible
              focusable
              accessibilityLabel={item().label}
              accessibilityDescription={item().description}
              accessibilityState={{ selected: item().id === props.selected }}
              disabled={item().disabled}
              ref={(value) => {
                refs.set(item().id, value)
              }}
              captureKeys={["up", "down"]}
              onKeyDown={({ key }) => {
                if (key === "ArrowDown" || key === "ArrowUp") focus(item().id, key === "ArrowDown" ? 1 : -1)
              }}
              onPress={() => {
                if (!item().disabled) {
                  props.setOpen(false)
                  props.choose(item().id)
                }
              }}
              style={{
                paddingVertical: item().description ? 6 : 4,
                backgroundColor: item().id === props.selected ? token("accent") : undefined,
              }}
              class="min-h-8 flex-row items-center gap-2 rounded-lg px-2 hover:bg-accent focus:bg-accent disabled:opacity-50"
            >
              {item().glyph}
              <View class="min-w-0 flex-1">
                <Text class={item().danger ? "text-sm text-destructive" : "text-sm text-foreground"}>
                  {item().label}
                </Text>
                <If when={Boolean(item().description)}>
                  <Text class="text-xs text-muted-foreground">{item().description}</Text>
                </If>
              </View>
              <If when={item().id === props.selected}>
                <Text class="text-sm text-foreground">✓</Text>
              </If>
            </View>
          )}
        </Each>
      </Scroll>
    </Floating>
  )
}

export function Button(props: {
  id: string
  label: string
  onPress: () => void
  disabled?: boolean
  variant?: "outline" | "primary" | "danger"
  compact?: boolean
  focusRef?: (ref: ViewRef) => void
}) {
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

export function Modal(props: {
  title: string
  width?: number
  compact?: boolean
  subject?: string
  detail?: string
  alertIcon?: boolean
  description?: string
  cancel: () => void
  confirm: () => void
  action: string
  danger?: boolean
  disabled?: boolean
  children?: JSX.Element
}) {
  let cancel: ViewRef | undefined
  return (
    <Dialog
      animation="fade"
      role={props.danger ? "alertdialog" : "dialog"}
      accessibilityLabel={props.title}
      accessibilityDescription={[props.subject, props.description, props.detail].filter(Boolean).join("\n")}
      backdropStyle={{ backgroundColor: "#00000080" }}
      backdropTestID="dismiss"
      onOpen={() => {
        if (props.danger) cancel?.focus()
      }}
      onOpenChange={({ open }) => {
        if (!open) props.cancel()
      }}
      style={{ margin: "auto", width: Math.min(props.width ?? 512, windowSize().width - 32), maxHeight: "92%" }}
    >
      <View
        testID="modal"
        class={
          props.compact
            ? "shrink gap-2 rounded-2xl border border-border bg-card p-4 shadow-xl"
            : "shrink gap-4 rounded-xl border border-border bg-background px-6 py-5 shadow-xl"
        }
      >
        <View class="flex-row items-center gap-2">
          <If when={props.alertIcon}>
            <Icon name="shield" size={20} color="#f59e0b" />
          </If>
          <Text
            class={
              props.compact
                ? "min-w-0 flex-1 text-base font-semibold text-foreground"
                : "min-w-0 flex-1 text-[17px] font-semibold text-foreground"
            }
          >
            {props.title}
          </Text>
          <View
            testID="close-dialog"
            role="button"
            focusable
            accessible
            accessibilityLabel="关闭"
            class="size-6 items-center justify-center rounded-md hover:bg-accent"
            onPress={props.cancel}
          >
            <Text class="text-lg text-muted-foreground">×</Text>
          </View>
        </View>
        <If when={Boolean(props.description)}>
          <Scroll class="shrink" style={{ maxHeight: Math.max(44, windowSize().height - 166) }}>
            <View class="gap-2">
              <If when={Boolean(props.subject)}>
                <Text class="text-sm font-medium leading-5 text-foreground">{props.subject}</Text>
              </If>
              <Text class="text-sm leading-5 text-muted-foreground">{props.description}</Text>
              <If when={Boolean(props.detail)}>
                <Text class="text-sm leading-5 text-muted-foreground">{props.detail}</Text>
              </If>
            </View>
          </Scroll>
        </If>
        {props.children}
        <View class="flex-row justify-end gap-2">
          <Button
            id="cancel"
            compact={props.compact}
            label="取消"
            focusRef={(r) => {
              cancel = r
            }}
            onPress={props.cancel}
          />
          <Button
            id="confirm"
            compact={props.compact}
            variant={props.danger ? "danger" : "primary"}
            disabled={props.disabled}
            label={props.action}
            onPress={props.confirm}
          />
        </View>
      </View>
    </Dialog>
  )
}
