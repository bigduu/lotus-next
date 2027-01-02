import { effect, host, mount, signal, Storage, Text, View } from "nsh"
import { bindProfile } from "./ProfileIdentity"
import { admitEngine, managedOrigin, revokeEngine } from "./Transport"
import { flushBeforeQuit } from "./DesktopUpdates"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { Composer } from "./Composer"
import { EnvironmentMenu } from "./DraftContext"
import { Transcript } from "./ChatView"
import { createConversation } from "./conversation"
import { SnapshotSocket } from "./SnapshotSocketFixture"
import { interruptPng } from "./PngDropFixture"

function Restarts(props: {
  chat: ReturnType<typeof createConversation>
  profile: string
  split(): boolean
  show(value: boolean): void
}) {
  const c = props.chat
  const attempts = signal(0)
  // The driver drops URLs immediately. Defer the original receiver's call
  // to model a host that finishes materializing the files after navigation.
  const delivery = signal("idle")
  let release: (() => Promise<void>) | undefined
  async function toggleDrop() {
    if (release) {
      await release()
      release = undefined
      delivery.set("delivered")
      return
    }
    const drop = c.dropFiles
    c.dropFiles = async (...args) => {
      c.dropFiles = drop
      release = () => drop(...args)
      delivery.set("held")
    }
  }
  const peer = createConversation(c)
  c.mirror(peer)
  effect(() => {
    if (peer.base() && peer.base() !== c.base() && !peer.busy() && !peer.connecting()) peer.disconnect()
  })
  const changed = signal(false)
  async function replaceBackup(text: boolean) {
    const key = "lotus.composer.recovery.v1"
    const rows = JSON.parse((await Storage.getItem(key))!)
    if (text) rows[0].value = "separate text"
    else rows[0].at--
    await Storage.setItem(key, JSON.stringify(rows))
    changed.set(true)
  }
  function exitHost() {
    bindProfile()
    revokeEngine()
  }
  async function restart(id: string, token?: string) {
    admitEngine()
    bindProfile(id)
    await c.connect(managedOrigin, c.selected() || undefined,
      token ? { method: "device", secret: token, remote: false } : undefined,
      token ? c.reviewCredentials(managedOrigin, false) : undefined)
    attempts.update((value) => value + 1)
  }
  return (
    <View class="gap-1">
      <View class="flex-row gap-1">
        <Button id="host-auto" label="Policy" onPress={() => c.applyPermissionDefault("auto")} />
        <Button id="host-exit" label="Exit host" onPress={exitHost} />
        <Button id="interrupt-stream" label="Offline" onPress={() => SnapshotSocket.stream?.onclose?.()} />
        <Button id="host-return" label="Reconnect" onPress={() => void restart(props.profile)} />
        <Button id="host-other" label="Rebind" onPress={() => void restart("b8".repeat(16))} />
        <Button id="host-close" label="Quit" onPress={() => void flushBeforeQuit(c.flushForReturn).then(exitHost)} />
        <Button id="peer-open" label="Pane" disabled={c.peerLocked()} onPress={() => void peer.connect(c.base(), "two")} />
        <Button id="host-auth" label="Sign in" onPress={() => void restart(props.profile, "test-device")} />
        <Button id="peer-type" label="Type" onPress={() => {
          peer.draft.set("private split")
          peer.sideQuestion.set("private side")
        }} />
        <Text>{"handshakes-" + attempts()}</Text>
      </View>
      <View class="flex-row gap-1">
        <DeferredRecovery />
        <DeferredPhoto chat={c} />
        <If when={!c.base()}>
          <Button id="another-text" label={changed() ? "Replaced" : "New text"} onPress={() => void replaceBackup(true)} />
          <Button id="another-time" label="New time" onPress={() => void replaceBackup(false)} />
        </If>
        <Button id="peer-toggle" label="Switch editor" onPress={() => props.show(!props.split())} />
        <Button id="peer-new" label="Split draft" onPress={() => peer.select("")} />
        <Text>{[peer.selected(), peer.draft(), peer.sideQuestion(), peer.unsavedForHandoff()].join("|")}</Text>
        <Button id="defer-drop" label={delivery()} onPress={() => void toggleDrop()} />
        <Button id="interrupt-png" label="Switch on read" onPress={() => interruptPng(c, delivery.set)} />
      </View>
      <If when={props.split() && !!peer.base()}>
        <Composer chat={peer} secondary />
      </If>
    </View>
  )
}

