import { Bot, Check, ChevronRight, CircleDot, CircleHelp, Files, Target, Workflow } from "@lucide/solid"
import { createMemo, onSettled, Show } from "solid-js"
import type { TaskItem } from "@services/chat/AgentService"
import type { SessionFileChangeSummary } from "@/lib/sessionFileChanges"
import type { RightWorkbenchTab } from "@/lib/workbenchTabTypes"
import { ticketWorkStatusLabel } from "@services/tickets/ticketWorkLabels"
import type { WorkView } from "@services/tickets/types"
import type { sessionGoal } from "./status/goalStatusLabel"
import { createUiLocale, createUiText } from "../shell/uiText"
import { revealPanel } from "../ui/panelMotion"
import "./conversation-work.css"

type Destination = "task-dag" | "review" | "subagents" | "inspector"

export function ConversationWork(props: {
  tasks: readonly TaskItem[]
  changes: SessionFileChangeSummary
  agents: number
  goal: ReturnType<typeof sessionGoal>
  work?: WorkView
  selectedWork?: string | null
  onOpenWork: (id: string) => void
  partial: boolean
  focused: boolean
  unconfirmed: boolean
  activeTab: RightWorkbenchTab | null
  onOpen: (tab: Destination, event: MouseEvent) => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const status = (view: WorkView) => {
    locale()
    return ticketWorkStatusLabel(view)
  }
  const active = createMemo(() => props.tasks.find(task => task.status === "in_progress"))
  const done = createMemo(() => props.tasks.filter(task => task.status === "completed").length)
  const complete = () => done() === props.tasks.length
  const description = () => active()?.description || text(complete() ? "completed_f28461bb" :
    props.tasks.some(task => task.status === "blocked") ? "session_task_dag_blocked" : "session_task_dag_pending")
  const action = (tab: Destination) => ({
    type: "button" as const,
    get "aria-expanded"() { return props.activeTab === tab ? "true" as const : "false" as const },
    onClick: (event: MouseEvent) => props.onOpen(tab, event),
  })
  let root!: HTMLDivElement
  onSettled(() => revealPanel(root, "rise"))
  return (
    <div ref={element => { root = element }} class="conversation-work" role="group"
      aria-label={text("conversation_work")} data-quiet={props.focused || undefined}>
      <Show when={props.goal}>{(goal) =>
        <button {...action("inspector")} data-result="goal" title={goal().objective}
          aria-description={text("session_goal_settings_label")}>
          <Target aria-hidden="true" />
          <span class="truncate text-foreground">{goal().objective}</span>
          <span class="flex-1" />
          <span class="work-state">{text(goal().status)}</span>
          <ChevronRight />
        </button>}
      </Show>
      <Show when={props.work}>{(view) =>
        <button type="button" data-result="work" title={view().ticket.contract.title}
          aria-expanded={props.activeTab === "work" && props.selectedWork === view().ticket.id ? "true" : "false"}
          onClick={() => props.onOpenWork(view().ticket.id)}>
          <CircleDot aria-hidden="true" />
          <span class="truncate text-foreground">{view().ticket.contract.title}</span>
          <span class="flex-1" />
          <span class="work-state">{status(view())}</span>
          <ChevronRight />
        </button>}
      </Show>
      <Show when={props.tasks.length}>
        <button {...action("task-dag")} aria-label={text("session_task_dag_open")}
          aria-description={description() + " · " + text("session_task_dag_progress", { completed: done(), total: props.tasks.length })}
          title={description()}>
          <Show when={active()} fallback={complete() ? <Check class="text-green-700 dark:text-green-400" /> : <Workflow />}>
            <Show when={!props.unconfirmed} fallback={<CircleHelp aria-label={text("session_activity_unconfirmed")} />}>
              <span class="activity-pulse" aria-hidden="true" />
            </Show>
          </Show>
          <span class="truncate text-foreground">{description()}</span>
          <span class="flex-1" />
          <span class="work-track"><span style={{ width: (done() / props.tasks.length * 100) + "%" }} /></span>
          <span>{done()} / {props.tasks.length}</span>
          <span class="work-label">{text("session_task_dag_title")}</span>
          <ChevronRight />
        </button>
      </Show>
      <Show when={props.changes.fileCount}>
        <button {...action("review")} title={text("view_file_changes_93cce2ed")}
          aria-description={text("view_file_changes_93cce2ed")}>
          <Files />
          <span class="truncate text-foreground">{text("count_files", { count: props.changes.fileCount })}</span>
          <Show when={props.partial}><span class="truncate">{text("conversation_partial")}</span></Show>
          <span class="work-stats">
            <span class="text-green-700 dark:text-green-400">+{props.changes.addedLines}</span>{" "}
            <span class="text-red-700 dark:text-red-400">−{props.changes.removedLines}</span>
          </span>
          <span class="flex-1" />
          <span class="work-label">{text("workbench_review")}</span>
          <ChevronRight />
        </button>
      </Show>
      <Show when={props.agents > 0}>
        <button {...action("subagents")} aria-label={text("open_subagent_tree")} aria-description={String(props.agents)} title={text("open_subagent_tree")}>
          <Bot />
          <span class="truncate text-foreground">{text("conversation_agents")}</span>
          <span>{props.agents}</span>
          <span class="flex-1" />
          <ChevronRight />
        </button>
      </Show>
    </div>
  )
}
