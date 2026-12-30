import "./SnapshotSocketFixture"
import { mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { Transcript } from "./ChatView"
import { Composer } from "./Composer"
import { bindProfile } from "./ProfileIdentity"
import { admitEngine, revokeEngine } from "./Transport"

// Hiding a narrow or closed split unmounts the transcript and editor, but
// the parent conversation and the peer continue to own their drafts.
function Fixture() {
  admitEngine()
  bindProfile("ab".repeat(16))
  const primary = createConversation(), peer = createConversation(primary)
  primary.mirror(peer)
  const shown = signal(true)
  return (
    <View class="flex-1">
      <View class="flex-row gap-1">
        <Button id="open-peer" label="Open" disabled={!primary.base() || primary.connecting()}
          onPress={() => void peer.connect(primary.base(), "one")} />
        <Button id="toggle-peer" label="Toggle" onPress={() => shown.set(!shown())} />
        <Button id="refresh-peer" label="Refresh" onPress={() => peer.refreshCurrent()} />
        <Button id="edit-peer" label="Edit" onPress={() => peer.draft.set("later edit")} />
        <Button id="exit-host" label="Exit" onPress={() => { bindProfile(); revokeEngine() }} />
        <Text>{peer.busy() ? "saving" : "settled"}</Text>
        <Text>{peer.info() ? "read" : "not read"}</Text>
        <Text>{peer.withdrawals.items().length + " copies"}</Text>
        <Text>{peer.base() ? "connected" : "disconnected"}</Text>
        <Text>{peer.notice()}</Text>
      </View>
      <If when={shown()}>
        <Transcript chat={peer} />
        <Composer chat={peer} welcome={!peer.selected()} />
      </If>
    </View>
  )
}

installTheme()
mount(Fixture)
