import { Scroll, Text, View, token, type ViewRef, type JSX } from "nsh"
import { Floating } from "./Floating"

export type Choice = {
  id: string
  label: string
  description?: string
  glyph?: JSX.Element
  disabled?: boolean
  danger?: boolean
}

export interface MenuProps {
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
}

export function Menu(props: MenuProps) {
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
