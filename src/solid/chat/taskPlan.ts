import type { TaskItem } from "@services/chat/AgentService"

export const priorities = ["low", "medium", "high", "critical"] as const
export const phases = ["planning", "execution", "verification", "handoff"] as const

export type TaskChange = { kind: "retry" } | {
  kind: "edit"
  approach: string
  priority: string
  phase: string
}

export function eligibleTask(item: TaskItem) {
  return (item.status === "pending" || item.status === "blocked") &&
    /^[\p{L}\p{N}_.:-]+$/u.test(item.id) && new TextEncoder().encode(item.id).length <= 64 &&
    !!item.description.trim() && Array.isArray(item.depends_on) &&
    (item.active_form == null || typeof item.active_form === "string") &&
    (!item.priority || priorities.includes(item.priority)) && (!item.phase || phases.includes(item.phase))
}

/** A retry starts a new Agent turn, never a replay of a stored tool call. */
export function canRetryTask(item: TaskItem, items: readonly TaskItem[]) {
  if (item.status !== "blocked" || !eligibleTask(item) || items.some(other => other.parent_id === item.id)) return false
  const byId = new Map(items.map(other => [other.id, other]))
  const visited = new Set<string>()
  let step: TaskItem | undefined = item
  while (step) {
    if (step !== item && (step.status === "blocked" || step.blockers?.length)) return false
    if (visited.has(step.id) || !Array.isArray(step.depends_on) ||
        step.depends_on.some(id => byId.get(id)?.status !== "completed")) return false
    visited.add(step.id)
    if (!step.parent_id) return true
    step = byId.get(step.parent_id)
  }
  return false
}

export function taskPayload(item: TaskItem, version: number, change: TaskChange) {
  if (!eligibleTask(item) || !Number.isSafeInteger(version) || version < 0) return null
  if (change.kind === "retry") return item.status === "blocked" ? { retry: { id: item.id, expected_version: version } } : null
  const approach = change.approach.trim()
  const priority = change.priority
  const phase = change.phase
  if (!priorities.some(value => value === priority) || !phases.some(value => value === phase)) return null
  const methodChanged = approach !== (item.active_form ?? "").trim()
  if (methodChanged && (!approach || new TextEncoder().encode(approach).length > 512)) return null
  const patch = {
    id: item.id,
    ...(methodChanged && { approach }),
    ...(priority !== (item.priority ?? "medium") && { priority }),
    ...(phase !== (item.phase ?? "execution") && { phase }),
  }
  if (Object.keys(patch).length === 1) return null
  return { replan: { expected_version: version, reason: "User revision from the task view", changes: [patch] } }
}
