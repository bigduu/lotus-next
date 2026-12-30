import { mount, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { Composer } from "./Composer"
import { Transcript } from "./ChatView"
import { createConversation } from "./conversation"

// A context-local, empty live snapshot. The fixture can exercise actual
// connected-session admission without opening a socket or a system picker.
class SnapshotSocket {
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  constructor() {
    queueMicrotask(() => this.onopen?.())
  }
  send(raw: string) {
    const { type, ch } = JSON.parse(raw)
    const frame = type === "hello"
      ? { type: "welcome" }
      : { ch, seq: 1, event: { type: "snapshot", version: 1, history_committed: false, messages: [] } }
    if (type === "hello" || ch?.startsWith("message."))
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }))
  }
  close() {}
}
Object.assign(globalThis, { WebSocket: SnapshotSocket })

function Fixture() {
  const c = createConversation()
  return (
    <View class="flex-1">
      <View class="flex-row gap-2 p-2">
        <Button id="session-one" label="One" onPress={() => c.select("one")} />
        <Button id="session-two" label="Two" onPress={() => c.select("two")} />
        <Button id="new-chat" label="New" onPress={() => c.select("")} />
        <Button id="local-chat" label="Quick" onPress={c.startLocalChat} />
        <Button id="ticket" label="Ticket" onPress={() => c.referenceWork({ work_id: "t", id: "r", title: "Ticket" })} />
      </View>
      <Text>{c.info()?.title}</Text>
      <Text>{c.notice() || c.streamNotice()}</Text>
      <Transcript chat={c} />
      <Composer chat={c} welcome={!c.selected()} />
    </View>
  )
}

installTheme()
mount(Fixture)
