import { cleanup, mount, signal, View } from "nsh"
import { BrowserPanel } from "./BrowserPanel"
import { createConversation } from "./conversation"
import { admitEngine, managedOrigin, revokeEngine } from "./Transport"

function Fixture() {
  const chat = createConversation(false, false)
  admitEngine(async () => ({ ok: false, code: "stale" }))
  cleanup(revokeEngine)
  chat.base.set(managedOrigin)
  chat.selected.set("one")
  const compact = signal(false)
  return (
    <View class="flex-1">
      <BrowserPanel chat={chat} width={480} controls={<View />} switcher={<View />} />
      <View testID="resize" style={{ height: compact() ? 80 : 24 }} onPress={() => compact.set(!compact())} />
    </View>
  )
}

mount(Fixture)
