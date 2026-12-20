// The harness supplies isolated storage and network fixtures.
import { createPreferences } from "./preferences"
import { mount, Scroll, signal, Text, View } from "nsh"
import { ProviderSettings } from "./ProviderSettings"
import { installTheme } from "../lotus-theme"
function Fixture() {
  const prefs = createPreferences()
  const tab = signal("")
  const ready = signal(false)
  const dirty = signal(false),
    saved = signal(0)
  return (
    <View class="flex-1">
      <View class="flex-row gap-3">
        <Each of={["providers", "model-limits", "retry"]} key={(name) => name}>
          {(name) => (
            <View testID={name()} onPress={() => tab.set(name())}>
              <Text>{name()}</Text>
            </View>
          )}
        </Each>
        <View testID="provider-french" onPress={() => prefs.change({ locale: "fr-FR" })}>
          <Text>Français</Text>
        </View>
        <If when={ready()}>
          <Text>model-ready</Text>
        </If>
        <Text>{(dirty() ? "edited" : "clean") + "-" + saved()}</Text>
      </View>
      <Scroll class="flex-1">
        <ProviderSettings
          magpie
          tab={tab()}
          base="http://127.0.0.1:19329"
          onModelReady={() => ready.set(true)}
          onDirty={(value) => dirty.set(value)}
          onSaved={() => saved.set(saved() + 1)}
        />
      </Scroll>
    </View>
  )
}
installTheme()
mount(Fixture)
