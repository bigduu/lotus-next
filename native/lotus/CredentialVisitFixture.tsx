import "./SnapshotSocketFixture"
import { effect, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation, type Conversation } from "./conversation"
import { bindProfile } from "./ProfileIdentity"
import { admitEngine, managedOrigin, revokeEngine } from "./Transport"
import { checkOwner } from "./settingsCatalog"
import { Settings } from "./Settings"

const profile = "a7".repeat(16)

function Fixture() {
  // Multiple credential sessions can share a single running supervisor.
  admitEngine()
  bindProfile(profile)
  const c = createConversation(false, false)
  const peer = createConversation(c)
  c.mirror(peer)
  c.shareList(peer)
  peer.shareList(c)
  effect(() => {
    if (peer.base() && peer.base() !== c.base() && !peer.busy() && !peer.connecting()) peer.disconnect()
  })
  const status = (pane: Conversation) => pane.connecting() ? "waiting" : !pane.base() ? "offline" :
    [pane.selected(), pane.draft(), pane.sideQuestion()].join("|")
  const login = (secret: string) => c.connect(managedOrigin, "two", { remote: false, method: "device", secret },
    c.reviewCredentials(managedOrigin, false))
  const checked = signal(false), refreshed = signal(false)
  const retries = signal(0)
  let rebind = false
  effect(() => {
    if (c.connecting() && rebind) {
      rebind = false
      setTimeout(() => bindProfile(profile), 30)
    }
  })
  function changed(origin: string) {
    const earlier = c.reviewCredentials(managedOrigin, false)
    if (origin === managedOrigin) bindProfile(profile)
    void c.connect(origin, "two", { remote: false, method: "device", secret: "test-a" }, earlier)
      .then(() => checked.set(true))
  }
  function restart() {
    bindProfile()
    revokeEngine()
    admitEngine()
    bindProfile(profile)
    c.address.set(managedOrigin)
    void c.connect(managedOrigin).then(() => retries.update(n => n + 1))
  }
  return (
    <View class="flex-1 gap-2">
      <View class="flex-row gap-1">
        <Button id="first" label="First" onPress={() => void login("test-a")} />
        <Button id="next" label="Next" onPress={() => void login("test-b")} />
        <Button id="split" label="Split" onPress={() => void peer.connect(c.base(), "two")} />
        <Button id="type" label="Type" onPress={() => {
          c.draft.set("primary draft")
          c.sideQuestion.set("primary side")
          peer.draft.set("split draft")
          peer.sideQuestion.set("split side")
        }} />
        <Button id="remember" label="Switch" onPress={() => { c.select("one"); peer.select("one") }} />
        <Button id="recheck" label="Refresh" onPress={() => void c.reloadSettings().catch(() => {}).finally(() => refreshed.set(true))} />
        <Button id="probe" label="Check" onPress={() => void checkOwner(managedOrigin).then(() => checked.set(true))} />
      </View>
      <Text>{"primary " + status(c)}</Text>
      <Text>{"secondary " + status(peer)}</Text>
      <Text>{checked() ? "checked" : ""}</Text>
      <Text>{refreshed() ? "refreshed" : ""}</Text>
      <View class="flex-row gap-1">
        <Button id="local" label="Local" onPress={() => void c.connect(managedOrigin, "two")} />
        <Button id="restart" label="Restart" onPress={restart} />
        <Button id="settings" label="Settings" onPress={() => c.panel.set("connection")} />
        <Button id="direct" label="Direct" onPress={() => void c.connect(managedOrigin, "two", {
          remote: false, method: "device", secret: "test-a",
        }).then(() => checked.set(true))} />
        <Button id="stale-visit" label="Visit" onPress={() => changed(managedOrigin)} />
        <Button id="stale-origin" label="Origin" onPress={() => changed("http://127.0.0.1:19370")} />
        <Button id="late" label="Rebind" onPress={() => { rebind = true }} />
        <Text>{"restarts-" + retries()}</Text>
        <Text>{"retained-" + c.retention.rows().length}</Text>
      </View>
      <If when={c.panel() === "connection"}>
        <Settings chat={c} secondary={peer} initial="system" />
      </If>
    </View>
  )
}

installTheme()
mount(Fixture)