// Hold just the next automatic text read. The explicit shelf uses a
// separate key and stays available throughout the simulated slow read.
function DeferredRecovery() {
  const held = signal(false)
  let release: ((readable: boolean) => void) | undefined
  function defer() {
    const read = Storage.getItem
    Storage.getItem = async (key) => {
      if (key !== "lotus.composer.recovery.v1") return read(key)
      Storage.getItem = read
      const value = await read(key)
      const readable = await new Promise<boolean>((resolve) => { release = resolve; held.set(true) })
      held.set(false)
      if (!readable) throw Error("Storage temporarily unavailable")
      return value
    }
  }
  return (
    <View class="flex-row gap-1">
      <Button id="defer-recovery" label={held() ? "Release recovery" : "Delay recovery"}
        onPress={() => held() ? release?.(true) : defer()} />
      <If when={held()}><Button id="fail-recovery" label="Fail" onPress={() => release?.(false)} /></If>
    </View>
  )
}

// Delay only the local byte read. Keep the real paste, validation, conversion
// and editor lifetime checks in the test.
function DeferredPhoto(p: { chat: ReturnType<typeof createConversation> }) {
  const label = signal("Delay photo")
  let release: (() => void) | undefined
  function toggle() {
    if (release) return release()
    const images = p.chat.images
    const add = images.add
    const gate = new Promise<void>(resolve => { release = resolve })
    images.add = files => {
      images.add = add
      return add(files?.map(file => ({
        name: file.name, type: file.type, size: file.size,
        async arrayBuffer() {
          const bytes = await file.arrayBuffer()
          label.set("Photo pending")
          await gate
          return bytes
        },
      } as File))).finally(() => { label.set("Photo settled") })
    }
    label.set("Photo armed")
  }
  return <Button id="defer-photo" label={label()} onPress={toggle} />
}

function Fixture() {
  const profile = typeof host.params.profile === "string" ? host.params.profile : ""
  if (profile) {
    admitEngine()
    bindProfile(profile)
  }
  const c = createConversation()
  const split = signal(false)
  const captured = signal("")
  let destination: string | undefined
  return (
    <View class="flex-1">
      <View class="flex-row gap-2 p-2">
        <Button id="refresh-current" label="Refresh" onPress={c.refreshCurrent} />
        <If when={c.list().some(s => s.chat_transport === "local-jsonl")}>
          <Button id="session-quick-photo" label="Local" onPress={() => c.select(c.list().find(s => s.chat_transport === "local-jsonl")!.id)} />
        </If>
        <Button id="session-one" label="One" onPress={() => c.select("one")} />
        <Button id="session-two" label="Two" onPress={() => c.select("two")} />
        <Button id="new-chat" label="New" onPress={() => c.select("")} />
        <Button id="local-chat" label="Quick" onPress={c.startLocalChat} />
        <Button id="ticket" label="Ticket" onPress={() => c.referenceWork({ work_id: "t", id: "r", title: "Ticket" })} />
        <Button id="disconnect" label="Leave" onPress={c.disconnect} />
        <Button id="switch-origin" label="Switch" onPress={() => {
          const prefix = "http://127.0.0.1:"
          void c.connect(prefix + (c.base().endsWith(":19371") ? "19372" : "19371"), "one")
        }} />
        <Button id="capture" label="Capture" onPress={() => {
          const snapshot = c.retention.exchange()
          destination = snapshot?.identity
          captured.set(!snapshot ? "unavailable" : snapshot.uncertain ? "verify" : "transferable")
        }} />
        <Button id="import" label="Import" onPress={() => {
          if (destination) c.retention.importContent({ text: "imported", files: [], images: [] }, destination)
        }} />
      </View>
      <If when={host.params.rebind === "yes"}><Restarts chat={c} profile={profile} split={split} show={split.set} /></If>
      <Text>{c.retention.blocksHandoff() ? "blocked" : "ready"}</Text>
      <EnvironmentMenu chat={c} />
      <Text>{captured()}</Text>
      <Text>{c.info()?.title}</Text>
      <Text>{c.notice() || c.streamNotice()}</Text>
      <Transcript chat={c} />
      <If when={!split()}><Composer chat={c} welcome={!c.selected()} /></If>
    </View>
  )
}

installTheme()
mount(Fixture)
