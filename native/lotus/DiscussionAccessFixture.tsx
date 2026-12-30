import { host, mount, signal, Text } from "nsh"
import { discussionService, roomFeature } from "./DiscussionService"

// Observe both overlapping requests before checking the next real service call.
// The normal UI serializes edits, so this fixture exercises the transport directly.
async function race(action: unknown) {
  if (action !== "post" && action !== "verify") throw Error("missing test action")
  const api = discussionService("http://127.0.0.1:19321", [roomFeature], () => true)
  const [room] = await api.rooms()
  const outcome = (result: Promise<unknown>) => result.then(() => "ok", (e) => String(e.message))
  const earlier = outcome(action === "verify" ? api.verify() : api.post(room, {
    text: "test message", mention: null, operation_id: "3430bb9e-1dd3-11b2-b498-002100010010",
  }))
  const latest = await outcome(api.verify())
  const old = await earlier
  return [latest, old, await outcome(api.read(room))].join("|")
}

function Fixture() {
  const result = signal("")
  void race(host.params.action).then(result.set)
  return <If when={!!result()}><Text testID="access-outcomes">{result()}</Text></If>
}
mount(Fixture)
