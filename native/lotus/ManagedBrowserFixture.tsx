import { cleanup, mount, View } from "nsh"
import { BrowserPanel } from "./BrowserPanel"
import { createConversation } from "./conversation"
import { admitEngine, managedOrigin, revokeEngine } from "./Transport"

function Fixture() {
  const chat = createConversation(false, false)
  admitEngine(async () => ({ ok: false, code: "stale" }))
  cleanup(revokeEngine)
  chat.base.set(managedOrigin)
  chat.selected.set("one")
  return <BrowserPanel chat={chat} width={480} controls={<View />} switcher={<View />} />
}

mount(Fixture)
