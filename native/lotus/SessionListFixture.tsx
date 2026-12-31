import { mount, signal, Text, View } from "nsh"
import { SessionList } from "./SessionList"
import { historyOwner } from "./SessionBatch"
import type { Conversation } from "./conversation"
const entry = {
  id: "one",
  title: "会话一",
  kind: "root",
  project_id: "p",
  created_at: "2026-04-19T12:00:00Z",
  pinned: false,
}
function Fixture() {
  const selected = signal("other"),
    notice = signal(""),
    list = signal([
      entry,
      { ...entry, id: "two", title: "会话二" },
      { ...entry, id: "bamboo-default-supervisor", title: "Supervisor" },
    ])
  const base = "http://127.0.0.1:19321"
  const c = {
    base: () => base,
    captureAccount: () => historyOwner(base),
    features: () => [],
    selected,
    notice,
    owner: () => true,
    total: () => list().length,
    select: selected.set,
    busy: signal(false),
    list,
    forgetSession: (id: string) => list.update((rows) => rows.filter((v) => v.id !== id)),
    refreshList: () => {},
    connecting: () => false,
    running: () => false,
    info: () => null,
  } as unknown as Conversation
  return (
    <View class="w-[289px] flex-1">
      <Text>{"selected " + selected()}</Text>
      <Text>{notice()}</Text>
      <SessionList chat={c} query="" close={() => {}} />
    </View>
  )
}
mount(Fixture)
