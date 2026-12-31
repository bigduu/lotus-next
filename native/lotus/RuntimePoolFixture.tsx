import { cleanup, host, mount, Scroll, signal, Text } from "nsh"
import { installTheme } from "../lotus-theme"
import { RuntimeSettings } from "./RuntimeSettings"
import type { Conversation } from "./conversation"
import { createPreferences } from "./preferences"

// The application can replace its active connection while an operation is pending.
function Fixture() {
  createPreferences()
  const initial = "http://127.0.0.1:19321"
  const base = signal(initial), owner = signal(true), capabilities = signal<string[]>([])
  const chat = { base, owner, capabilities, connecting: () => false } as unknown as Conversation
  const writing = signal(false)
  let pending: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(pending))
  function change(value: boolean) {
    writing.set(value)
    if (!value) return
    pending = setTimeout(() => {
      if (host.params.change === "replace") capabilities.set(["another"])
      else if (host.params.change === "switch") base.set("http://127.0.0.1:19322")
      else owner.set(false)
    }, 340)
  }
  return (
    <Scroll class="flex-1 bg-background">
      <Text>{owner() && initial === base() && !capabilities().length ? "original" : "replacement"}</Text>
      <Text>{writing() ? "pending" : "free"}</Text>
      <RuntimeSettings tab="clusters" base={base()} owner={owner()} onWriting={change} chat={chat} />
    </Scroll>
  )
}
installTheme()
mount(Fixture)
