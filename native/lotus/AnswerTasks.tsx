import { computed, signal, Text, View } from "nsh"
import { Button, ProgressBar, typography } from "../lotus-kit"
import { taskStates, type TaskLeaf } from "../../src/solid/markdown/library/schema"
import { text as tr } from "./preferences"
import { taskStatus } from "./WorkbenchLabels"
import { pages } from "./AnswerData"
import type { TaskItem } from "./BambooChat"
import type { Conversation } from "./conversation"

export type TaskView = TaskLeaf | { type: "kanban" | "dag" }

// A dependency list expands task IDs to labels. An oversized inspector can
// still be opened on its own, but must not be multiplied by model blocks.
export function fitsTaskView(items: TaskItem[]) {
  if (!items.length || items.length > 500) return false
  const sizes = new Map<string, number>()
  for (const item of items) {
    if (item.id.length > 256 || item.description.length > 1024 || item.depends_on.length > 32) return false
    sizes.set(item.id, item.description.length)
  }
  let remaining = 96 * 1024
  for (const item of items) {
    let length = item.description.length
    for (const id of item.depends_on) length += (sizes.get(id) ?? id.length) + 3
    remaining -= length
    if (length > 4096 || remaining < 0) return false
  }
  return true
}

export function taskScope(c: Conversation) {
  const info = c.info()
  return c.sessionAccess?.() !== false && c.owner() && !c.connecting() && !c.localText() && c.base() && c.selected() && info && (info.birth || info.created)
    ? JSON.stringify([c.base(), c.selected(), info.birth, info.created, info.rootMode?.epoch]) : ""
}

/** Read-only view of the inspector's current task data. A model cannot initiate
 * a read. The explicit refresh uses only the current verified Root's inspector. */
export function taskProjection(chat: Conversation) {
  const scope = taskScope(chat)
  const current = () => !!scope && taskScope(chat) === scope
  const visible = computed(() => current() && !chat.todoError() && !chat.taskLoading() && fitsTaskView(chat.todo()))
  const items = computed(() => visible() ? chat.todo() : [])
  const counts = computed(() => {
    const values = { pending: 0, in_progress: 0, completed: 0, blocked: 0 }
    for (const item of items()) values[item.status]++
    return { ...values, total: items().length }
  })
  function header(id: string) {
    return (
      <View class="gap-1 rounded-lg border border-border p-2">
        <Text class={typography.subtitle}>{tr("task_view_title")}</Text>
        <Text class={typography.muted}>{visible() ? tr("task_view_current")
          : chat.taskLoading() && current() ? tr("library_loading") : tr("task_view_unavailable")}</Text>
        <If when={current()}>
          <Button compact id={id + "-tasks"} label={tr("provider_picker_refresh")} disabled={chat.taskLoading()}
            onPress={() => { if (current() && !chat.taskLoading()) void chat.refreshTasks() }} />
        </If>
      </View>
    )
  }
  return { items, counts, visible, header }
}
export type TaskProjection = ReturnType<typeof taskProjection>

export function AnswerTasks(p: { id: string; node: TaskView; tasks: TaskProjection }) {
  const { counts, items, visible } = p.tasks
  const node = p.node
  const label = (key: keyof ReturnType<typeof counts>) =>
    (key === "total" ? tr("task_view_total") : taskStatus(key)) + "   " + counts()[key]
  if (node.type === "metric") return <If when={visible()}><Text class={typography.subtitle}>{label(node.field)}</Text></If>
  if (node.type === "progress") return (
    <If when={visible()}>
      <Text class={typography.body}>{tr("task_view_progress") + "   " + counts().completed + " / " + counts().total}</Text>
      <ProgressBar id={p.id + "-progress"} label={tr("task_view_progress")}
        fraction={counts().completed / counts().total} />
    </If>
  )
  const filter = signal("")
  const filtered = computed(() => items().filter(item => !filter() || item.status === filter()))
  const pager = pages(() => filtered().length, p.id)
  const names = computed(() => new Map(items().map(item => [item.id, item.description])))
  return (
    <If when={visible()}>
      <View class="gap-2">
        <If when={node.type === "breakdown"} else={
          <>
            <View class="flex-row flex-wrap gap-1">
              <Each of={["total", ...taskStates] as const} key={s => s}>
                {s => (
                  <Button compact id={p.id + "-status-" + s()} label={label(s())}
                    variant={(filter() || "total") === s() ? "primary" : "outline"}
                    onPress={() => { filter.set(s() === "total" ? "" : s()); pager.reset() }} />
                )}
              </Each>
            </View>
            <If when={!filtered().length}><Text class={typography.muted}>{tr("task_view_no_match")}</Text></If>
            <Each of={pager.slice(filtered())} key={(_, i) => i}>
              {item => (
                <View class="rounded-lg border border-border p-2">
                  <Text class={typography.muted}>{taskStatus(item().status)}</Text>
                  <Text class={typography.body}>{item().description}</Text>
                  <If when={!!item().depends_on.length}>
                    <Text class={typography.muted}>{tr("task_view_prerequisites") + "   " +
                      item().depends_on.map(id => names().get(id) ?? id).join(" · ")}</Text>
                  </If>
                </View>
              )}
            </Each>
            {pager.controls()}
          </>
        }>
          <Each of={taskStates} key={s => s}>{s => <Text class={typography.body}>{label(s())}</Text>}</Each>
        </If>
      </View>
    </If>
  )
}
