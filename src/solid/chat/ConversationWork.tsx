import { AlertCircle, ArrowUpRight, Bot, Check, ChevronRight, Circle, CircleDot, CircleHelp, CircleMinus, Files, Target, Workflow } from "@lucide/solid"
import { createMemo, createSignal, createUniqueId, For, Match, onSettled, Show, Switch } from "solid-js"
import type { ActorSubtreeSnapshot } from "@services/chat/actorSnapshot"
import type { TaskItem } from "@services/chat/AgentService"
import type { SessionFileChangeSummary } from "@/lib/sessionFileChanges"
import type { RightWorkbenchTab } from "@/lib/workbenchTabTypes"
import { ticketWorkStatusLabel } from "@services/tickets/ticketWorkLabels"
import type { WorkView } from "@services/tickets/types"
import type { sessionGoal } from "./status/goalStatusLabel"
import { createUiLocale, createUiText } from "../shell/uiText"
import { revealPanel } from "../ui/panelMotion"
import { agentProgress, progressLabel, taskProgress, type ConversationProgress } from "./conversationProgress"
import { ConversationActivity, type ConversationActivityProps } from "./ConversationActivity"
import "./conversation-work.css"

type Destination = "task-dag" | "review" | "subagents" | "inspector"

type OpenDestination = (tab: Destination, event: MouseEvent, id?: string) => void

function ProgressCard(props: {
  target: "task-dag" | "subagents"
  progress: ConversationProgress
  unconfirmed: boolean
  open: boolean
  onOpen: OpenDestination
}) {
  const text = createUiText()
  const tasks = props.target === "task-dag"
  const previewId = createUniqueId()
  const [preference, setPreference] = createSignal<boolean>()
  const [reading, setReading] = createSignal(false)
  const complete = () => !props.unconfirmed && props.progress.completed === props.progress.total
  const expanded = () => props.progress.rows.length > 0 && (preference() ?? (!complete() || reading()))
  const foldedStatus = createMemo(() => {
    if (props.unconfirmed || expanded()) return
    const rows = props.progress.rows
    const warning = rows.find(row => row.status === "error" || row.status === "blocked")
    const item = warning ?? rows.find(row => row.status === "running" || row.status === "in_progress")
    return item && { warning: Boolean(warning), label: text(progressLabel[item.status]) }
  })
  const title = () => text(tasks ? "session_task_dag_title" : "conversation_agents")
  const toggle = () => text(expanded() ? "collapse_afd4b783" : "expand_00bd3960") + " · " + title()
  const action = () => text(tasks ? "session_task_dag_open" : "open_subagent_tree")
  const summary = () => {
    if (props.unconfirmed) return props.progress.total + " · " + text("session_activity_unconfirmed")
    const count = text("session_task_dag_progress", { completed: props.progress.completed, total: props.progress.total })
    const status = foldedStatus()
    return status ? count + " · " + status.label : count
  }
  return (
    <section role="group" data-progress-card={tasks ? "tasks" : "agents"} aria-label={title()}>
      <div class="progress-header">
        <Show when={props.progress.rows.length}>
          <button type="button" class="progress-toggle" aria-label={toggle()} title={toggle()}
            aria-expanded={expanded() ? "true" : "false"} aria-controls={previewId}
            onClick={() => setPreference(!expanded())}>
            <ChevronRight aria-hidden="true" />
          </button>
        </Show>
        <button type="button" class="progress-heading" aria-label={action()} title={action()}
          aria-description={summary()} aria-expanded={props.open ? "true" : "false"}
          onClick={event => props.onOpen(props.target, event)}>
          {tasks ? <Workflow /> : <Bot />}
          <span class="truncate text-foreground">{title()}</span>
          <span class="flex-1" />
          <Show when={!props.unconfirmed} fallback={
            <span class="work-state">{props.progress.total} · {text("plugin_connection_unknown")}</span>
          }>
            <Show when={foldedStatus()}>{status =>
              <Show when={status().warning} fallback={<span class="activity-pulse" aria-hidden="true" />}>
                <span class="work-state text-destructive">{status().label}</span>
              </Show>
            }</Show>
            <span class="progress-track" aria-hidden="true">
              <span style={{ transform: "scaleX(" + props.progress.completed / props.progress.total + ")" }} />
            </span>
            <span class="progress-count">{props.progress.completed} / {props.progress.total}</span>
          </Show>
          <ArrowUpRight aria-hidden="true" />
        </button>
      </div>
      <div class="progress-preview" id={previewId} inert={!expanded()} aria-hidden={expanded() ? "false" : "true"}
        onFocusIn={() => setReading(true)} onFocusOut={() => setReading(false)}>
        <div>
          <For each={props.progress.rows} keyed={row => row.id}>{row => {
            const status = () => props.unconfirmed ? "unknown" : row().status
            const label = () => row().title?.trim() || text(tasks ? "session_task_dag_steps" : "sub_agent_acd37b4c")
            return (
              <button type="button" class="progress-step" data-state={status()}
                data-progress-task={tasks ? row().id : undefined} data-progress-agent={tasks ? undefined : row().id}
                title={label()} onClick={event => props.onOpen(props.target, event, row().id)}>
                <Switch fallback={<Circle />}>
                  <Match when={status() === "running" || status() === "in_progress"}><span class="activity-pulse" aria-hidden="true" /></Match>
                  <Match when={status() === "error" || status() === "blocked"}><AlertCircle class="text-destructive" /></Match>
                  <Match when={status() === "unknown"}><CircleHelp /></Match>
                  <Match when={status() === "done"}><Check class="text-green-700 dark:text-green-400" /></Match>
                  <Match when={status() === "cancelled" || status() === "skipped" || status() === "retired"}><CircleMinus /></Match>
                </Switch>
                <span class="truncate text-foreground">{label()}</span>
                <span class="work-state">{text(progressLabel[status()])}</span>
              </button>
            )
          }}</For>
        </div>
      </div>
    </section>
  )
}

export function ConversationWork(props: ConversationActivityProps & {
  tasks: readonly TaskItem[]
  changes: SessionFileChangeSummary
  agents: number
  snapshot: ActorSubtreeSnapshot | null
  agentsUnconfirmed: boolean
  goal: ReturnType<typeof sessionGoal>
  work?: WorkView
  selectedWork?: string | null
  onOpenWork: (id: string) => void
  partial: boolean
  focused: boolean
  unconfirmed: boolean
  activeTab: RightWorkbenchTab | null
  onOpen: OpenDestination
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const status = (view: WorkView) => {
    locale()
    return ticketWorkStatusLabel(view)
  }
  const tasks = createMemo(() => taskProgress(props.tasks))
  const agents = createMemo(() => agentProgress(props.snapshot, props.agents))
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
      <div class="progress-pair">
        <Show when={tasks().total}>
          <ProgressCard target="task-dag" progress={tasks()} unconfirmed={props.unconfirmed}
            open={props.activeTab === "task-dag"} onOpen={props.onOpen} />
        </Show>
        <Show when={agents().total}>
          <ProgressCard target="subagents" progress={agents()} unconfirmed={!props.snapshot || props.agentsUnconfirmed || props.unconfirmed}
            open={props.activeTab === "subagents"} onOpen={props.onOpen} />
        </Show>
      </div>
      <ConversationActivity {...props} />
      <div class="work-context">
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
      </div>
    </div>
  )
}
