// Hold a real mock response across navigation and login replacement. No
// client credentials, photo bytes or session data come from the host.
import { batch, cleanup, effect, host, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { SnapshotSocket } from "./SnapshotSocketFixture"
import { Composer } from "./Composer"
import { Transcript } from "./ChatView"
import { admitEngine, managedOrigin, revokeEngine, signIn } from "./Transport"
import { bindProfile, stopManagedProfile } from "./ProfileIdentity"
import { supervisorId } from "./ProjectService"
import { loadSnapshot } from "./ProviderAPI"
import { desktopDrafts, desktopQuit } from "./DesktopUpdates"
import { DesktopExitDialog } from "./DesktopExitDialog"

function Fixture() {
  const profile = typeof host.params.profile === "string" ? host.params.profile : ""
  function bind() {
    admitEngine()
    bindProfile(profile)
  }
  if (profile) bind()
  const request = globalThis.fetch
  const stage = signal(""), login = signal(""), second = signal(false)
  let release: (() => void) | undefined
  globalThis.fetch = async (input, init) => {
    const response = await request(input, init)
    if (response.headers.has("x-hold")) {
      await new Promise<void>(resolve => { release = resolve; stage.set("held") })
      requestAnimationFrame(() => stage.set("released"))
    }
    return response
  }
  cleanup(() => { globalThis.fetch = request; release?.() })
  const c = createConversation()
  const exited = signal(false)
  const peer = createConversation(c)
  const close = desktopQuit(c.quitReview, desktopDrafts(c, peer), {
    phase: () => "unconfigured", copying: () => false,
    quit: () => { exited.set(true) }, cancel() {},
  })
  c.mirror(peer)
  c.shareList(peer)
  peer.shareList(c)
  effect(() => {
    if (!c.base()) second.set(false)
    if (peer.base() && peer.base() !== c.base() && !peer.busy() && !peer.connecting()) peer.disconnect()
  })
  let origin = ""
  async function replace() {
    origin = c.base()
    // Distinct local grants share an address. Keep both on the injected
    // snapshot transport, including after clicking reconnect.
    await signIn(origin, { method: "device", remote: false, secret: "" })
    login.set("replaced")
  }
  async function reloadRoute() {
    await c.refreshDefaults(await loadSnapshot(c.base()))
    stage.set("route updated")
  }
  async function showPeer() {
    if (!peer.base()) await peer.connect(c.base(), supervisorId)
    second.set(!second())
  }
  return (
    <View class="flex-1">
      <View class="flex-row flex-wrap gap-2">
        <Button id="away" label="Away" onPress={() => c.select("one")} />
        <Button id="back" label="Back" onPress={() => c.select(supervisorId)} />
        <Button id="refresh" label="Refresh" onPress={c.refreshCurrent} />
        <Button id="reload-route" label="Reload route" onPress={() => void reloadRoute()} />
        <Button id="release" label="Release" onPress={() => release?.()} />
        <Button id="peer" label="Split" disabled={peer.connecting()} onPress={() => void showPeer()} />
        <If when={!!profile}>
          <Button id="orderly-stop" label="Stop for return" onPress={() => {
            stopManagedProfile()
            revokeEngine()
          }} />
          <Button id="host-primary" label="Interrupt primary" onPress={() => batch(() => {
            // Deterministically retire the main session before the hidden
            // pane handles the same loss of its bundled engine.
            bindProfile()
            revokeEngine()
            c.disconnect()
          })} />
          <Button id="host" label={c.base() ? "Interrupt" : "Reconnect"} onPress={() => {
            if (c.base()) {
              bindProfile()
              revokeEngine()
            } else {
              bind()
              void c.connect(managedOrigin)
            }
          }} />
        </If>
        <Button id="offline" label="Offline" onPress={() => SnapshotSocket.stream?.onclose?.()} />
        <Button id="replace" label="Login" onPress={() => void replace()} />
        <Button id="quit" label="Quit" onPress={() => void close.request(false)} />
        <Button id="connect" label="Connect" onPress={() => void c.connect(origin, supervisorId)} />
        <Button id="cite" label="Cite" onPress={() => c.referenceWork({
          work_id: "w", id: "r", title: "Selected work",
          binding: { scope_id: "scope", supervisor_session_id: supervisorId, binding_revision: 1, epoch: 2 },
        })} />
        <Text>{stage()}</Text><Text>{login()}</Text>
        <If when={second()}><Text>{"primary " + c.info()?.title}</Text></If>
        <If when={exited()}><Text>exited</Text></If>
      </View>
      <Each of={[second() ? peer : c]} key={() => second() ? "peer" : "main"}>
        {active => (
          <View class="flex-1">
            <Text>{active() === peer ? "split pane" : "main pane"}</Text>
            <Text>{active().info()?.title}</Text>
            <Text>{active().online() ? "online" : "offline"}</Text>
            <Text>{active().notice()}</Text>
            <Text>{active().unsavedForHandoff() ? "unsaved" : "clean"}</Text>
            <Transcript chat={active()} />
            <Composer chat={active()} />
          </View>
        )}
      </Each>
      <DesktopExitDialog review={c.quitReview} />
    </View>
  )
}
installTheme()
mount(Fixture)
