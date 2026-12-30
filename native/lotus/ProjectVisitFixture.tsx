import { cleanup, keymap, mount, Scroll, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
import { ManagerInspector, ProjectWorkbench } from "./ProjectWorkbench"
import { signIn } from "./Transport"

// Keep one pane mounted while a second pane signs in to the same test host.
function Fixture() {
  createPreferences()
  const panel = signal(""), login = signal(0), connecting = signal(false), owner = signal(true)
  const focus = signal(""), navigation = signal("")
  const chat = {
    base: () => "http://127.0.0.1:19321", selected: () => "manager", owner, connecting,
    info: () => ({ created: "2026-01-01T00:00:00.000Z", projectId: "p1" }),
    busy: () => false, online: () => true, features: () => [], workFocus: focus,
    select: (id: string) => navigation.set("Selected " + id),
    openWork: (id = "") => navigation.set("Opened " + id),
    referenceWork() {},
  }
  async function replace() {
    await signIn(chat.base(), { remote: false, method: "device", secret: "" })
    login.update(n => n + 1)
  }
  // Simulate a second window signing in while this one has an active modal.
  cleanup(keymap.bind({ "mod+j": () => void replace() }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-wrap gap-1">
        <Button compact id="work" label="Work" onPress={() => panel.set("work")} />
        <Button compact id="manager" label="Inspector" onPress={() => panel.set("manager")} />
        <Button compact id="replace-login" label="Login" onPress={() => void replace()} />
        <Button compact id="connecting" label="Connection" onPress={() => connecting.set(!connecting())} />
        <Button compact id="owner" label="Owner" onPress={() => owner.set(!owner())} />
        <Button compact id="focus" label="Focus" onPress={() => focus.set("w")} />
      </View>
      <Text>{"Login " + login()}</Text>
      <Text>{navigation()}</Text>
      <Scroll class="flex-1">
        <If when={panel() === "work"}><ProjectWorkbench chat={chat} /></If>
        <If when={panel() === "manager"}><ManagerInspector chat={chat} /></If>
      </Scroll>
    </View>
  )
}
installTheme()
mount(Fixture)
