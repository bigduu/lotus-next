import { createMemo, createUniqueId, For, Show, useContext } from "solid-js"
import type { MarkdownText } from "../text"
import { TaskSource } from "../taskSource"
import { labels, project, TaskComponent, TaskRows } from "../TaskAnswer"
import { TaskGraph } from "../../workbench/tasks/SessionTaskDag"
import { taskStates, type LibraryLeaf } from "./schema"

export function ApprovalView(props: { text: MarkdownText }) {
  const host = useContext(TaskSource)
  return <div class="task-view library-approval">
    {host?.review ? host.review(props.text("library_no_permission")) : props.text("task_view_unavailable")}
  </div>
}

export function TaskView(props: {
  block: Extract<LibraryLeaf, { source: "session.tasks" }>
  text: MarkdownText
}) {
  const graphKey = createUniqueId()
  const source = useContext(TaskSource)
  const snapshot = createMemo(() => {
    const items = source?.items()
    return items && project(items)
  })
  const block = props.block
  return <Show when={snapshot()} fallback={<p>{props.text("task_view_unavailable")}</p>}>
    {data => <Show when={data().counts.total} fallback={<p>{props.text("task_view_empty")}</p>}>
      {block.type === "dag" ? <div class="library-graph">
        <TaskGraph sessionId={graphKey} items={data().items} />
      </div> : <div class="task-view">
        {block.type === "kanban" ? <div class="library-board">
          <For each={taskStates}>{state => <div class="library-lane" data-lane={state}>
            <div class="task-view-line">
              <strong class="task-view-state" data-state={state}>{props.text(labels[state])}</strong>
              <span>{data().counts[state]}</span>
            </div>
            <Show when={data().counts[state]}><TaskRows data={data} text={props.text} lane={state} /></Show>
          </div>}</For>
        </div> : <TaskComponent data={data} text={props.text} block={block} />}
      </div>}
    </Show>}
  </Show>
}
