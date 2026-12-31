import { mount, Scroll, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createPreferences } from "./preferences"
import { ProjectWorkbench } from "./ProjectWorkbench"
import { Projects } from "./Projects"
import { projectClient } from "./ProjectService"
import { signIn } from "./Transport"

function Fixture() {
  createPreferences()
  const shown = signal(true), online = signal(true), account = signal(0), projects = signal(false)
  const chat = {
    base: () => "http://127.0.0.1:19321", selected: () => "manager", owner: () => true, online,
    info: () => ({ created: "2026-01-02T00:00:00Z", projectId: "p1" }),
    features: () => [], busy: () => false, connecting: () => false, workFocus: () => "w",
    select() {}, referenceWork() {},
    list: () => [], projectId: () => "p1", workspacePath: () => "/repo", setWorkspace() {}, panel: { set() {} },
  }
  const read = signal("")
  async function checkClient() {
    const client = projectClient(chat.base(), () => true)
    try {
      await client.owner()
      await client.manifest("p1")
      await client.call("tickets/scope")
      read.set("Loaded")
    } catch { read.set("Stopped") }
  }
  async function replace() {
    await signIn(chat.base(), { remote: false, method: "device", secret: "" })
    account.update(n => n + 1)
  }
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-wrap">
        <Button compact id="panel" label="Panel" onPress={() => shown.set(!shown())} />
        <Button compact id="stream" label="Stream" onPress={() => online.set(!online())} />
        <Button compact id="login" label="Login" onPress={() => void replace()} />
        <Button compact id="projects" label="Projects" onPress={() => projects.set(true)} />
        <Button compact id="client" label="Client" onPress={() => void checkClient()} />
      </View>
      <Text>{(online() ? "online " : "offline ") + account()}</Text>
      <Text>{read()}</Text>
      <If when={projects()} else={<Scroll class="flex-1"><If when={shown()}><ProjectWorkbench chat={chat} /></If></Scroll>}>
        <Projects chat={chat} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
