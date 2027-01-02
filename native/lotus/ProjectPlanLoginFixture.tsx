import { cleanup, keymap, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { createManagerGoals } from "./ProjectGoalController"
import { ProjectGoalBody } from "./ProjectGoalPanel"
import { createPersonalReports } from "./ProjectReportsController"
import { ProjectReportsPanel } from "./ProjectReportsPanel"
import { signIn } from "./Transport"

// Hold an already open dialog across the sign-in, even if the app would
// unload it. The dialog must also reject a late read or write on its own.
function Fixture() {
  const chat = createConversation()
  const manager = createManagerGoals(chat)
  const reports = createPersonalReports(chat)
  const login = signal("")
  const goal = signal<ReturnType<typeof manager.entry>>(undefined)
  const inbox = signal<ReturnType<typeof reports.entry>>(undefined)
  let server = "", session = ""
  async function replace(origin: string) {
    server = chat.base()
    session = chat.selected()
    if (server === origin) {
      if (manager.opened()) goal.set(manager.entry())
      if (reports.opened()) inbox.set(reports.entry())
    }
    await signIn(origin, { method: "device", remote: false, secret: "" })
    login.set(origin === server ? "new-login" : "other-login")
  }
  async function reconnect() {
    login.set("connecting")
    goal.set(undefined)
    inbox.set(undefined)
    await chat.connect(chat.base() || server, chat.selected() || session)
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
      <If when={!!goal() || (manager.opened() && !!manager.entry())}>
        <ProjectGoalBody scope={goal() ?? manager.entry()!} register={() => {}}
          close={lost => { goal.set(undefined); manager.close(lost) }} />
      </If>
      <If when={!!inbox() || (reports.opened() && !!reports.entry())}>
        <ProjectReportsPanel scope={inbox() ?? reports.entry()!}
          close={lost => { inbox.set(undefined); reports.close(lost) }} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
