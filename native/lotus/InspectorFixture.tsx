import { getKitLabels as labels } from "../lotus-kit"
import { mount, signal, Text, Scroll, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { InspectorTools } from "./InspectorTools"
import { createPreferences } from "./preferences"
function Fixture() {
  const preferences = createPreferences()
  const locales = ["zh-CN", "en-US", "zh-TW", "ja-JP", "fr-FR", "hi-IN"] as const
  const owner = signal(true),
    selected = signal("s1"),
    running = signal(false),
    created = signal("2026-12-01T00:00:00Z"),
    refresh = signal(0)
  const chat = {
    base: () => "http://127.0.0.1:19321",
    owner,
    selected,
    running,
    features: () => ["session_compaction_status", "session_compaction_history"],
    busy: () => false,
    connecting: () => false,
    info: () => ({ created: created(), canSend: !running(), waiting: false, running: running() }),
    refreshCurrent: () => refresh.update((n) => n + 1),
  }
  return (
    <Scroll class="flex-1 bg-background">
      <View class="gap-2 p-4">
        <View class="flex-row gap-3">
          <View testID="owner" onPress={() => owner.set(!owner())}>
            <Text>权限</Text>
          </View>
          <View testID="run" onPress={() => running.set(!running())}>
            <Text>运行</Text>
          </View>
          <View testID="supervisor" onPress={() => selected.set("bamboo-default-supervisor")}>
            <Text>主管</Text>
          </View>
          <View
            testID="locale"
            onPress={() =>
              preferences.change({
                locale: locales[(locales.indexOf(preferences.prefs().locale) + 1) % locales.length],
              })
            }
          >
            <Text>{preferences.prefs().locale}</Text>
            <Text>{labels().search + " · " + labels().wrap}</Text>
          </View>
          <Text>{"刷新 " + refresh()}</Text>
        </View>
        <InspectorTools chat={chat} />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
