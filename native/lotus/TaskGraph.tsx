import { computed, effect, signal, Text, View } from "nsh"
import { layoutSessionTaskDag, relatedTasks, taskNodeHeight } from "../../src/lib/chat/sessionTaskDagLayout"
import { Button, GraphView, IconButton, PaneHeading, SelectField, typography } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { localize, text } from "./preferences"

function status(value: string) {
  switch (value) {
    case "pending":
      return text("session_task_dag_pending")
    case "in_progress":
      return text("ticket_in_progress_5026a63b")
    case "completed":
      return text("completed_f28461bb")
    case "blocked":
      return text("session_task_dag_blocked")
    default:
      return value
  }
}

export function TaskGraph(p: { chat: Conversation }) {
  const c = p.chat,
    width = signal(340),
    id = signal(""),
    filter = signal(false)
  const focus = computed(() => c.todo().find((t) => t.id === id()))
  const visible = computed(() => (focus() && filter() ? relatedTasks(c.todo(), focus()!) : c.todo()))
  const layout = computed(() =>
    visible().length > 0 && visible().length <= 300 ? layoutSessionTaskDag(visible(), width() - 2) : null,
  )
  const named = (key: string) => c.todo().find((t) => t.id === key)?.description || key
  const nodes = computed(() =>
    visible().map((t) => ({
      id: t.id,
      title: t.description,
      subtitle: status(t.status),
      done: t.status === "completed",
      active: t.status === "in_progress",
    })),
  )
  const progress = () =>
    text("session_task_dag_progress")
      .replace("{{completed}}", String(c.todo().filter((t) => t.status === "completed").length))
      .replace("{{total}}", String(c.todo().length))
  const clear = () => {
    id.set("")
    filter.set(false)
  }
  effect(() => {
    if (id() && !focus()) clear()
  })
  return (
    <View class="gap-2" onLayout={(e) => width.set(e.bounds.size.width)}>
      <PaneHeading
        label={text("session_task_dag_title") + "   ·   " + progress()}
        refresh={() => void c.refreshTasks()}
        pending={c.taskLoading()}
        error={c.todoError()}
      />
      <If
        when={!!layout()}
        else={
          <View class="gap-2">
            <Text class={typography.muted}>
              {!c.todo().length
                ? text("session_task_dag_empty")
                : visible().length > 300
                  ? localize("任务较多，已切换为列表。", "Showing the task list for this large graph.")
                  : text("session_task_dag_cycle")}
            </Text>
            <Each of={nodes()} key={(n) => n.id}>
              {(n) => (
                <Button
                  id={"task-row-" + n().id}
                  label={n().title + " · " + n().subtitle}
                  onPress={() => id.set(n().id)}
                />
              )}
            </Each>
          </View>
        }
      >
        <GraphView
          id="task-graph"
          layout={{ ...layout()!, nodeHeight: taskNodeHeight }}
          nodes={nodes()}
          selected={id()}
          select={id.set}
          labels={{
            zoomIn: text("session_task_dag_zoom_in"),
            zoomOut: text("session_task_dag_zoom_out"),
            fit: text("session_task_dag_fit"),
          }}
        >
          <SelectField
            id="find-task"
            label={text("task_map_find")}
            placeholder={text("task_map_find")}
            compact
            searchable
            width={Math.min(242, Math.max(124, width() - 168))}
            value={id()}
            options={c.todo().map((t) => ({ value: t.id, label: t.description }))}
            onChange={(value) => {
              id.set(value)
              filter.set(true)
            }}
          />
        </GraphView>
      </If>
      <If when={!!focus()}>
        <View class="gap-2 border-t border-border px-1 pt-2">
          <View class="flex-row items-center gap-2">
            <Text testID="task-title" class="min-w-0 flex-1 text-sm font-medium text-foreground">
              {focus()?.description}
            </Text>
            <Text class={typography.muted}>{status(focus()?.status ?? "")}</Text>
            <IconButton id="close-task" label={text("project_work_close_details")} icon="close" onPress={clear} />
          </View>
          <If when={!!focus()?.notes}>
            <Text class={typography.body}>{focus()?.notes}</Text>
          </If>
          <If when={!!focus()?.parent_id}>
            <Text class={typography.muted}>
              {text("session_task_dag_parent").replace("{{task}}", () => named(focus()?.parent_id || ""))}
            </Text>
          </If>
          <If when={!!focus()?.depends_on?.length}>
            <Text class={typography.muted}>
              {text("session_task_dag_prerequisites").replace(
                "{{tasks}}",
                () =>
                  focus()
                    ?.depends_on.map(named)
                    .join(localize("、", ", ", "、", "、")) || "",
              )}
            </Text>
          </If>
          <View class="flex-row items-center">
            <Button
              compact
              id="task-focus"
              label={text(filter() ? "task_map_all" : "task_map_focus")}
              onPress={() => filter.update((v) => !v)}
            />
          </View>
        </View>
      </If>
    </View>
  )
}
