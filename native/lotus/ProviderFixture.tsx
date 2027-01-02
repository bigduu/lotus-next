// The harness supplies isolated storage and network fixtures.
import { createPreferences } from "./preferences"
import { host, mount, Scroll, signal, Text, View } from "nsh"
import { signIn } from "./Transport"
import { ProviderSettings } from "./ProviderSettings"
import { installTheme } from "../lotus-theme"
function Fixture() {
  const prefs = createPreferences()
  const tab = signal("")
  const owner = signal(true), other = signal(false)
  const ready = signal(false), replaced = signal(false)
  async function replace() {
    await signIn("http://127.0.0.1:19329", { remote: false, method: "device", secret: "" })
    replaced.set(true)
  }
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
      <If when={host.params.switchHost === true}>
        <View class="flex-row gap-4">
          <View testID="replace-provider-login" onPress={() => void replace()}>
            <Text>{replaced() ? "Replaced" : "Login"}</Text>
          </View>
          <View testID="switch-provider-host" onPress={() => other.set(!other())}><Text>Host</Text></View>
          <View testID="toggle-provider-owner" onPress={() => owner.set(!owner())}><Text>Owner</Text></View>
        </View>
      </If>
      <Scroll testID="provider-scroll" class="flex-1">
        <ProviderSettings
          magpie
          tab={tab()}
          base={other() ? "http://127.0.0.1:19330" : "http://127.0.0.1:19329"}
          owner={owner()}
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
