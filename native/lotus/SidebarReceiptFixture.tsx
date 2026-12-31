import { mount, signal, Text, View } from "nsh"
import { createConversation } from "./conversation"
import { bindProfile } from "./ProfileIdentity"
import { admitEngine, managedOrigin, signIn } from "./Transport"
import { SidebarRecheck } from "./SidebarRecheck"

// Switch even while the request is in flight. Only the test's fake network is used.
function Fixture() {
  admitEngine()
  bindProfile("a".repeat(32))
  const chat = createConversation(false, false)
  chat.base.set(managedOrigin)
  chat.owner.set(true)
  void chat.refreshList()
  const user = signal("first")
  const result = signal("idle")
  const row = () => chat.list()[0]
  return (
    <View class="flex-1">
      <Text>{chat.notice()}</Text>
      <Text>{row()?.title}</Text>
      <Text>{result()}</Text>
      <Text>{row()?.pinned ? "pinned" : "not pinned"}</Text>
      <SidebarRecheck checks={chat.sidebarChecks} />
      <View testID="focus-one" onPress={() => chat.select("one")}>
        <Text>{"Detail " + (chat.info()?.title ?? "none")}</Text>
      </View>
      <View testID="leave-draft" onPress={() => chat.draft.set("Private edit")}>
        <Text>{chat.draft() || (chat.detachedDraft() ? "Isolated" : "Blank")}</Text>
      </View>
      <View testID="refresh-both" onPress={chat.refreshCurrent}><Text>Refresh both</Text></View>
      <View testID="double-check" onPress={() => {
        const item = chat.sidebarChecks.queue()[0]
        if (item) void Promise.all([chat.sidebarChecks.verify(item), chat.sidebarChecks.verify(item)])
          .then(() => result.set("checked"))
      }}><Text>Double check</Text></View>
      <View testID="toggle" onPress={() => {
        void chat.pin("one", !row()?.pinned).then(ok => result.set(ok ? "saved" : "rejected"))
      }}><Text>Toggle</Text></View>
      <View testID="replace" onPress={() => void chat.refreshList()}><Text>Reload</Text></View>
      <View testID="forget" onPress={() => {
        const target = chat.sidebarChecks.queue()[0]?.check.target
        if (target) chat.forgetSession(target.session, { birth: target.birth, created: target.created })
      }}><Text>Deleted</Text></View>
      <View testID="cleanup" onPress={() => chat.afterCleanup(["one"])}><Text>Cleaned up</Text></View>
      <View testID="profile" onPress={() => bindProfile("b".repeat(32))}><Text>Profile</Text></View>
      <View testID="profile-rebind" onPress={() => bindProfile("a".repeat(32))}><Text>Rebind</Text></View>
      <View testID="owner" onPress={() => chat.owner.set(false)}><Text>Owner</Text></View>
      <View testID="engine" onPress={() => admitEngine()}><Text>New engine</Text></View>
      <View testID="reconnect" onPress={() => {
        void chat.connect(managedOrigin).then(() => result.set("reconnected"))
      }}><Text>Reconnect</Text></View>
      <View testID="account" onPress={() => {
        void signIn(managedOrigin, { remote: false, method: "password", secret: "" }).then(() => user.set("second"))
      }}><Text>{user()}</Text></View>
    </View>
  )
}
mount(Fixture)
