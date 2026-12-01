import { Repeat2, Target } from "@lucide/solid"
import { createMemo, Show } from "solid-js"
import type { GoalState, GoldConfig } from "@services/chat/AgentService"
import type { SessionLoopState } from "@services/chat/sessionLoop"
import { createUiLocale, createUiText } from "../../shell/uiText"
import type { SessionLoopView } from "./createSessionLoopStatus"

type TextKey = Parameters<ReturnType<typeof createUiText>>[0]

const goalLabels = new Map<string, TextKey>([
  ["active", "session_goal_status_active"],
  ["complete", "session_goal_status_complete"],
  ["blocked", "session_goal_status_blocked"],
  ["need_input", "session_goal_status_need_input"],
  ["budget_limited", "session_goal_status_budget_limited"],
])
const loopLabels: Record<SessionLoopState, TextKey> = {
  scheduled: "session_loop_status_scheduled",
  paused: "session_feature_status_paused",
  stopped: "session_loop_status_stopped",
  expired: "session_loop_status_expired",
}
const markerClass = "inline-flex min-h-7 min-w-0 max-w-full items-center gap-1.5 rounded-full border bg-background px-2.5 py-0.5 text-xs"

export function SessionFeatureStatus(props: {
  goldConfig?: GoldConfig | null
  goalState?: GoalState | null
  loop: SessionLoopView | null
  onOpenGoal: () => void
}) {
  const text = createUiText()
  const locale = createUiLocale()
  const goal = createMemo(() => {
    const config = props.goldConfig
    const objective = (config?.goal ?? config?.evaluation_prompt)?.trim()
    if (!config || !objective) return null
    if (!config.enabled) return "session_feature_status_paused"
    const state = props.goalState
    return state?.objective === objective
      ? goalLabels.get(state.status) ?? "session_goal_status_enabled"
      : "session_goal_status_enabled"
  })
  const loop = () => props.loop?.loop
  const loopLabel = () => {
    const current = loop()
    if (!current) return null
    if (props.loop?.stale) return "session_loop_status_unconfirmed"
    return current.state === "scheduled" && current.last_run_status === "running"
      ? "session_loop_run_running"
      : loopLabels[current.state]
  }
  const nextRun = createMemo(() => {
    const current = loop()
    if (props.loop?.stale || current?.state !== "scheduled" || !current.next_fire_at) return null
    return new Intl.DateTimeFormat(locale(), {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }).format(new Date(current.next_fire_at))
  })

  return <Show when={goal() || loopLabel()}>
    <div class="mx-2 mb-1.5 flex flex-wrap gap-1.5" aria-live="polite" data-session-feature-status="">
      <Show when={goal()}>
        {(status) => <button type="button" data-session-goal-status=""
          class={`${markerClass} hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
          onClick={props.onOpenGoal}>
          <Target class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{text("session_goal_indicator", { status: text(status()) })}</span>
        </button>}
      </Show>
      <Show when={loopLabel()}>
        {(status) => <span class={markerClass} data-session-loop-status="">
          <Repeat2 class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0">
            {text("session_loop_indicator", { status: text(status()) })}
            <Show when={nextRun()}>
              {(time) => <span class="text-muted-foreground">{" · "}{text("session_loop_indicator_next", { time: time() })}</span>}
            </Show>
          </span>
        </span>}
      </Show>
    </div>
  </Show>
}
