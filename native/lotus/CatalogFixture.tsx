import { createPreferences } from "./preferences"
import { cleanup, host as runtime, keymap, mount, signal, Scroll, Text, View } from "nsh"
import { CatalogSettings } from "./CatalogSettings"
import { jianduClipboard } from "./CatalogJiandu"
import { signIn } from "./Transport"
import { installTheme } from "../lotus-theme"
function Fixture() {
  // Never send a test command to the system clipboard, including on AppKit.
  const copies = signal(0)
  let pending: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(pending))
  jianduClipboard.writeText = async (value) => {
    const client = JSON.parse(value).mcpServers.jiandu
    if (client.command !== "/fixture/jiandu" || client.args[1] !== "/fixture/private") return "failed"
    copies.update(count => count + 1)
    if (runtime.params.reconnect === "afterCopy") pending = setTimeout(() => void reconnect(), 280)
    return "written"
  }
  const prefs = createPreferences()
  const section = signal("mcp")
  const host = signal("http://127.0.0.1:19351")
  const replaced = signal(false)
  async function reconnect() {
    await signIn(host(), { remote: false, method: "password", secret: "" })
    replaced.set(true)
  }
  // Simulate a second window replacing the login while this one has a modal.
  if (runtime.params.reconnect === "manual") {
    cleanup(keymap.bind({ "mod+j": () => void reconnect() }, { when: "always", overFocused: true }))
  }
  let changeOnWrite = false
  const dirty = signal(false),
    writing = signal(false),
    saved = signal(0)
  return (
    <View class="flex-1 bg-background p-2">
      <View class="flex-row flex-wrap gap-1">
        <Each
          of={["mcp", "plugins", "skills", "prompts", "schedules", "jiandu", "permissions", "masking"]}
          key={(s) => s}
        >
          {(key) => (
            <View role="button" testID={"tab-" + key()} onPress={() => section.set(key())} class="p-1">
              <Text>{key()}</Text>
            </View>
          )}
        </Each>
        <View role="button" testID="switch-host" onPress={() => host.set("http://127.0.0.1:19352")} class="p-1">
          <Text>切换</Text>
        </View>
        <View role="button" testID="queue-host" onPress={() => { changeOnWrite = true }} class="p-1">
          <Text>→</Text>
        </View>
        <View testID="catalog-english" onPress={() => prefs.change({ locale: "en-US" })}>
          <Text>English</Text>
        </View>
        <Text>{"策略更新 " + saved()}</Text>
        <If when={copies() > 0}><Text>{"copies=" + copies()}</Text></If>
        <If when={runtime.params.reconnect === "manual" || runtime.params.reconnect === "afterCopy"}>
          <View role="button" testID="catalog-reconnect" onPress={() => void reconnect()}>
            <Text>{replaced() ? "replaced" : "reconnect"}</Text>
          </View>
        </If>
        <Text>{dirty() ? "待保存" : "已同步"}</Text>
        <If when={writing()}><Text testID="fixture-saving">saving</Text></If>
      </View>
      <Scroll class="min-h-0 flex-1">
        <CatalogSettings
          sessionId="child-1"
          tab={section()}
          base={host()}
          onDirty={dirty.set}
          onMcp={() => section.set("mcp")}
          onWriting={(value) => {
            writing.set(value)
            if (value && changeOnWrite) queueMicrotask(() => host.set("http://127.0.0.1:19352"))
          }}
          onSaved={() => saved.update((n) => n + 1)}
        />
      </Scroll>
    </View>
  )
}
installTheme()
mount(Fixture)
