import { createPreferences } from "./preferences"
import { mount, signal, Scroll, Text, View } from "nsh"
import { CatalogSettings } from "./CatalogSettings"
import { installTheme } from "../lotus-theme"
function Fixture() {
  const prefs = createPreferences()
  const section = signal("mcp")
  const host = signal("http://127.0.0.1:19351")
  let changeOnWrite = false
  const dirty = signal(false),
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
        <Text>{dirty() ? "待保存" : "已同步"}</Text>
      </View>
      <Scroll class="min-h-0 flex-1">
        <CatalogSettings
          sessionId="child-1"
          tab={section()}
          base={host()}
          onDirty={dirty.set}
          onMcp={() => section.set("mcp")}
          onWriting={(value) => {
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
