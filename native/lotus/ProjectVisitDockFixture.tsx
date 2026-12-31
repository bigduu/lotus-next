import { ConversationActions } from "./ConversationActions"
import { cleanup, keymap, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { readSession, type SessionSnapshot } from "./BambooSession"
import { createConversation } from "./conversation"
import { createManagerGoals } from "./ProjectGoalController"
import { SidePanel } from "./SidePanel"
import { signIn } from "./Transport"

function Fixture() {
  const c = createConversation(false, false)
  const goals = createManagerGoals(c)
  const base = "http://127.0.0.1:19321"
  const login = signal(false), session = signal<SessionSnapshot | null>(null)
  c.base.set(base)
  c.selected.set("manager")
  c.owner.set(true)
  c.online.set(true)
  void readSession({ base, session: "manager" }).then(snapshot => {
    session.set(snapshot)
    c.info.set(snapshot)
  })
  const actions = signal(false)
  let restore: (() => void) | undefined
  async function replace() {
    restore = await signIn(base, { remote: false, method: "device", secret: "" })
    login.set(true)
  }
  cleanup(keymap.bind({ "mod+j": () => void replace() }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1 flex-row bg-background">
      <View class="flex-1 gap-2">
        <If when={!!session()}>
          <Button id="show-approvals" label="Approvals" onPress={() => actions.set(true)} />
          <Button id="show-actors" label="Actors" onPress={() => c.inspect("actors")} />
          <Button id="work" label="Work" onPress={() => c.openWork()} />
          <Button id="details" label="Details" onPress={() => c.inspect("details")} />
          <Button id="show-review" label="Review" onPress={() => c.inspect("review")} />
        </If>
        <Button id="replace-login" label="Login" onPress={() => void replace()} />
        <Button id="rollback" label="Restore" onPress={() => { restore?.(); login.set(false) }} />
        <Button id="connecting" label="Connection" onPress={() => c.connecting.set(!c.connecting())} />
        <Button id="owner" label="Owner" onPress={() => c.owner.set(!c.owner())} />
        <Button id="info" label="Info" onPress={() => c.info.set(c.info() ? null : session())} />
        <If when={actions()}><ConversationActions chat={c} /></If>
        <If when={login()}><Text>Replaced</Text></If>
      </View>
      <If when={c.panel() === "session"}><SidePanel chat={c} goals={goals} width={480} /></If>
    </View>
  )
}
installTheme()
mount(Fixture)
