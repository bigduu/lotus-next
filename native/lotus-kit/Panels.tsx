import { PanResponder, Scroll, Text, View, signal, token } from "nsh"
import { IconButton } from "./Button"
import { focusRing } from "./tokens"

export interface ResizeHandleProps {
  id: string
  label: string
  width: number
  edge: "left" | "right"
  initial: number
  onResize: (width: number) => void
  onCommit: () => void
}

/** One coordinate origin for the entire drag, including when the view moves. */
export function ResizeHandle(p: ResizeHandleProps) {
  const moving = signal(false)
  const direction = () => (p.edge === "right" ? 1 : -1)
  let start = 0
  function commit() {
    moving.set(false)
    p.onCommit()
  }
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      start = p.width
      moving.set(true)
    },
    onPanResponderMove: (_, g) => p.onResize(Math.round(start + g.dx * direction())),
    onPanResponderRelease: () => commit(),
    onPanResponderTerminate: () => {
      p.onResize(start)
      commit()
    },
  })
  return (
    <View
      testID={p.id}
      accessibilityLabel={p.label}
      focusable
      accessible
      {...pan.panHandlers}
      class="w-1 shrink-0 items-center justify-center hover:bg-accent"
      focusVisibleStyle={focusRing()}
      hitSlop={4}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight")
          p.onResize(p.width + (e.key === "ArrowLeft" ? -16 : 16) * direction())
        else if (e.key === "Enter" || e.key === "Home") p.onResize(p.initial)
        else return
        commit()
      }}
    >
      <View class="h-9 w-1 rounded-full" style={{ backgroundColor: token(moving() ? "primary" : "border") }} />
    </View>
  )
}

export interface TabItem {
  value: string
  label: string
}
export interface TabsProps {
  id: string
  items: TabItem[]
  orientation?: "horizontal" | "vertical"
  value: string
  onSelect: (id: string) => void
  onClose?: (id: string) => void
  onReorder?: (items: string[]) => void
}
export function moveTab(items: string[], from: string, to: string) {
  const start = items.indexOf(from),
    end = items.indexOf(to)
  if (start === -1 || end === -1 || start === end) return items
  const next = items.slice()
  next.splice(start, 1)
  next.splice(end, 0, from)
  return next
}
export function Tabs(p: TabsProps) {
  return (
    <If
      when={p.orientation === "vertical"}
      else={
        <Scroll horizontal class="h-10 shrink-0">
          <TabRows {...p} />
        </Scroll>
      }
    >
      <TabRows {...p} />
    </If>
  )
}

function TabRows(p: TabsProps) {
  const vertical = () => p.orientation === "vertical"
  const ids = () => p.items.map((t) => t.value)
  const move = (from: string, to: string) => p.onReorder?.(moveTab(ids(), from, to))
  return (
    <View testID={p.id} class={vertical() ? "gap-1" : "flex-row items-center gap-1 px-3"}>
      <Each of={p.items} key={(t) => t.value}>
        {(tab, index) => (
          <View
            class={
              p.value === tab().value
                ? "flex-row items-center rounded-lg bg-accent"
                : "flex-row items-center rounded-lg hover:bg-muted"
            }
            dragValue={p.onReorder ? p.id + "/" + tab().value : null}
            onDrop={(e) => {
              if (typeof e.value === "string" && e.value.startsWith(p.id + "/"))
                move(e.value.slice(p.id.length + 1), tab().value)
            }}
          >
            <View
              testID={p.id + "-" + tab().value}
              accessible
              role="button"
              focusable
              accessibilityLabel={tab().label}
              class={vertical() ? "h-8 min-w-0 flex-1 justify-center px-2" : "h-8 justify-center px-2"}
              focusVisibleStyle={focusRing()}
              onKeyDown={(e) => {
                const next = vertical() ? "ArrowDown" : "ArrowRight"
                const previous = vertical() ? "ArrowUp" : "ArrowLeft"
                if (e.key === next || e.key === previous) {
                  const target = p.items[index() + (e.key === next ? 1 : -1)]
                  if (target) {
                    if (e.modifiers.shift) move(tab().value, target.value)
                    else p.onSelect(target.value)
                  }
                }
              }}
              onPress={() => p.onSelect(tab().value)}
            >
              <Text
                class={
                  vertical()
                    ? "truncate text-sm text-foreground"
                    : p.value === tab().value
                      ? "text-xs font-semibold text-foreground"
                      : "text-xs text-muted-foreground"
                }
              >
                {tab().label}
              </Text>
            </View>
            <If when={!!p.onClose}>
              <IconButton
                id={p.id + "-close-" + tab().value}
                icon="close"
                label={"× " + tab().label}
                onPress={() => p.onClose?.(tab().value)}
              />
            </If>
          </View>
        )}
      </Each>
    </View>
  )
}
