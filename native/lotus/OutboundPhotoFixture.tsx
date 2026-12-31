import { mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { ImagePrivacy } from "./ImagePrivacy"
import { signIn } from "./Transport"

// An in-process stream, including the message snapshot and both image legs.
// No network socket, image picker or host clipboard is involved.
class ImageSocket {
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  constructor() { queueMicrotask(() => this.onopen?.()) }
  send(raw: string) {
    const { type, ch } = JSON.parse(raw)
    const emit = (frame: object) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }))
    if (type === "hello") return emit({ type: "welcome" })
    if (ch?.startsWith("message.")) emit({
      ch, seq: 1, event: { type: "snapshot", version: 1, history_committed: false, messages: [] },
    })
    if (ch === "agent.one") {
      const session = { run_id: "one-run", session_id: "one" }
      emit({ ch, seq: 1, event: { ...session, type: "execution_started" } })
      emit({ ch, seq: 2, event: { ...session, type: "image_request_status", chat: "held", vision: "failed" } })
      emit({ ch, seq: 3, control: { type: "terminal" } })
    }
  }
  close() {}
  addEventListener() {}
}
Object.assign(globalThis, { WebSocket: ImageSocket })

function Fixture() {
  const c = createConversation()
  const replaced = signal(false)
  async function reconnect(other: boolean) {
    await signIn(other ? "http://127.0.0.1:19352" : c.base(), { remote: false, method: "password", secret: "" })
    replaced.set(true)
  }
  const refused = signal(false)
  const privacy = { ...c, photoOffer: () => refused() }
  function stage() {
    c.images.replace([{ id: "local", type: "image/png", name: "private", size: 1, base64: "AA==" }])
  }
  return (
    <View class="flex-1">
      <Text>{c.localText() && c.images.items().length ? "staged in Quick" : c.info()?.title}</Text>
      <If when={c.images.items().length > 0}><Text testID="staged">Staged</Text></If>
      <If when={replaced()}><Text>replaced</Text></If>
      <Button id="reconnect" label="Replace login" onPress={() => void reconnect(false)} />
      <Button id="other" label="Other host" onPress={() => void reconnect(true)} />
      <Button id="next" label="Next" onPress={() => c.select("two")} />
      <Button id="stage" label="Stage" onPress={stage} />
      <Button id="refuse" label="Refuse" onPress={() => refused.set(!refused())} />
      <Button id="quick" label="Quick" onPress={() => {
        c.startLocalChat()
        stage()
      }} />
      <ImagePrivacy chat={privacy} />
    </View>
  )
}
installTheme()
mount(Fixture)
