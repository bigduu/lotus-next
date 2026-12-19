import { mount, Scroll, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { WorkflowPanel } from "./WorkflowPanel"
import type { Conversation } from "./conversation"
import { createPreferences } from "./preferences"

function Fixture() {
  const chat = {
    base: () => "http://127.0.0.1:19372",
    selected: () => "first",
    info: () => undefined,
    owner: () => false,
    preferences: createPreferences(),
  } as unknown as Conversation
  return (
    <Scroll class="flex-1 bg-background">
      <View class="p-4">
        <WorkflowPanel chat={chat} />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
