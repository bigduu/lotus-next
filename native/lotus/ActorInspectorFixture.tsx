import { mount, signal, Scroll, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { childApprovalHints } from "./ActorScope"
import { Actors } from "./ActorInspector"
import { watchActorChanges } from "./ActorEvents"
import { createPreferences } from "./preferences"
import { admitEngine, managedOrigin, type StreamSocket } from "./Transport"
import { bindProfile } from "./ProfileIdentity"
import type { Conversation } from "./conversation"

function Fixture() {
  createPreferences()
  const base = signal("http://127.0.0.1:19321"), owner = signal(true), selected = signal("root"), birth = signal("first")
  const closed = signal(0), watching = signal("")
  const chat = {
    selected, owner, base, connecting: () => false,
    info: () => ({ birth: birth() }),
  } as unknown as Conversation
  const hints = childApprovalHints(chat)
  let active: StreamSocket | undefined
  function emit(frame: unknown) {
    active?.onmessage?.({ data: JSON.stringify(frame) })
  }
  const connect = () => {
    const ws: StreamSocket = {
      send(data) {
        const frame = JSON.parse(data)
        if (frame.type === "hello") emit({ type: "welcome" })
        if (frame.type === "subscribe_tree") watching.set(frame.ch)
        if (frame.type === "subscribe") watching.set(frame.ch)
        if (frame.type === "unsubscribe") watching.set("tree." + selected())
      },
      close() { closed.update(n => n + 1); watching.set("") },
      onopen: null, onmessage: null, onerror: null, onclose: null,
    }
    active = ws
    setTimeout(() => ws.onopen?.(), 0)
    return ws
  }
  const change = (seq: number, reason = "changed") =>
    emit({ ch: "tree.root", seq, control: {
      type: "actor_snapshot_required", cursor: "at1-" + "a".repeat(64) + "-" + seq, reason,
    } })
  return (
    <View class="flex-1 bg-background gap-1">
      <Text>{"watch " + watching()}</Text>
      <Text>{"closed " + closed()}</Text>
      <View class="flex-row flex-wrap">
        <Button compact id="burst" label="Burst" onPress={() => { change(2); change(4); change(3) }} />
        <Button compact id="gap" label="Gap" onPress={() => change(5, "gap")} />
        <Button compact id="later" label="Later" onPress={() => change(6)} />
        <Button compact id="revoke" label="Revoke" onPress={() => owner.set(false)} />
        <Button compact id="switch" label="Switch" onPress={() => selected.update(id => id === "root" ? "next" : "root")} />
        <Button compact id="birth" label="Replace" onPress={() => birth.set("second")} />
        <Button compact id="profile" label="Profile" onPress={() => {
          if (base() === managedOrigin) return bindProfile("b".repeat(32))
          admitEngine()
          bindProfile("a".repeat(32))
          base.set(managedOrigin)
        }} />
        <Button compact id="offer" label="Pending"
          onPress={() => hints.publish(hints.scope(), [{ session: "actor-0", attempt: 1 }])} />
        <Button compact id="resolved" label="Resolved" onPress={hints.clear} />
        <Button compact id="lost" label="Offline" onPress={() => active?.onclose?.()} />
      </View>
      <Scroll class="flex-1">
        <Actors chat={chat}
          watch={(origin, id, cursor, notify) => watchActorChanges(origin, id, cursor, notify, connect)}
          messages={() => Object.assign(() => {}, { resumeActivity() {} })} />
      </Scroll>
    </View>
  )
}
installTheme()
mount(Fixture)
