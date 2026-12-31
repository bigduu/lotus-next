import { AlertCircle, Bot, Check, ChevronRight, ChevronUp, Circle, CircleDot, CircleHelp, CircleMinus, Files, Target, Workflow } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, Match, onSettled, Show, Switch } from "solid-js"
import { Portal } from "@solidjs/web"
import type { ActorSubtreeSnapshot } from "@services/chat/actorSnapshot"
import type { TaskItem } from "@services/chat/AgentService"
import type { SessionFileChangeSummary } from "@/lib/sessionFileChanges"
import type { RightWorkbenchTab } from "@/lib/workbenchTabTypes"
import type { WorkView } from "@services/tickets/types"
import type { sessionGoal } from "./status/goalStatusLabel"
import { agentDisplayName } from "../workbench/subagents/actorLabels"
import { createUiText } from "../shell/uiText"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"
import { createStatusMotion } from "../ui/statusMotion"
import { revealPanel } from "../ui/panelMotion"
import { agentProgress, progressLabel, taskProgress, type ConversationProgress } from "./conversationProgress"
import { ConversationActivity, type ConversationActivityProps } from "./ConversationActivity"
import "./conversation-work.css"

type Destination = "task-dag" | "review" | "subagents" | "inspector"

type OpenDestination = (tab: Destination, event: MouseEvent, id?: string) => void

function ProgressItem(props: {
  target: "task-dag" | "subagents"
  motionReady?: boolean
  progress: ConversationProgress
  unconfirmed: boolean
  open: boolean
  onOpen: OpenDestination
}) {
  const text = createUiText()
  const tasks = props.target === "task-dag"
  const [expanded, setExpanded] = createSignal(false)
  const canPreview = () => props.progress.rows.length > 0
  createEffect(canPreview, available => { if (!available) setExpanded(false) })
  const activityStatus = createMemo(() => {
    if (props.unconfirmed) return
    const rows = props.progress.rows
    const warning = rows.find(row => row.status === "error" || row.status === "blocked")
    const item = warning ?? rows.find(row => row.status === "running" || row.status === "in_progress")
    return item && { warning: Boolean(warning), label: text(progressLabel[item.status]) }
  })
  const finished = () => !props.unconfirmed && props.progress.total > 0 && props.progress.completed === props.progress.total
  const bindStatus = createStatusMotion(() => {
    if (props.unconfirmed || props.motionReady === false) return
    if (finished()) return "done"
    const activity = activityStatus()
    return activity && !activity.warning ? "running" : "waiting"
  })
  const title = () => text(tasks ? "session_task_dag_title" : "conversation_agents")
  const toggle = () => text(expanded() ? "collapse_afd4b783" : "expand_00bd3960") + " · " + title()
  const action = () => text(tasks ? "session_task_dag_open" : "open_subagent_tree")
  const summary = () => {
    if (props.unconfirmed) return props.progress.total + " · " + text("session_activity_unconfirmed")
    const count = tasks ? text("session_task_dag_progress", { completed: props.progress.completed, total: props.progress.total })
      : text("subagent_session_done") + " " + props.progress.completed + " / " + props.progress.total
    const activity = activityStatus()
    return activity ? count + " · " + activity.label : count
  }
  return (
    <section role="group" data-progress-card={tasks ? "tasks" : "agents"} aria-label={title()}
      class={props.open ? "rounded-lg bg-accent text-accent-foreground" : "rounded-lg bg-card"}>
      <button type="button" class="progress-heading" aria-label={action()} title={action() + " · " + summary()}
        aria-description={summary()} aria-expanded={props.open ? "true" : "false"}
        onClick={event => props.onOpen(props.target, event)}>
        {tasks ? <Workflow aria-hidden="true" /> : <Bot aria-hidden="true" />}
        <Show when={tasks || props.unconfirmed} fallback={<span class="progress-scope">{text("subagent_session_done")}</span>}>
          <span class="progress-title">{title()}</span>
        </Show>
        <Show when={!props.unconfirmed} fallback={
          <span class="progress-count">{props.progress.total} <CircleHelp aria-hidden="true" /><span>{text("plugin_connection_unknown")}</span></span>
        }>
          <span class="progress-count">{props.progress.completed} / {props.progress.total}</span>
          <Show when={props.motionReady !== false}>
            <span class="progress-track" aria-hidden="true" data-complete={finished() ? "" : undefined}>
              <span style={{ transform: `scaleX(${props.progress.completed / Math.max(1, props.progress.total)})` }} />
            </span>
          </Show>
          <span ref={bindStatus} class="progress-symbol" aria-hidden="true">
            <Show when={finished()}><Check class="text-green-700 dark:text-green-400" /></Show>
            <Show when={activityStatus()}>{activity =>
              <Show when={activity().warning} fallback={<span class="activity-pulse" aria-hidden="true" />}>
                <AlertCircle class="text-destructive" aria-hidden="true" />
              </Show>
            }</Show>
          </span>
        </Show>
      </button>
      <Show when={canPreview()}>
        <Popover placement="top" open={expanded()} onOpenChange={setExpanded}
          getAnchorRect={anchor => anchor?.closest("[data-composer-status]")?.getBoundingClientRect()}>
          <PopoverTrigger type="button" class="progress-toggle" aria-label={toggle()} title={toggle()}>
            <ChevronUp aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent clipToViewport class="progress-preview" data-progress-preview={tasks ? "tasks" : "agents"}
            aria-label={title() + " · " + summary()}>
            <Show when={!tasks && !props.unconfirmed}>
              <div class="px-3 py-1 text-xs font-medium text-muted-foreground">{text("subagent_session_title")} · {summary()}</div>
            </Show>
            <For each={props.progress.rows} keyed={row => row.id}>{row => {
              const status = () => props.unconfirmed ? "unknown" : row().status
              const label = () => row().title?.trim() || text(tasks ? "session_task_dag_steps" : "sub_agent_acd37b4c")
              return (
                <button type="button" class="progress-step" data-state={status()}
                  data-progress-task={tasks ? row().id : undefined} data-progress-agent={tasks ? undefined : row().id}
                  title={label()} onClick={event => {
                    setExpanded(false)
                    props.onOpen(props.target, event, row().id)
                  }}>
                  <Switch fallback={<Circle />}>
                    <Match when={status() === "running" || status() === "in_progress"}><span class="activity-pulse" aria-hidden="true" /></Match>
                    <Match when={status() === "error" || status() === "blocked"}><AlertCircle class="text-destructive" /></Match>
                    <Match when={status() === "unknown"}><CircleHelp /></Match>
                    <Match when={status() === "done"}><Check class="text-green-700 dark:text-green-400" /></Match>
                    <Match when={status() === "cancelled" || status() === "skipped" || status() === "retired"}><CircleMinus /></Match>
                  </Switch>
                  <span class="truncate text-foreground">{tasks ? label() : agentDisplayName(label())}</span>
                  <span class="work-state">{text(progressLabel[status()])}</span>
                </button>
              )
            }}</For>
          </PopoverContent>
        </Popover>
      </Show>
    </section>
  )
}

