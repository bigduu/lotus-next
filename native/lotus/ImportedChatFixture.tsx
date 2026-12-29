// Simulate an owned, imported local profile with the test's isolated network.
import { mount, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { Composer } from "./Composer"
import { admitEngine, managedOrigin } from "./Transport"
import { bindProfile } from "./ProfileIdentity"

function Fixture() {
  admitEngine()
  bindProfile("a".repeat(32), true)
  const chat = createConversation(false, false)
  void chat.connect(managedOrigin, "one")
  return (
    <View class="flex-1 justify-end">
      <Text>{chat.panel() || chat.notice() || chat.info()?.title}</Text>
      {/* Synthetic transport has no push stream. Expose a separate online transition. */}
      <View testID="connect-channel" onPress={() => chat.online.set(true)}>
        <Text>{chat.online() ? "Online" : "Connect"}</Text>
      </View>
      <View testID="send-from-keyboard" onPress={() => void chat.send()}>
        <Text>Submit</Text>
      </View>
      <Composer chat={chat} />
    </View>
  )
}
installTheme()
mount(Fixture)
