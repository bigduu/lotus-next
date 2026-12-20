import { mount, signal, Text, View } from "nsh"
import { SessionRow } from "./SessionMenu"
import type { Conversation } from "./conversation"
const row = { id: "one", title: "会话一", kind: "root", project_id: "p", created_at: "2026-04-19T12:00:00Z" }
function Fixture() {
  const selected = signal("other"),
    notice = signal("")
  const c = {
    base: () => "http://127.0.0.1:19321",
    features: () => ["sessions.project_category_list.v1"],
    selected,
    notice,
    select: selected.set,
    busy: signal(false),
    list: () => [row],
    refreshList: () => {},
    connecting: () => false,
    running: () => false,
    info: () => null,
  } as unknown as Conversation
  return (
    <View class="w-full gap-4 p-4">
      <Text>{"selected " + selected()}</Text>
      <Text>{notice()}</Text>
      <SessionRow chat={c} session={row} close={() => {}} />
    </View>
  )
}
mount(Fixture)
