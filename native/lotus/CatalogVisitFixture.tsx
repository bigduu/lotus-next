import { cleanup, keymap, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { Settings } from "./Settings"
import { signIn } from "./Transport"

function Fixture() {
  const c = createConversation(), replacements = signal(0)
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
