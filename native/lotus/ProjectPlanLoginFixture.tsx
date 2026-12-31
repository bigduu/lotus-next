import { cleanup, keymap, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { createManagerGoals } from "./ProjectGoalController"
import { ProjectGoalBody } from "./ProjectGoalPanel"
import { createPersonalReports } from "./ProjectReportsController"
import { ProjectReportsPanel } from "./ProjectReportsPanel"
import { signIn } from "./Transport"

// Keep the same actor selected while a second pane signs in. Only an explicit
// reconnect asks the original pane to verify a new visit to this actor.
function Fixture() {
  const chat = createConversation()
  const manager = createManagerGoals(chat)
  const reports = createPersonalReports(chat)
  const login = signal("")
  async function replace(origin: string) {
    await signIn(origin, { method: "device", remote: false, secret: "" })
    login.set(origin === chat.base() ? "new-login" : "other-login")
  }
  async function reconnect() {
    login.set("connecting")
    await chat.connect(chat.base(), chat.selected())
    login.set("connect-finished")
  }
  // A second pane can sign in while this pane's inbox owns the keyboard.
  cleanup(keymap.bind({ "mod+j": () => void replace(chat.base()) }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1 bg-background">
      <Button id="replace-login" label="Replace login" onPress={() => void replace(chat.base())} />
      <Button id="sign-in-elsewhere" label="Other host" onPress={() => void replace("http://127.0.0.1:19368")} />
      <Button id="reconnect" label="Reconnect" onPress={() => void reconnect()} />
      <Button id="toggle-panel" label="Panel" onPress={() => chat.panel.set(chat.panel() ? null : "session")} />
      <If when={!!login()}><Text testID={login()}>{login()}</Text></If>
      <If when={!!manager.entry()}>
        <Button id="open-goals" label="Goals" onPress={manager.open} />
      </If>
      <If when={!!reports.entry()}>
        <Button id="open-inbox" label="Reports" onPress={reports.open} />
        <If when={!!reports.unread()}><Text testID="unread-count">{String(reports.unread())}</Text></If>
      </If>
      <If when={manager.opened() && !!manager.entry()}>
        <ProjectGoalBody scope={manager.entry()!} register={() => {}} close={manager.close} />
      </If>
      <If when={reports.opened() && !!reports.entry()}>
        <ProjectReportsPanel scope={reports.entry()!} close={reports.close} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
