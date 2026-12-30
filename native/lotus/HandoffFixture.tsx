// A simulated, isolated supervisor. No real process or profile is opened.
import { mount, signal, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { Button } from "../lotus-kit"
import { handoffController } from "./HandoffController"
import { HandoffScreen } from "./HandoffScreen"
import { createPreferences } from "./preferences"
import { profileProtocol } from "./ProfileHandoff"

function Fixture() {
  createPreferences()
  let state = "empty"
  const launches = signal(0)
  const host = profileProtocol(async (args) => {
    const name = args[1]
    const reply = (data: object) => ({ lines: [JSON.stringify({ v: 1, ...data })], code: 0 })
    if (name === "check-return" && state === "imported") return reply({ state: "idle", profileId: "f".repeat(32) })
    if (name === "inspect" || name === "inspect-return") return reply({
      state: "preview", version: "2026.12.41", direction: name === "inspect" ? "import" : "return",
      token: "a".repeat(64), sessions: 31, projects: 2, attachments: 7, bytes: 12345,
      sideChats: 6, excludedSideChats: name === "inspect" ? 2 : 0,
      componentBytes: name === "inspect" ? 0 : 658 * 1024 ** 2,
      excludedSessions: name === "inspect" ? 3 : 0, excludedProjects: 0, excludedAttachments: 0,
    })
    if (name === "import") state = "imported"
    if (name === "return") state = "returned"
    return reply({ state, ...(state === "empty" ? {} : { profileId: "f".repeat(32) }) })
  })
  const flow = handoffController(host, {
    stop: async () => true,
    release: () => {},
    launch: () => {
      if (state === "empty") state = "local"
      launches.set(launches() + 1)
    },
  })
  void flow.startup()
  return (
    <If when={!!flow.page()} else={
      <View>
        <Text>{"serve-" + launches()}</Text>
        <Button id="start-return" label="Return" onPress={() => flow.requestReturn(() => true)} />
      </View>
    }>
      <HandoffScreen flow={flow} />
    </If>
  )
}

installTheme()
mount(Fixture)
