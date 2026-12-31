import { cleanup, keymap, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { readSession } from "./BambooSession"
import { Composer } from "./Composer"
import { createConversation } from "./conversation"
import { createManagerGoals } from "./ProjectGoalController"
import { supervisorId } from "./ProjectService"
import { SidePanel } from "./SidePanel"
import { SupervisorInbox } from "./SupervisorInbox"
import { signIn } from "./Transport"
import { WorkspaceHeader } from "./WorkspaceHeader"

// Control stream readiness and login. Keep the actual routing, draft and dock
// mounted together, without opening a socket or restoring a saved backend.
function Fixture() {
  const c = createConversation(false, false)
  const goals = createManagerGoals(c)
  const base = "http://127.0.0.1:19321"
  c.base.set(base)
  c.selected.set(supervisorId)
  c.owner.set(true)
  c.features.set(["work_session_binding"])
  void readSession({ base, session: supervisorId }).then(c.info.set)
  // Simulate a second pane signing in again without changing the selected session.
  const signedIn = signal(false)
  let prior: ReturnType<typeof c.info> = null
  async function replace() {
    await signIn(base, { method: "device", remote: false, secret: "" })
    signedIn.set(true)
  }
  // A stream can drop while a modal owns the input focus.
  cleanup(keymap.bind({
    "mod+j": () => c.online.set(false),
    "mod+i": () => void replace(),
    "mod+shift+o": () => c.owner.set(!c.owner()),
    "mod+shift+k": () => c.selected.set(c.selected() ? "" : supervisorId),
    "mod+shift+b": () => c.connecting.set(!c.connecting()),
    "mod+shift+m": () => {
      if (c.info()) {
        prior = c.info()
        c.info.set(null)
      } else c.info.set(prior)
    },
  }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1 flex-row bg-background">
      <View class="flex-1 gap-3 p-4">
        <If when={signedIn()}><Text testID="replaced-login">New visit</Text></If>
        <WorkspaceHeader chat={c} />
        <Button id="stream" label={c.online() ? "Disconnect" : "Connect"} onPress={() => c.online.set(!c.online())} />
        <SupervisorInbox chat={c} />
        <Composer chat={c} />
      </View>
      <If when={c.panel() === "session"}>
        <SidePanel chat={c} goals={goals} width={480} />
      </If>
    </View>
  )
}

installTheme()
mount(Fixture)
