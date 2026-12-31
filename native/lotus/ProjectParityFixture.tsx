import { mount, signal, Text, View } from "nsh"
import { Button } from "../lotus-kit"
import { installTheme } from "../lotus-theme"
import { readSession, saveSession } from "./BambooSession"
import { ProjectWorkbench, ManagerInspector } from "./ProjectWorkbench"
import { runProjectDream } from "./ProjectDream"
import { supervisorId } from "./ProjectService"
import { SupervisorInbox } from "./SupervisorInbox"

function Fixture() {
  const action = signal("")
  const selected = signal(supervisorId)
  const focus = signal("")
  const reply = signal("")
  const notice = signal("")
  const chat = {
    selected,
    base: () => "http://127.0.0.1:19321",
    info: () => ({ created: "2026-01-01T00:00:00.000Z", projectId: selected() === supervisorId ? "" : "p1" }),
    owner: () => true,
    connecting: () => false,
    busy: () => false,
    features: () => ["work_session_binding"],
    workFocus: focus,
    referenceWork: (request: { id: string; work_id: string }) => reply.set(request.work_id + "/" + request.id),
    select: selected.set,
    openWork: (id = "") => {
      focus.set(id)
      action.set("work")
    },
    list: () => [],
    refreshList: () => undefined,
    notice,
  }
  async function permission() {
    const connection = { base: chat.base(), session: selected() }
    try {
      const session = await readSession(connection)
      await saveSession(connection, session, { permission: "auto", inheritanceConfirmed: true })
      reply.set("changed")
    } catch {
      reply.set("blocked")
    }
  }
  return (
    <View class="flex-1 bg-background">
      <Text>{"session " + selected()}</Text>
      <Text>{"reply " + reply()}</Text>
      <Text>{notice()}</Text>
      <If when={!action()}>
        <Button id="global" label="全局工单" onPress={() => action.set("work")} />
        <Button
          id="manager"
          label="项目经理"
          onPress={() => {
            selected.set("manager")
            action.set("manager")
          }}
        />
        <Button id="approvals" label="集中审批" onPress={() => action.set("inbox")} />
        <Button id="permission" label="权限变更" onPress={() => void permission()} />
        <Button
          id="dream"
          label="Dream"
          onPress={() => {
            selected.set("manager")
            void Promise.all([runProjectDream(chat), runProjectDream(chat)]).then(() => reply.set("done"))
          }}
        />
      </If>
      <If when={action() === "work"}>
        <View class="flex-1">
          <Button id="exit-work" label="关闭" onPress={() => { focus.set(""); selected.set(supervisorId); action.set("") }} />
          <ProjectWorkbench chat={chat} />
        </View>
      </If>
      <If when={action() === "manager"}>
        <ManagerInspector chat={chat} />
      </If>
      <If when={action() === "inbox"}>
        <SupervisorInbox chat={chat} />
      </If>
    </View>
  )
}
installTheme()
mount(Fixture)
