import { mount, Scroll, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { WorkflowPanel } from "./WorkflowPanel"
import type { Conversation } from "./conversation"
import { createPreferences } from "./preferences"

function Fixture() {
  const preferences = createPreferences()
  const chat = {
    base: () => "http://127.0.0.1:19372",
    selected: () => "first",
    info: () => undefined,
    owner: () => false,
    preferences,
  } as unknown as Conversation
  return (
    <Scroll class="flex-1 bg-background">
      <View class="p-4">
        <View testID="workflow-language" onPress={() => preferences.change({ locale: "fr-FR" })}>
          <Text>{preferences.prefs().locale}</Text>
        </View>
        <WorkflowPanel chat={chat} />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
