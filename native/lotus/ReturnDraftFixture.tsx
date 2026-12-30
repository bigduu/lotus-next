// The host, user data and network are simulated by nsh/test.
import { mount, signal, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { Button } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { handoffController } from "./HandoffController"
import { HandoffScreen, SwitchBack } from "./HandoffScreen"
import { profileProtocol } from "./ProfileHandoff"
import { admitEngine, managedOrigin } from "./Transport"
import { bindLegacyHost, bindProfile, nativeProfileScope } from "./ProfileIdentity"
import { composerRecovery } from "./ComposerRecovery"
import type { SessionSnapshot } from "./BambooSession"
import { discussionRecovery } from "./DiscussionRecovery"
import { Discussions } from "./Discussions"
import { roomFeature, type Binding } from "./DiscussionService"
import type { startDesktop } from "./DesktopEngine"

function Fixture() {
  const profileId = "a".repeat(32), other = "f".repeat(32)
  const stops = signal(0), active = signal(true), ready = signal(false), opened = signal("")
  const showRooms = signal(false)
  const composer = signal("")
  const local = composerRecovery({
    enabled: () => true, profile: () => nativeProfileScope(managedOrigin), base: () => managedOrigin,
    session: () => "previous", info: () => ({ birth: "c".repeat(64) }) as SessionSnapshot,
    draft: composer, hasWork: () => false, transient: () => false, copiesReady: async () => true,
  })
  const sideRunning = signal(false)
  const host = profileProtocol(async (args) => ({
    code: args[1] === "check-return" && sideRunning() ? 75 : 0,
    lines: [JSON.stringify(args[1] === "status" ? { v: 1, state: "imported", profileId }
      : args[1] === "check-return" ? sideRunning() ? { v: 1, error: "busy" } : { v: 1, state: "idle", profileId }
      : { v: 1, state: "preview", version: "2026.12.40", direction: "return", token: "e".repeat(64),
        sessions: 4, projects: 2, attachments: 1, bytes: 800, componentBytes: 256,
        excludedSessions: 0, excludedProjects: 0, excludedAttachments: 0 })],
  }))
  const flow = handoffController(host, {
    stop: async () => { stops.update((n) => n + 1); return true },
    release: () => {},
    launch() {
      admitEngine()
      bindProfile(profileId, true)
      ready.set(true)
    },
  })
  void flow.startup()
  const desktop = { handoff: flow, control: () => true } as ReturnType<typeof startDesktop>
  const no = () => false
  const chat = {
    base: () => managedOrigin, owner: () => true, connecting: no, busy: no, running: no,
    routingStale: no, unsavedForHandoff: no, localRecovery: () => true,
    reviewRoom: signal(undefined), flushForReturn: local.flush, selected: () => "current",
    list: () => [{ id: "previous" }], features: () => [roomFeature],
    select: (id: string) => opened.set(id),
    panel: { set: (id: string) => { if (id || showRooms()) opened.set(id ?? "") } },
  } as unknown as Conversation
  async function leaveEditor(replacement: boolean) {
    await local.attach()
    // Leave in the same JS turn, before the save timer can run.
    composer.set("newly typed")
    opened.set(replacement ? local.detach() : composer())
    local.leave()
  }
  async function save() {
    const room = { group_id: "room1", member: { id: "member1" } } as Binding
    const recovery = discussionRecovery(managedOrigin, true)
    await recovery.hydrate([room], new Map(), new Map())
    await recovery.save(room, { text: "待核对", ids: [], pending: {
      operation_id: "a4b6ea5c-8888-4444-bd12-074f298a6c20", text: "待核对", mention: null,
    } })
    await local.attach()
    composer.set("草稿甲")
    local.leave()
    active.set(false)
  }
  return (
    <View class="flex-1">
      <View class="flex-row">
        <Button id="write-draft" label="Save" onPress={() => void save()} />
        <Button id="show" label="Show" onPress={() => active.set(true)} />
        <Button id="clear-profile" label="Clear" onPress={() => bindProfile()} />
        <Button id="legacy-host" label="Legacy" onPress={bindLegacyHost} />
        <Button id="other-profile" label="Other" onPress={() => bindProfile(other, false)} />
        <Button id="render-rooms" label="Rooms" onPress={() => showRooms.set(true)} />
        <Button id="toggle-running" label="Run" onPress={() => sideRunning.set(!sideRunning())} />
        <Text>{"stops-" + stops()}</Text><Text>{"opened-" + opened()}</Text>
      </View>
      <View class="flex-row">
        <Button id="switch-editor" label="Switch" onPress={() => void leaveEditor(false)} />
        <Button id="recycle-editor" label="Replace" onPress={() => void leaveEditor(true)} />
      </View>
      <If when={showRooms() && opened() === "discussions"} else={
        <If when={!!flow.page()} else={<If when={ready() && active()}><SwitchBack desktop={desktop} chat={chat} locked={no} /></If>}>
          <HandoffScreen flow={flow} />
        </If>
      }>
        <Discussions chat={chat} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
