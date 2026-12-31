import { keymap } from "nsh"
import { SnapshotSocket } from "./SnapshotSocketFixture"
import { supervisorId } from "./ProjectService"
import "./App"

// A terminal event refreshes the active session independently of the editor.
let seq = 1
const finish = (id: string) => SnapshotSocket.stream?.onmessage?.({ data: JSON.stringify({
  ch: "message." + id, seq: ++seq, control: { type: "terminal", reason: "complete" },
}) })
keymap.bind({ "mod+j": () => finish("manager"), "mod+i": () => finish(supervisorId), "mod+u": () => finish("root") },
  { when: "always", overFocused: true })
