import { createPreferences } from "./preferences"
import { mount, signal, Text, View, Scroll } from "nsh"
import { createConversation } from "./conversation"
import { RuntimeSettings } from "./RuntimeSettings"
import { installTheme } from "../lotus-theme"
function Fixture() {
  const prefs = createPreferences()
  const chat = createConversation()
  const writing = signal(false)
  return (
    <Scroll class="flex-1 bg-background">
      <View class="p-4 gap-2">
        <Text>{writing() ? "pending" : "ready"}</Text>
        <View testID="select-english" onPress={() => prefs.change({ locale: "en-US" })}>
          <Text>English</Text>
        </View>
        <View testID="replace-selection" onPress={() => chat.selected.set("other")}>
          <Text>Change selection</Text>
        </View>
        <Text>{chat.loading() ? "loading" : chat.info()?.title}</Text>
        <Text>
          {chat
            .rows()
            .map((r) => r.content)
            .join("")}
        </Text>
        <RuntimeSettings chat={chat} tab="system" owner={chat.owner()} base={chat.base()} onWriting={writing.set} />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
