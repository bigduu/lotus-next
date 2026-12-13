import type { GoalState, GoldConfig } from "@services/chat/AgentService"
import type { createUiText } from "../../shell/uiText"

type TextKey = Parameters<ReturnType<typeof createUiText>>[0]

const goalLabels = new Map<string, TextKey>([
  ["active", "session_goal_status_active"],
  ["complete", "session_goal_status_complete"],
  ["blocked", "session_goal_status_blocked"],
  ["need_input", "session_goal_status_need_input"],
  ["budget_limited", "session_goal_status_budget_limited"],
])

export function sessionGoal(config?: GoldConfig | null, state?: GoalState | null) {
  const objective = (config?.goal ?? config?.evaluation_prompt)?.trim()
  if (!config || !objective) return null
  const status: TextKey = !config.enabled ? "session_feature_status_paused"
    : state?.objective === objective ? goalStatusLabel(state.status) : "session_goal_status_enabled"
  return { objective, status }
}

export function goalStatusLabel(status: string): TextKey {
  return goalLabels.get(status) ?? "session_goal_status_enabled"
}
