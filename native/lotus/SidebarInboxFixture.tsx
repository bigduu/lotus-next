import { cleanup, host, keymap, mount, signal, Storage, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import type { SessionItem } from "./BambooChat"
import type { Conversation } from "./conversation"
import { SessionList } from "./SessionList"
import { ActivityFilters, createSessionActivity } from "./SessionActivity"
import { bindProfile } from "./ProfileIdentity"
import { createPreferences } from "./preferences"
import { admitEngine, managedOrigin } from "./Transport"

function DuringWrite(props: { chat: Conversation; advance: () => void; switchHost: () => void }) {
  const model = createSessionActivity(props.chat), complete = signal(false)
  async function race() {
    if (host.params.race === "parallel")
      await Storage.setItem("lotus.session.read.v1", String(host.params.newer))
    const result = model.markRead()
    if (host.params.race === "switch") props.switchHost()
    else if (host.params.race !== "parallel") props.advance()
    await result
    complete.set(true)
  }
  return (
    <View>
      <ActivityFilters model={model} reset={() => {}} />
      <Button id="race" label="During local write" onPress={() => void race()} />
      <Text>{complete() ? "finished" : "ready"}</Text>
    </View>
  )
}

function Fixture() {
  const prefs = createPreferences()
  const pages: SessionItem[][] = JSON.parse(String(host.params.pages))
  const index = signal(0), selected = signal("selected"), notice = signal(""), query = signal("")
  const base = signal(host.params.profile ? managedOrigin : "http://127.0.0.1:19321")
  if (host.params.profile) {
    admitEngine()
    bindProfile("A")
  }
  const list = () => pages[index()]!
  const next = () => index.set((index() + 1) % pages.length)
  cleanup(keymap.bind({ "mod+j": next }, { when: "always", overFocused: true }))
  const switchHost = () => host.params.profile ? bindProfile("B") : base.set("http://127.0.0.1:19322")
  const chat = {
    base, selected, notice, list, total: () => list().length, features: () => [],
    owner: () => true, localRecovery: () => host.params.persist !== false,
    busy: () => false, connecting: () => false, info: () => null, running: () => false,
    beginRename: () => async () => false,
    refreshList: () => {}, select: selected.set,
  } as unknown as Conversation
  return (
    <View class="flex-1 flex-row">
      <View style={{ width: 208 }}>
        <If when={!!host.params.race} else={<SessionList chat={chat} query={query()} close={() => {}} />}>
          <DuringWrite chat={chat} advance={next} switchHost={switchHost} />
        </If>
      </View>
      <View>
        <Text>{"selected " + selected()}</Text>
        <Text>{prefs.prefs().locale}</Text>
        <Text>{notice()}</Text>
        <Text>{"page " + index()}</Text>
        <Button id="search" label="Search" onPress={() => query.set(query() ? "" : "run")} />
        <Button id="next" label="Next" onPress={next} />
        <Button id="switch" label="Switch" onPress={switchHost} />
      </View>
    </View>
  )
}
mount(Fixture)
