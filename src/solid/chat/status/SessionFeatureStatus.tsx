import { AlertTriangle, Check, ChevronDown, ChevronRight, Circle, CircleDot, Repeat2, Target, X } from "@lucide/solid"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import type { TaskItem } from "@services/chat/AgentService"
import type { SessionLoopState } from "@services/chat/sessionLoop"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "../../ui/popover"
import type { LoopControlAction } from "../commands/createComposerCommands"
import { progressLabel, taskProgress, taskStatus } from "../conversationProgress"
import type { sessionGoal } from "./goalStatusLabel"
import { formatLoopInterval, type SessionFeatureTools } from "./sessionFeatures"
import "./session-feature-status.css"

type TextKey = Parameters<ReturnType<typeof createUiText>>[0]

export const loopLabels: Record<SessionLoopState, TextKey> = {
  scheduled: "session_loop_status_scheduled",
  paused: "session_feature_status_paused",
  stopped: "session_loop_status_stopped",
  expired: "session_loop_status_expired",
}

function GoalTasks(props: { tasks: readonly TaskItem[]; unconfirmed: boolean }) {
  const text = createUiText()
  const progress = createMemo(() => taskProgress(props.tasks))
  return <Show when={props.tasks.length}>
    <section class="mt-3 space-y-1.5 text-xs text-muted-foreground">
      <div class="flex justify-between gap-2 tabular-nums">
        <span>{text("session_task_dag_steps")}</span>
        <span>{props.unconfirmed ? text("session_activity_unconfirmed") : text("session_task_dag_progress", {
          completed: progress().completed, total: progress().total,
        })}</span>
      </div>
      <Show when={!props.unconfirmed}>
        <progress class="block h-1 w-full" aria-label={text("session_task_dag_steps")}
          value={progress().completed} max={progress().total} />
        <ol class="space-y-2 pt-1">
          <For each={props.tasks} keyed={task => task.id}>{task => {
            const status = () => taskStatus(task().status)
            return <li class="flex items-start gap-2 [&_svg]:size-3.5 [&_svg]:shrink-0">
              <Switch fallback={<Circle aria-hidden="true" />}>
                <Match when={status() === "done"}><Check aria-hidden="true" class="text-green-700 dark:text-green-400" /></Match>
                <Match when={status() === "in_progress"}><CircleDot aria-hidden="true" class="text-blue-700 dark:text-blue-300" /></Match>
                <Match when={status() === "blocked"}><AlertTriangle aria-hidden="true" class="text-destructive" /></Match>
              </Switch>
              <span class="min-w-0 flex-1 wrap-anywhere text-foreground">{task().description}</span>
              <span>{text(progressLabel[status()])}</span>
            </li>
          }}</For>
        </ol>
      </Show>
    </section>
  </Show>
}

