import { AlertTriangle, ChevronRight, ChevronUp, Repeat2, Target } from "@lucide/solid"
import { createMemo, createSignal, Show } from "solid-js"
import type { GoalState, GoldConfig } from "@services/chat/AgentService"
import type { SessionLoopState } from "@services/chat/sessionLoop"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover"
import type { LoopControlAction } from "../commands/createComposerCommands"
import { sessionGoal } from "./goalStatusLabel"
import type { SessionLoopView } from "./createSessionLoopStatus"

type TextKey = Parameters<ReturnType<typeof createUiText>>[0]

export const loopLabels: Record<SessionLoopState, TextKey> = {
  scheduled: "session_loop_status_scheduled",
  paused: "session_feature_status_paused",
  stopped: "session_loop_status_stopped",
  expired: "session_loop_status_expired",
}

export function SessionFeatureStatus(props: {
  goldConfig?: GoldConfig | null
  goalState?: GoalState | null
  loop: SessionLoopView | null
  onOpenGoal: () => void
  onOpenLoop: () => void
  onLoopControl: (action: LoopControlAction) => void
  loopControlUnavailable: (action: LoopControlAction) => string | null
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const [open, setOpen] = createSignal(false)
  const goal = createMemo(() => sessionGoal(props.goldConfig, props.goalState))
  const goalLabel = () => {
    const status = goal()?.status
    return status ? text("session_goal_indicator", { status: text(status) }) : null
  }
  const loop = () => props.loop?.loop
  const blocked = () => loop()?.inbox_attention === "blocked_activation"
  const loopLabel = createMemo(() => {
    const current = loop()
    if (!current) return null
    const status = current.state === "scheduled" && current.last_run_status === "running"
      ? "session_loop_run_running"
      : loopLabels[current.state]
    return text("session_loop_indicator", { status: text(status) })
  })
  const loopDetail = createMemo(() => {
    const current = loop()
    if (props.loop?.stale) return text("session_loop_status_unconfirmed")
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
  const loopIconClass = () => loop()?.state === "paused" ? "text-amber-600 dark:text-amber-400" : ""

  return <Show when={goalLabel() || loopLabel()}>
    <div class="relative mb-1 flex min-w-0 justify-end px-2" data-session-feature-status="">
      <Popover placement="top-end" open={open()} onOpenChange={setOpen}>
        <PopoverTrigger as={Button} type="button" variant="ghost" size="sm" data-session-feature-trigger=""
          class="h-7 min-w-0 max-w-full gap-2 rounded-lg px-2 text-xs font-normal text-muted-foreground has-[>svg]:px-2"
          title={text("session_feature_controls")}>
          <Show when={goalLabel()}>{(label) =>
            <span class="flex min-w-0 items-center gap-1.5" data-session-goal-status="">
              <Target class="size-3.5" aria-hidden="true" />
              <span class="truncate" aria-live="polite">{label()}</span>
            </span>}
          </Show>
          <Show when={loopLabel()}>{(label) =>
            <span class="flex min-w-0 items-center gap-1.5" data-session-loop-status="">
              <Show when={blocked()} fallback={<Repeat2 class={`size-3.5 ${loopIconClass()}`} aria-hidden="true" />}>
                <AlertTriangle class="size-3.5 shrink-0 text-amber-700 dark:text-amber-400"
                  role="img" aria-label={text("plans_loop_inbox_blocked")} />
              </Show>
              <span class="truncate" aria-live="polite">{label()}</span>
            </span>}
          </Show>
          <ChevronUp class="size-3.5" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent clipToViewport aria-label={text("session_feature_controls")} data-session-feature-panel=""
          class="w-72 max-w-[calc(100vw-1.5rem)] max-h-[70dvh] divide-y overflow-y-auto rounded-xl p-1.5">
          <Show when={goalLabel()}>{(label) =>
            <div class="flex items-center gap-2 p-2">
              <Target class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div class="min-w-0 flex-1 text-sm">
                {label()}
                <p class="truncate text-xs text-muted-foreground">{goal()?.objective}</p>
              </div>
              <Button type="button" variant="ghost" size="sm" aria-label={text("session_goal_settings_label")}
                onClick={() => { setOpen(false); props.onOpenGoal() }}>
                {text("session_goal_settings_action")}
              </Button>
            </div>}
          </Show>
          <Show when={loopLabel()}>{(label) =>
            <div class="flex items-center gap-2 p-2">
              <Repeat2 class={`size-4 shrink-0 ${loopIconClass() || "text-muted-foreground"}`} aria-hidden="true" />
              <button type="button" class="min-w-0 flex-1 text-left" aria-label={text("plans_loop_setup")}
                onClick={() => { setOpen(false); props.onOpenLoop() }}>
                <span class="flex items-center gap-1 text-sm">{label()}<ChevronRight class="size-3.5" aria-hidden="true" /></span>
                <Show when={loop()?.prompt}>{prompt => <span class="block truncate text-xs text-muted-foreground">{prompt()}</span>}</Show>
                <Show when={loopDetail()}>
                  {(detail) => <span class={`mt-0.5 block text-xs ${blocked() ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{detail()}</span>}
                </Show>
              </button>
              <Show when={loopAction()}>{(action) =>
                <span class="shrink-0" title={props.loopControlUnavailable(action()) ?? undefined}>
                  <Button type="button" variant={action() === "resume" ? "secondary" : "ghost"} size="sm"
                    aria-label={text(action() === "resume" ? "session_loop_resume_label" : "session_loop_stop_label")}
                    disabled={props.loop?.stale || Boolean(props.loopControlUnavailable(action()))} onClick={() => props.onLoopControl(action())}>
                    {text(action() === "resume" ? "session_loop_resume" : "session_loop_stop_action")}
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
