import { cleanup, mount, signal, View } from "nsh"
import { BrowserPanel } from "./BrowserPanel"
import { createConversation } from "./conversation"
import { admitEngine, managedOrigin, revokeEngine } from "./Transport"

function Fixture() {
  const chat = createConversation(false, false)
  let copied = false
  admitEngine(async (_session, _page, command) => {
    if (command.action !== "copy") return { ok: false, code: "stale" }
    if (copied) {
      await new Promise((resolve) => setTimeout(resolve, 350))
      return { ok: true, text: "late result" }
    }
    copied = true
    return { ok: true, text: "中文 Lotus" }
  })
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
