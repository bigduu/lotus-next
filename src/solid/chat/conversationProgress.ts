import type { TaskItem } from "@services/chat/AgentService"
import { actorSnapshotLifecycle, type ActorSubtreeSnapshot } from "@services/chat/actorSnapshot"
import { statusOf, statusLabel } from "./actor-status/actorStatusLabel"

export const progressLabel = {
  ...statusLabel,
  in_progress: "ticket_in_progress_5026a63b",
  blocked: "session_task_dag_blocked",
  pending: "session_task_dag_pending",
  skipped: "workflow_run_status_skipped",
} as const

type ProgressStatus = keyof typeof progressLabel
type ProgressRow = { id: string; title: string; status: ProgressStatus }
export type ConversationProgress = { total: number; completed: number; rows: ProgressRow[] }

export function taskStatus(status: string): ProgressStatus {
  switch (status) {
    case "in_progress": case "blocked": case "pending": case "skipped": return status
    default: return statusOf(status)
  }
}

// Reserve a slot for a blocker even in a wide parallel plan. Keep producer
// order within each group, and never promote a stopped item to a success.
function summarize(items: ProgressRow[], deferUnknown = false): ConversationProgress {
  const active: ProgressRow[] = [], attention: ProgressRow[] = [], waiting: ProgressRow[] = [], done: ProgressRow[] = []
  const unavailable: ProgressRow[] = []
  for (const item of items) {
    if (deferUnknown && item.status === "unknown") {
      unavailable.push(item)
      continue
    }
    switch (item.status) {
      case "running": case "in_progress": active.push(item); break
      case "blocked": case "error": attention.push(item); break
      case "done": done.push(item); break
      default: waiting.push(item)
    }
  }
  const rows = active.length && attention.length
    ? [active[0], attention[0]]
    : [...active, ...attention, ...waiting].slice(0, 2)
  if (rows.length < 2) rows.push(...done.slice(rows.length - 2))
  if (rows.length < 2) rows.push(...unavailable.slice(0, 2 - rows.length))
  return { rows, total: items.length, completed: done.length }
}

export function taskProgress(tasks: readonly TaskItem[]) {
  return summarize(tasks.map(task => ({ id: task.id, title: task.description, status: taskStatus(task.status) })))
}

export function agentProgress(snapshot: ActorSubtreeSnapshot | null, count: number): ConversationProgress {
  if (!snapshot) return { total: count, completed: 0, rows: [] }
  return summarize(snapshot.nodes.filter(node => node.role === "child").map(node => ({
    id: node.actor_id, title: node.title, status: statusOf(actorSnapshotLifecycle(node)),
  })), true)
}
