import { keymap, Storage } from "nsh"
import { SnapshotSocket } from "./SnapshotSocketFixture"
import { signIn } from "./Transport"
import "./App"

let seq = 1
keymap.bind({
  "mod+j": () => SnapshotSocket.stream?.onmessage?.({ data: JSON.stringify({
    ch: "message.one", seq: ++seq, control: { type: "terminal", reason: "complete" },
  }) }),
  "mod+i": async () => {
    await signIn((await Storage.getItem("lotus.backend"))!, { remote: false, method: "device", secret: "" })
    await Storage.setItem("fixture.replaced", "yes")
  },
}, { when: "always", overFocused: true })
