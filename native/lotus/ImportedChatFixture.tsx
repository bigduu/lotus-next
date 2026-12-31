// Simulate an owned, imported local profile with the test's isolated network.
import { effect, mount, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { ResumeTurn } from "./MessageActions"
import { Composer } from "./Composer"
import { SideChat } from "./SideChat"
import { admitEngine, managedOrigin } from "./Transport"
import { bindProfile, nativeProfileScope } from "./ProfileIdentity"

function Fixture() {
  admitEngine()
  bindProfile("a".repeat(32), true)
  const chat = createConversation(false, false)
  // A synthetic HTTP table cannot provide a message stream snapshot.
  // Keep execution readiness independent of platform reconnect timing.
  effect(() => {
    if (chat.info() && !chat.online()) chat.online.set(true)
  })
  void chat.connect(managedOrigin, "one")
  return (
    <View class="flex-1 justify-end">
      <Text>{chat.panel() || chat.notice() || chat.info()?.title}</Text>
      <Text>{chat.online() ? "Online" : "Connect"}</Text>
      <Text>{"birth-" + chat.info()?.birth?.slice(0, 4)}</Text>
      <View class="flex-row gap-4">
        <View testID="lose-owner" onPress={() => chat.owner.set(false)}><Text>Revoke</Text></View>
        <View testID="other-profile" onPress={() =>
          bindProfile((nativeProfileScope(managedOrigin) === "a".repeat(32) ? "b" : "a").repeat(32), true)
        }><Text>Other profile</Text></View>
        <View testID="reconnect" onPress={() => void chat.connect(managedOrigin, "one")}><Text>Reconnect</Text></View>
        <View testID="pending-retry" onPress={() => chat.sideIntent.set({
          signature: "retry", request: {
            id: "retry", source_generation: "one", expected_chat_id: "chat", previous_turn_id: "earlier",
          },
        })}><Text>Pending retry</Text></View>
      </View>
      <Text>{chat.unsavedForHandoff() ? "Return blocked" : "Return ready"}</Text>
      <View testID="refresh-imported" onPress={chat.refreshCurrent}><Text>Refresh</Text></View>
      <View testID="switch-imported" onPress={() => chat.select(chat.selected() ? "" : "one")}>
        <Text>{chat.selected() ? "Leave chat" : "Reopen chat"}</Text>
      </View>
      <Text>{chat.preferences.prefs().completion ? "Predictions on" : "Predictions off"}</Text>
      <View testID="send-from-keyboard" onPress={() => void chat.send()}>
        <Text>Submit</Text>
      </View>
      <If when={chat.features().includes("session_side_chat") && !!chat.info()}>
        <View testID="remove-side-provider" onPress={() => chat.groups.update(list => list.filter(g => g.provider !== "old"))}>
          <Text>{chat.searchJump()?.message ? "Revealed " + chat.searchJump()?.message : "Remove old provider"}</Text>
        </View>
        <Each of={[chat.sideTarget()]} key={target => target}>{() => <SideChat chat={chat} />}</Each>
      </If>
      <ResumeTurn chat={chat} />
      <Composer chat={chat} />
    </View>
  )
}
installTheme()
mount(Fixture)