export function SessionFeatureStatus(props: {
  sessionId: string
  tools: SessionFeatureTools
  goal: ReturnType<typeof sessionGoal>
  tasks: readonly TaskItem[]
  unconfirmed: boolean
  onOpen: (section: "goal" | "loop") => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const [open, setOpen] = createSignal(false)
  const goalLabel = () => props.goal ? text("session_goal_indicator", { status: text(props.goal.status) }) : null
  const snapshot = () => props.tools.loop.snapshot
  const loop = () => snapshot()?.loop
  const blocked = () => loop()?.inbox_attention === "blocked_activation"
  const loopLabel = createMemo(() => {
    const current = loop()
    if (!current) return null
    const status = current.state === "scheduled" && current.last_run_status === "running"
      ? "session_loop_run_running"
      : loopLabels[current.state]
    return text("session_loop_indicator", { status: text(status) })
  })
  const cadence = createMemo(() => {
    const current = loop()
    if (current?.state !== "scheduled" || snapshot()?.stale) return null
    if (current.mode === "adaptive") return text("plans_adaptive")
    return current.interval_seconds ? text("plans_cadence", { interval: formatLoopInterval(current.interval_seconds, locale()) }) : null
  })
  const loopDetail = createMemo(() => {
    const current = loop()
    if (snapshot()?.stale) return text("session_loop_status_unconfirmed")
    if (blocked()) return text("plans_loop_inbox_blocked")
    if (current?.state !== "scheduled" || !current.next_fire_at) return null
    const time = new Intl.DateTimeFormat(locale(), {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }).format(new Date(current.next_fire_at))
    return text("session_loop_indicator_next", { time })
  })
  const loopAction = (): LoopControlAction | null => {
    const state = loop()?.state
    return state === "paused" ? "resume" : state === "scheduled" ? "stop" : null
  }
  const controlLoop = async (action: LoopControlAction) => {
    const { sessionId, tools } = props
    if (tools.sessionId !== sessionId || snapshot()?.stale || action !== loopAction()) return
    if (!await tools.commands.controlLoop(sessionId, action)) tools.loop.recheck(sessionId)
  }
  const loopIconClass = () => loop()?.state === "paused" ? "text-amber-600 dark:text-amber-400" : ""
  const label = () => [goalLabel(), loopLabel(), cadence(), loopDetail()].filter(Boolean).join(" · ")

  return <Show when={goalLabel() || loopLabel()}>
    <div data-session-feature-status="">
      <Popover placement="bottom" gutter={6} open={open()} onOpenChange={setOpen}
        getAnchorRect={anchor => {
          const button = anchor?.getBoundingClientRect()
          const header = anchor?.closest("header")?.getBoundingClientRect()
          if (button && header) return { x: button.x, y: header.y, width: button.width, height: header.height }
        }}>
        <PopoverTrigger as={Button} type="button" variant="ghost" size="sm" data-session-feature-trigger=""
          class="max-w-full gap-2 rounded-lg px-1 text-xs font-normal text-muted-foreground"
          aria-label={label()} title={label()}>
          <Show when={props.goal}>{goal =>
            <span class="goal-pill flex min-w-0 items-center gap-1.5 rounded-lg border border-blue-500/20 bg-blue-500/10 px-2 py-1.5">
              <Target class="size-3.5 text-blue-700 dark:text-blue-300" aria-hidden="true" />
              <span class="goal-title border-r pr-2">{text("plans_goal")}</span>
              <span class="goal-objective truncate text-foreground">{goal().objective}</span>
              <span class="truncate text-blue-700 dark:text-blue-300" aria-live="polite" data-session-goal-status="">{text(goal().status)}</span>
              <ChevronDown class="size-3.5" aria-hidden="true" />
            </span>}
          </Show>
          <Show when={loopLabel()}>{(label) =>
            <span class="flex min-w-0 items-center gap-1.5" data-session-loop-status="">
              <Show when={blocked()} fallback={<Repeat2 class={`size-3.5 ${loopIconClass()}`} aria-hidden="true" />}>
                <AlertTriangle class="size-3.5 shrink-0 text-amber-700 dark:text-amber-400"
                  role="img" aria-label={text("plans_loop_inbox_blocked")} />
              </Show>
              <span class="truncate" aria-live="polite">{loop()?.last_run_status === "running" ? label() : cadence() ?? label()}</span>
            </span>}
          </Show>
        </PopoverTrigger>
        <PopoverContent clipToViewport aria-label={text("session_feature_controls")} data-session-feature-panel=""
          class="w-[27rem] max-w-[calc(100vw-1.5rem)] max-h-[70dvh] divide-y overflow-y-auto overscroll-contain rounded-xl p-0">
          <Show when={props.goal}>{goal => <>
            <div class="flex items-center gap-2 px-4 py-1.5 text-sm">
              <Target class="size-4 shrink-0 text-blue-700 dark:text-blue-300" aria-hidden="true" />
              <span class="flex-1 font-medium">{goalLabel()}</span>
              <Button type="button" variant="ghost" size="sm" data-result="goal" aria-label={text("session_goal_settings_label")}
                onClick={() => { setOpen(false); props.onOpen("goal") }}>
                {text("session_goal_settings_action")}
              </Button>
              <PopoverClose as={Button} variant="ghost" size="icon" class="size-7" aria-label={text("close_3fd47edc")}>
                <X aria-hidden="true" />
              </PopoverClose>
            </div>
            <div class="px-4 py-3">
              <p class="whitespace-pre-wrap wrap-anywhere text-sm font-medium">{goal().objective}</p>
              <GoalTasks tasks={props.tasks} unconfirmed={props.unconfirmed} />
            </div>
          </>}</Show>
          <Show when={loopLabel()}>{(label) =>
            <div class="flex items-center gap-2 px-4 py-2">
              <Repeat2 class={`size-4 shrink-0 ${loopIconClass() || "text-muted-foreground"}`} aria-hidden="true" />
              <button type="button" class="min-w-0 flex-1 text-left" aria-label={text("plans_loop_setup")}
                onClick={() => { setOpen(false); props.onOpen("loop") }}>
                <span class="flex items-center gap-1 text-sm">{label()}<ChevronRight class="size-3.5" aria-hidden="true" /></span>
                <Show when={cadence()}>{interval => <span class="block text-xs text-muted-foreground">{interval()}</span>}</Show>
                <Show when={loop()?.prompt}>{prompt => <span class="block truncate text-xs text-muted-foreground">{prompt()}</span>}</Show>
                <Show when={loopDetail()}>
                  {(detail) => <span class={`mt-0.5 block text-xs ${blocked() ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{detail()}</span>}
                </Show>
              </button>
              <Show when={loopAction()} keyed>{action =>
                <span class="shrink-0" title={props.tools.commands.loopControlUnavailable(action) ?? undefined}>
                  <Button type="button" variant={action === "resume" ? "secondary" : "ghost"} size="sm"
                    aria-label={text(action === "resume" ? "session_loop_resume_label" : "session_loop_stop_label")}
                    disabled={snapshot()?.stale || Boolean(props.tools.commands.loopControlUnavailable(action))} onClick={() => void controlLoop(action)}>
                    {text(action === "resume" ? "session_loop_resume" : "session_loop_stop_action")}
                  </Button>
                </span>}
              </Show>
            </div>}
          </Show>
        </PopoverContent>
      </Popover>
    </div>
  </Show>
}
