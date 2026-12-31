import { host, mount, Scroll, signal, Text, View } from "nsh"
import { Floating, Tabs } from "../lotus-kit"
import { installTheme } from "../lotus-theme"

function Fixture() {
  const tabs = signal(["details", "files", "browser"])
  const selected = signal("browser")
  const closed = signal<string[]>([])
  const open = signal(false)
  function items() {
    return (
      <Tabs
        id="tools"
        items={tabs().map(value => ({ value, label: value }))}
        orientation={host.params.mode === "horizontal" ? "horizontal" : "vertical"}
        value={selected()}
        onReorder={ids => tabs.set(ids)}
        onSelect={id => selected.set(id)}
        onClose={id => {
          closed.update(old => [...old, id])
          tabs.update(old => old.filter(i => i !== id))
        }}
      />
    )
  }
  return (
    <View class="flex-1 p-4">
      <Text>{"order " + tabs().join(",")}</Text>
      <Text>{"selected " + selected()}</Text>
      <Text>{"closed " + closed().join(",")}</Text>
      <If when={host.params.mode === "popup"} else={items()}>
        <Floating
          width={256}
          open={open()}
          onOpenChange={next => open.set(next)}
          trigger={<View testID="menu" role="button"><Text>Open</Text></View>}
        >
          <Scroll class="min-h-0 shrink">
            <Text>Menu</Text>
            {items()}
          </Scroll>
        </Floating>
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
