// Simulate an owned, imported local profile with the test's isolated network.
import { effect, mount, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { ResumeTurn } from "./MessageActions"
import { Composer } from "./Composer"
import { admitEngine, managedOrigin } from "./Transport"
import { bindProfile } from "./ProfileIdentity"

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
      <Text>{chat.preferences.prefs().completion ? "Predictions on" : "Predictions off"}</Text>
      <View testID="send-from-keyboard" onPress={() => void chat.send()}>
        <Text>Submit</Text>
      </View>
      <ResumeTurn chat={chat} />
      <Composer chat={chat} />
    </View>
  )
}
installTheme()
mount(Fixture)
