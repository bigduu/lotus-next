import { cleanup, keymap, mount, signal, Storage, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { Settings } from "./Settings"
import { signIn } from "./Transport"
import { checkOwner } from "./settingsCatalog"

function Fixture() {
  // Hold Settings open independently. The full app now retires the entire
  // connection on replacement, which would hide the catalog's own guards.
  const c = createConversation(false, false), replacements = signal(0)
  void Storage.getItem("lotus.backend").then(async origin => {
    if (!origin || !await checkOwner(origin)) return
    c.address.set(origin)
    c.base.set(origin)
    c.owner.set(true)
  })
  async function replace() {
    await signIn(c.base(), { remote: false, method: "password", secret: "" })
    replacements.update(count => count + 1)
  }
  cleanup(keymap.bind({ "mod+j": () => void replace() }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1">
      <Text>{"Replaced " + replacements()}</Text>
      <If when={!!c.base() && c.owner() && !c.connecting()}>
        <If when={c.panel() === "settings"} else={
          <Button id="open-settings" label="Settings" onPress={() => c.panel.set("settings")} />
        }>
          <Settings chat={c} initial="mcp" />
        </If>
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
