import { keymap } from "nsh"
import { SnapshotSocket } from "./SnapshotSocketFixture"
import "./App"

// Finish the active chat while the real app is displaying a personal page.
keymap.bind({
  "mod+j": () => SnapshotSocket.stream?.onmessage?.({ data: JSON.stringify({
    ch: "message.one", seq: 2, control: { type: "terminal", reason: "complete" },
  }) }),
}, { when: "always", overFocused: true })
