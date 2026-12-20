import { validActorId } from "./actorChannel"
import type { PublicActorSnapshotNode } from "./actorSnapshot"

const labels = [
  "Read", "Write", "Edit", "Grep", "Glob", "Bash", "exec_command", "write_stdin",
  "Browser", "WebFetch", "WebSearch", "Skill", "Tool",
] as const

export interface ChildToolCall {
  id: string
  label: typeof labels[number]
  status: "running" | "completed" | "failed"
  duration_ms: number | null
}

export interface ChildActivity {
  calls: ChildToolCall[]
  truncated: boolean
}

export function activityScope(node: PublicActorSnapshotNode): string | null {
  const activation = node.activation
  if (node.role !== "child" || !node.parent_actor_id || !activation ||
    ![node.actor_id, node.root_actor_id, node.parent_actor_id].every(validActorId)) return null
  return JSON.stringify([node.actor_id, node.root_actor_id, node.parent_actor_id,
    activation.activation_id, activation.attempt])
}

const exact = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

/** Only the closed display vocabulary may reach the selected child's view. */
export function parseChildActivity(frame: unknown, scope: string): { seq: number; activity: ChildActivity } | null {
  if (!exact(frame, ["ch", "seq", "event"]) || typeof frame.seq !== "number" ||
    !Number.isSafeInteger(frame.seq) || frame.seq < 1) return null
  const event = frame.event
  if (!exact(event, ["type", "actor_id", "root_actor_id", "parent_actor_id", "activation_id", "attempt", "calls", "truncated"]) ||
    event.type !== "child_activity" || typeof event.actor_id !== "string" || frame.ch !== "activity." + event.actor_id ||
    typeof event.parent_actor_id !== "string" || typeof event.root_actor_id !== "string" ||
    typeof event.activation_id !== "string" || !Number.isSafeInteger(event.attempt) ||
    JSON.stringify([event.actor_id, event.root_actor_id, event.parent_actor_id, event.activation_id, event.attempt]) !== scope ||
    typeof event.truncated !== "boolean" || !Array.isArray(event.calls) || event.calls.length > 32) return null
  const seen = new Set<string>()
  const calls: ChildToolCall[] = []
  for (const call of event.calls) {
    if (!exact(call, ["id", "label", "status", "duration_ms"]) ||
      typeof call.id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(call.id) ||
      seen.has(call.id) || !labels.some(label => label === call.label)) return null
    if (call.status === "running" ? call.duration_ms !== null :
      (call.status !== "completed" && call.status !== "failed") || typeof call.duration_ms !== "number" ||
        !Number.isSafeInteger(call.duration_ms) || call.duration_ms < 0) return null
    seen.add(call.id)
    calls.push(call as unknown as ChildToolCall)
  }
  return { seq: frame.seq, activity: { calls, truncated: event.truncated } }
}