export function ConversationWork(props: ConversationActivityProps & {
  progressMount?: HTMLDivElement
  tasks: readonly TaskItem[]
  changes: SessionFileChangeSummary
  agents: number
  snapshot: ActorSubtreeSnapshot | null
  agentsUnconfirmed: boolean
  agentsMotionReady: boolean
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
  const tasks = createMemo(() => taskProgress(props.tasks))
  const agents = createMemo(() => agentProgress(props.snapshot, props.agents))
  const action = (tab: Destination) => ({
    type: "button" as const,
    get "aria-expanded"() { return props.activeTab === tab ? "true" as const : "false" as const },
    onClick: (event: MouseEvent) => props.onOpen(tab, event),
  })
  let root!: HTMLDivElement
  onSettled(() => revealPanel(root, "rise"))
  return <>
    <Show when={tasks().total || agents().total ? props.progressMount : undefined} keyed>{mount =>
      <Portal mount={mount}>
        <div data-composer-progress="" role="group" aria-label={text("conversation_work")}
          class="mx-auto flex w-fit max-w-full items-center gap-1 text-xs tabular-nums text-muted-foreground">
          <Show when={tasks().total}>
            <ProgressItem target="task-dag" progress={tasks()} unconfirmed={props.unconfirmed}
              open={props.activeTab === "task-dag"} onOpen={props.onOpen} />
          </Show>
          <Show when={agents().total}>
            <ProgressItem target="subagents" progress={agents()} motionReady={props.agentsMotionReady} unconfirmed={!props.snapshot || props.agentsUnconfirmed || props.unconfirmed}
              open={props.activeTab === "subagents"} onOpen={props.onOpen} />
          </Show>
        </div>
      </Portal>}
    </Show>
    <div ref={element => { root = element }} class="conversation-work" data-quiet={props.focused || undefined}>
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
            <span class="work-state">{text("supervisor_work_decision_needed")}</span>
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
            <span class="work-label">{text("turn_all_changes")}</span>
            <ChevronRight />
          </button>
        </Show>
      </div>
    </div>
  </>
}
