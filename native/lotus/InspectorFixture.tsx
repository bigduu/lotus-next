import { getKitLabels as labels } from "../lotus-kit"
import { cleanup, keymap, mount, signal, Text, Scroll, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { InspectorTools } from "./InspectorTools"
import { createPreferences } from "./preferences"
import { signIn } from "./Transport"
function Fixture() {
  const preferences = createPreferences()
  const locales = ["zh-CN", "en-US", "zh-TW", "ja-JP", "fr-FR", "hi-IN"] as const
  const owner = signal(true),
    selected = signal("s1"),
    running = signal(false),
    created = signal("2026-12-01T00:00:00Z"),
    generation = signal(0),
    refresh = signal(0)
  const chat = {
    base: () => "http://127.0.0.1:19321",
    owner,
    selected,
    running,
    features: () => ["session_compaction_status", "session_compaction_history"],
    busy: () => false,
    connecting: () => false,
    info: () => ({
      created: created(),
      birth: generation() ? (generation() === 1 ? "a" : "b").repeat(64) : undefined,
      canSend: !running(),
      waiting: false,
      running: running(),
    }),
    refreshCurrent: () => refresh.update((n) => n + 1),
  }
  // The active account or session may change underneath a confirmation.
  cleanup(keymap.bind({
    "mod+b": () => generation.update(n => n + 1),
    "mod+i": () => void signIn(chat.base(), { remote: false, method: "device", secret: "" }),
  }, { when: "always", overFocused: true }))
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
        <If when={!!generation()}><Text>{"Generation " + generation()}</Text></If>
        <InspectorTools chat={chat} />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
