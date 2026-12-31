import { cleanup, keymap, mount, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { readSession } from "./BambooSession"
import { Composer } from "./Composer"
import { createConversation } from "./conversation"
import { createManagerGoals } from "./ProjectGoalController"
import { supervisorId } from "./ProjectService"
import { SidePanel } from "./SidePanel"
import { SupervisorInbox } from "./SupervisorInbox"
import { WorkspaceHeader } from "./WorkspaceHeader"

// Control only stream readiness. Keep the actual routing, draft and dock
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
  // A stream can drop while a modal owns the input focus.
  cleanup(keymap.bind({ "mod+j": () => c.online.set(false) }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1 flex-row bg-background">
      <View class="flex-1 gap-3 p-4">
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
