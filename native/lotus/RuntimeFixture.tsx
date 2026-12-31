import { createPreferences } from "./preferences"
import { mount, signal, Scroll, Text, View } from "nsh"
import { RuntimeSettings } from "./RuntimeSettings"
import { installTheme } from "../lotus-theme"
function Fixture() {
  const prefs = createPreferences()
  const tab = signal("system"),
    owner = signal(false),
    stateFirst = signal(false),
    maintenance = signal(0),
    dirty = signal(false)
  return (
    <Scroll class="flex-1 bg-background">
      <View class="gap-4 p-6">
        <View class="flex-row flex-wrap gap-3">
          <Each of={["system", "env", "notifications", "clusters", "config-share", "metrics"]} key={(key) => key}>
            {(key) => (
              <View testID={key()} onPress={() => tab.set(key())}>
                <Text>{key()}</Text>
              </View>
            )}
          </Each>
          <View testID="state-first" onPress={() => stateFirst.set(!stateFirst())}>
            <Text>feature</Text>
          </View>
          <View testID="owner" onPress={() => owner.set(!owner())}>
            <Text>{dirty() ? "dirty" : "ready"}</Text>
          </View>
        </View>
        <View testID="english" onPress={() => prefs.change({ locale: "en-US" })}>
          <Text>English</Text>
        </View>
        <Text>{"列表刷新 " + maintenance()}</Text>
        <RuntimeSettings
          advanced
          onSessionsChanged={async () => {
            maintenance.update((n) => n + 1)
          }}
          tab={tab()}
          owner={owner()}
          supportsStateFirst={stateFirst()}
          base="http://127.0.0.1:19321"
          onDirty={(v) => dirty.set(v)}
        />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
