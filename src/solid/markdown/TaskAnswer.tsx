import { createMemo, createSignal, For, Show, useContext, type Accessor } from "solid-js"
import type { JSX } from "@solidjs/web"
import type { TaskItem, TaskItemStatus } from "@services/chat/AgentService"
import { taskStates, type TaskBlock } from "./answerLayout"
import { canRetryTask, eligibleTask, phases, priorities } from "../chat/taskPlan"
import { TaskRequestDialog, type RequestIntent } from "./TaskRequestDialog"
import { TaskSource } from "./taskSource"
import type { MarkdownText } from "./text"
import "./taskAnswer.css"

export const labels = {
  pending: "session_task_dag_pending", completed: "completed_f28461bb", in_progress: "ticket_in_progress_5026a63b",
  blocked: "session_task_dag_blocked", total: "task_view_total",
} as const

export function project(items: readonly TaskItem[]) {
  const counts = { total: items.length, completed: 0, pending: 0, in_progress: 0, blocked: 0 }
  const names = new Map<string, string>()
  for (const item of items) {
    if (!item || !taskStates.includes(item.status) || typeof item.id !== "string" || names.has(item.id) ||
        typeof item.description !== "string") return null
    counts[item.status]++
    names.set(item.id, item.description)
  }
  return { counts, names, items }
}

type Snapshot = NonNullable<ReturnType<typeof project>>
type View = { data: Accessor<Snapshot>; text: MarkdownText }

export function TaskRows(props: View & { lane?: TaskItemStatus }) {
  const requests = useContext(TaskSource)?.requests
  const [intent, setIntent] = createSignal<RequestIntent>()
  function open(item: TaskItem, kind: RequestIntent["kind"]) {
    const target = requests?.capture(item)
    if (target && (kind === "edit" || canRetryTask(item, target.items))) setIntent({ target, kind })
  }
  const [filter, setFilter] = createSignal<TaskItemStatus | "all">(props.lane ?? "all")
  const [limit, setLimit] = createSignal(20)
  const rows = createMemo(() => props.data().items.filter(item => filter() === "all" || item.status === filter()))
  return <div class="task-view-list">
    <Show when={!props.lane}><div class="task-view-line">
      <label>{props.text("task_view_status")}
        <select value={filter()} onChange={event => {
          setFilter(event.currentTarget.value as TaskItemStatus | "all")
          setLimit(20)
        }}>
          <option value="all">{props.text("comparison_all")}</option>
          <For each={taskStates}>{state => <option value={state}>{props.text(labels[state])}</option>}</For>
        </select>
      </label>
      <span role="status">{rows().length} / {props.data().counts.total}</span>
    </div></Show>
    <For each={rows().slice(0, limit())} keyed={item => item.id}
      fallback={<div class="task-view-note">{props.text("task_view_no_match")}</div>}>{item => {
      const dependencies = () => (Array.isArray(item().depends_on) ? item().depends_on : [])
        .filter(id => typeof id === "string").map(id => props.data().names.get(id) ?? id)
      const notes = () => typeof item().notes === "string" && item().notes !== item().description ? item().notes.trim() : ""
      const evidence = () => {
        const entries = item().evidence
        return Array.isArray(entries) ? entries.filter(entry => typeof entry?.summary === "string" && entry.summary.trim()) : []
      }
      const blockers = () => {
        const entries = item().blockers
        return Array.isArray(entries) ? entries.filter(entry => typeof entry?.summary === "string" && entry.summary.trim()) : []
      }
      const approach = () => typeof item().active_form === "string" ? item().active_form : ""
      const priority = () => priorities.find(value => value === item().priority)
      const phase = () => phases.find(value => value === item().phase)
      const summary = () => <span class="task-view-line">
        <span>{item().description}</span>
        <span class="task-view-state" data-state={item().status}>{props.text(labels[item().status])}</span>
      </span>
      return <div class="task-view-item" data-task-state={item().status}>
        <Show when={!!(approach() || priority() || phase() || dependencies().length || notes() || blockers().length || evidence().length)} fallback={summary()}>
          <details>
            <summary>{summary()}</summary>
            <Show when={approach()}><div class="task-view-note">{props.text("task_approach")} · {approach()}</div></Show>
            <Show when={priority()}>{value => <div class="task-view-note">{props.text("task_priority")} · {props.text(`task_priority_${value()}`)}</div>}</Show>
            <Show when={phase()}>{value => <div class="task-view-note">{props.text("task_phase")} · {props.text(`task_phase_${value()}`)}</div>}</Show>
            <Show when={dependencies().length}><div class="task-view-note">
              {props.text("task_view_prerequisites")} · {dependencies().join(", ")}
            </div></Show>
            <Show when={notes()}><div class="task-view-note">{notes()}</div></Show>
            <For each={blockers()}>{entry =>
              <div class="task-view-note">{props.text("task_view_blocker")} · {entry.summary}
                <Show when={typeof entry.waiting_on === "string" && entry.waiting_on}>
                  {name => <div>{props.text("task_view_waiting")} · {name()}</div>}
                </Show>
              </div>
            }</For>
            <For each={evidence()}>{entry =>
              <div class="task-view-note">{props.text("task_view_evidence")} · {entry.summary}</div>
            }</For>
          </details>
        </Show>
        <Show when={requests?.enabled() && eligibleTask(item())}>
          <div class="task-row-actions">
            <button type="button" data-task-edit="" onClick={() => open(item(), "edit")}>{props.text("task_edit")}</button>
            <Show when={canRetryTask(item(), props.data().items)}>
              <button type="button" data-task-retry="" onClick={() => open(item(), "retry")}>{props.text("task_retry")}</button>
            </Show>
          </div>
        </Show>
      </div>
    }}</For>
    <Show when={intent()} keyed>{current => <TaskRequestDialog requests={requests!} intent={current}
      text={props.text} close={() => setIntent(undefined)} />}</Show>
    <Show when={rows().length > limit()}>
      <button type="button" onClick={() => setLimit(count => count + 20)}>{props.text("task_view_more")}</button>
    </Show>
  </div>
}

