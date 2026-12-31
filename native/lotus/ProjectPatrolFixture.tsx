import { mount, signal, Scroll, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
import { ProjectWorkbench } from "./ProjectWorkbench"

function Fixture() {
  createPreferences()
  const selected = signal("manager"), owner = signal(true), online = signal(true)
  const chat = {
    selected, owner, online, base: () => "http://127.0.0.1:19321",
    info: () => ({ created: "2026-01-02T00:00:00Z", projectId: "p1" }),
    features: () => [], busy: () => false, connecting: () => false, workFocus: () => "w",
    select: selected.set, referenceWork() {},
  }
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-wrap">
        <Button compact id="revoke" label="Revoke" onPress={() => owner.set(false)} />
        <Button compact id="leave" label="Leave" onPress={() => selected.set("")} />
        <Button compact id="connection" label="Connection" onPress={() => online.set(!online())} />
      </View>
      <Text>{online() ? "online" : "offline"}</Text>
      <Scroll class="flex-1"><ProjectWorkbench chat={chat} /></Scroll>
    </View>
  )
}
installTheme()
mount(Fixture)
