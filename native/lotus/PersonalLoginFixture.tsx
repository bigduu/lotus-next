import "./SnapshotSocketFixture"
import { cleanup, keymap, mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { createConversation } from "./conversation"
import { FollowupLink, FollowupPage } from "./followups/Page"
import { LedgerLink, LedgerPage, LedgerReminder } from "./ledger/Page"
import { createPersonalAssistant, PersonalTitle } from "./PersonalAssistant"
import { signIn } from "./Transport"

function Fixture() {
  // Hold a mock response across a grant change, even if the caller
  // aborts its signal. Don't rely on a wall-clock race with the next login.
  const phase = signal(""), login = signal("")
  let release: (() => void) | undefined
  const request = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const response = await request(input, init)
    if (response.headers.has("x-defer")) {
      await new Promise<void>(resolve => { release = resolve; phase.set("held") })
      requestAnimationFrame(() => phase.set("released"))
    }
    return response
  }
  cleanup(() => { globalThis.fetch = request; release?.() })
  const chat = createConversation()
  const personal = createPersonalAssistant(chat)
  const { ledger, followups } = personal
  let undo: (() => void) | undefined
  let server = ""
  async function replace(origin: string) {
    server = chat.base()
    undo = await signIn(origin, { method: "device", remote: false, secret: "synthetic-b" })
    login.set(origin === server ? "new-login" : "other-login")
  }
  async function reconnect() {
    login.set("connecting")
    await chat.connect(chat.base() || server, "")
    login.set("reconnected")
  }
  cleanup(keymap.bind({ "mod+j": () => void replace(chat.base()) }, { when: "always", overFocused: true }))
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row gap-2">
        <Button id="replace-login" label="Login" onPress={() => void replace(chat.base())} />
        <Button id="other-host" label="Other" onPress={() => void replace("http://127.0.0.1:19368")} />
        <Button id="undo-login" label="Rollback" onPress={() => undo?.()} />
        <Button id="reconnect" label="Reconnect" onPress={() => void reconnect()} />
        <Button id="refresh-sessions" label="Refresh" onPress={() => void chat.refreshList()} />
        <Button id="release" label="Release" onPress={() => release?.()} />
        <Text>{phase()}</Text><Text>{login()}</Text>
      </View>
      <If when={!chat.panel()}>
        <View class="flex-row">
          <LedgerLink ledger={ledger} close={() => {}} />
          <FollowupLink state={followups} close={() => {}} />
          <If when={!!personal.identity()}><PersonalTitle state={personal} split={false} /></If>
        </View>
        <LedgerReminder ledger={ledger} />
      </If>
      <If when={ledger.opened()}><LedgerPage ledger={ledger} /></If>
      <If when={followups.opened()}><FollowupPage state={followups} /></If>
    </View>
  )
}
installTheme()
mount(Fixture)