export function TaskComponent(props: View & { block: TaskBlock }): JSX.Element {
  const block = props.block
  const counts = () => props.data().counts
  switch (block.type) {
    case "stack":
    case "row":
      return <div class={"task-view-" + block.type}>
        <For each={block.children}>{child => <TaskComponent {...props} block={child} />}</For>
      </div>
    case "metric":
      return <div class="task-view-metric" data-metric={block.field}>
        <span>{props.text(labels[block.field])}</span>
        <strong>{counts()[block.field]}</strong>
      </div>
    case "progress": {
      const percent = () => Math.floor(100 * counts().completed / counts().total)
      return <div>
        <div class="task-view-line"><span>{props.text("task_view_progress")} · {counts().completed} / {counts().total}</span>
          <strong>{percent()}%</strong></div>
        <progress aria-label={props.text("task_view_progress")} max={counts().total} value={counts().completed} />
      </div>
    }
    case "breakdown":
      return <div class="task-view-breakdown">
        <For each={taskStates}>{state => <div data-state={state}>
          <span>{props.text(labels[state])}</span>
          <div aria-hidden="true"><div style={{ width: counts()[state] / counts().total * 100 + "%" }} /></div>
          <span>{counts()[state]}</span>
        </div>}</For>
      </div>
    case "tasks": return <TaskRows {...props} />
  }
}

export function TaskAnswer(props: { blocks: TaskBlock[]; source: string; text: MarkdownText }) {
  const tasks = useContext(TaskSource)
  const snapshot = createMemo(() => {
    const items = tasks?.items()
    return items && project(items)
  })
  return <section class="not-prose task-view" aria-label={props.text("task_view_title")}>
    <header><strong>{props.text("task_view_title")}</strong><span>{props.text("task_view_current")}</span></header>
    <Show when={snapshot()} fallback={<div class="task-view-note">{props.text("task_view_unavailable")}</div>}>
      {data => <>
        {tasks?.review?.()}
        <Show when={data().counts.total} fallback={<div class="task-view-note">{props.text("task_view_empty")}</div>}>
          <div class="task-view-stack">
            <For each={props.blocks}>{block => <TaskComponent data={data} text={props.text} block={block} />}</For>
          </div>
        </Show>
      </>}
    </Show>
    <details class="task-view-source"><summary>{props.text("task_view_layout")}</summary><pre>{props.source}</pre></details>
  </section>
}
