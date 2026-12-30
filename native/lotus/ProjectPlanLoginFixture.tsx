import { mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { createManagerGoals } from "./ProjectGoalController"
import { ProjectGoalBody } from "./ProjectGoalPanel"
import { signIn } from "./Transport"

// Simulate a second pane signing in again while the first pane keeps its
// manager selection. The fixture's local-bypass host requires no secrets.
function Fixture() {
  const chat = createConversation()
  const manager = createManagerGoals(chat)
  const replaced = signal(false)
  async function replace() {
    await signIn(chat.base(), { method: "device", remote: false, secret: "" })
    replaced.set(true)
  }
  return (
    <View class="flex-1 bg-background">
      <Button id="replace-login" label="Replace login" onPress={() => void replace()} />
      <If when={replaced()}><Text testID="new-login">Signed in again</Text></If>
      <If when={!!manager.entry()}>
        <ProjectGoalBody scope={manager.entry()!} register={() => {}} close={manager.close} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
